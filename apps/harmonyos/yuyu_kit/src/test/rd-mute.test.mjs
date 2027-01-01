import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY,
  REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY,
  RemoteDesktopBinarySession,
  RemoteDesktopControlDecoder,
  StreamMux,
  encodeRemoteDesktopControlMessage,
  hasRemoteDesktopMuteCapability,
  isRemoteDesktopMuteState,
  parseRemoteDesktopMuteStatus,
} from '../main/ets/index.ts';

async function pair(t, capabilities, mode = 'control') {
  const controls = [];
  const incoming = [];
  const decoder = new RemoteDesktopControlDecoder();
  const state = { now: 5000, depth: 0 };
  const viewer = new StreamMux({
    role: 'initiator',
    transport: { async send(frame) { host.receive(frame); } },
  });
  const host = new StreamMux({
    role: 'responder',
    transport: { async send(frame) { viewer.receive(frame); } },
    onIncoming({ open, accept }) {
      if (open.target.channel === 'rd/control') {
        state.control = accept();
        state.control.onData(chunk => {
          const result = decoder.push(chunk);
          assert.ok(result.ok);
          controls.push(...result.messages);
          state.control.consume(chunk.length);
        });
        void state.control.write(encodeRemoteDesktopControlMessage({
          type: 'session.ready',
          viewerId: open.meta.viewerId,
          activeDisplayIndex: 0,
          mode,
          ...(capabilities !== undefined ? { capabilities } : {}),
        }));
      } else {
        state.video = accept();
      }
    },
  });
  t.after(() => { viewer.close(); host.close(); });
  const session = await RemoteDesktopBinarySession.attach(viewer, { mode }, {
    nowUs: () => state.now,
    decoderQueueDepth: () => state.depth,
    onControl(msg) { incoming.push(msg); },
    onVideo() {},
    onClose() {},
  });
  return { session, state, controls, incoming };
}

test('hasRemoteDesktopMuteCapability requires both audio.listen and audio.mute', () => {
  assert.equal(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY, 'audio.listen');
  assert.equal(REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY, 'audio.mute');
  assert.equal(hasRemoteDesktopMuteCapability(['audio.listen', 'audio.mute']), true);
  assert.equal(hasRemoteDesktopMuteCapability(['audio.mute', 'audio.listen', 'cursor.image']), true);
  assert.equal(hasRemoteDesktopMuteCapability(['audio.mute']), false);
  assert.equal(hasRemoteDesktopMuteCapability(['audio.listen']), false);
  assert.equal(hasRemoteDesktopMuteCapability([]), false);
  assert.equal(hasRemoteDesktopMuteCapability(undefined), false);
  assert.equal(hasRemoteDesktopMuteCapability(null), false);
  assert.equal(hasRemoteDesktopMuteCapability('audio.mute'), false);
});

test('parseRemoteDesktopMuteStatus accepts valid messages, ignores unknown fields, and drops invalid states', () => {
  for (const state of ['off', 'on', 'local', 'unsupported']) {
    assert.equal(isRemoteDesktopMuteState(state), true);
    assert.deepEqual(parseRemoteDesktopMuteStatus({
      type: 'audio.mute.state', state, requested: true, extra: 'ignored', nested: { n: 1 },
    }), { state, requested: true, denied: false });
    assert.deepEqual(parseRemoteDesktopMuteStatus({
      type: 'audio.mute.state', state, requested: false, denied: true, unknownFlag: 42,
    }), { state, requested: false, denied: true });
  }

  for (const badState of ['muted', 'OFF', '', null, undefined, 1, {}]) {
    assert.equal(isRemoteDesktopMuteState(badState), false);
    assert.equal(parseRemoteDesktopMuteStatus({
      type: 'audio.mute.state', state: badState, requested: false,
    }), null);
  }

  for (const bad of [
    null,
    undefined,
    'audio.mute.state',
    [],
    { type: 'audio.mute', state: 'on', requested: true },
    { type: 'audio.mute.state', state: 'on', requested: 'true' },
    { type: 'audio.mute.state', state: 'on', requested: 1 },
    { type: 'audio.mute.state', state: 'on' },
    { type: 'audio.mute.state', state: 'off', requested: false, denied: false },
    { type: 'audio.mute.state', state: 'off', requested: false, denied: 'true' },
    { type: 'audio.mute.state', state: 'off', requested: false, denied: null },
  ]) {
    assert.equal(parseRemoteDesktopMuteStatus(bad), null);
  }
});

test('binary session gates canMuteThere on both capabilities and never sends audio.mute to older hosts', async t => {
  for (const caps of [undefined, [], ['audio.listen'], ['audio.mute']]) {
    const { session, state, controls, incoming } = await pair(t, caps);
    assert.equal(session.canMuteThere, false);
    await assert.rejects(session.muteThere(true), /not supported/);
    await state.control.write(encodeRemoteDesktopControlMessage({
      type: 'audio.mute.state', state: 'on', requested: true,
    }));
    assert.equal(controls.filter(m => m.type === 'audio.mute').length, 0);
    assert.equal(incoming.filter(m => m.type === 'audio.mute.state').length, 0);
  }
});

test('binary session sends audio.mute only while controlling and filters invalid inbound mute states', async t => {
  const { session, state, controls, incoming } = await pair(t, ['audio.listen', 'audio.mute']);
  assert.equal(session.canListen, true);
  assert.equal(session.canMuteThere, true);

  await session.muteThere(true);
  await session.muteThere(false);
  assert.deepEqual(controls.filter(m => m.type === 'audio.mute'), [
    { type: 'audio.mute', on: true },
    { type: 'audio.mute', on: false },
  ]);

  // Invalid state or bad fields are ignored quietly without breaking later control messages.
  await state.control.write(encodeRemoteDesktopControlMessage({
    type: 'audio.mute.state', state: 'future_state', requested: true,
  }));
  await state.control.write(encodeRemoteDesktopControlMessage({
    type: 'audio.mute.state', state: 'on', requested: 'yes',
  }));
  await state.control.write(encodeRemoteDesktopControlMessage({
    type: 'audio.mute.state', state: 'off', requested: false, denied: false,
  }));
  const validWithExtra = {
    type: 'audio.mute.state', state: 'on', requested: true, futureField: { v: 2 },
  };
  await state.control.write(encodeRemoteDesktopControlMessage(validWithExtra));
  await state.control.write(encodeRemoteDesktopControlMessage({
    type: 'audio.mute.state', state: 'local', requested: false,
  }));
  assert.deepEqual(incoming.filter(m => m.type === 'audio.mute.state'), [
    validWithExtra,
    { type: 'audio.mute.state', state: 'local', requested: false },
  ]);

  // View-only mode rejects audio.mute and sends nothing on the wire.
  await session.setMode('view');
  await assert.rejects(session.muteThere(true), /view-only/);
  assert.equal(controls.filter(m => m.type === 'audio.mute').length, 2);

  // Closed session reports canMuteThere as false and rejects.
  session.close();
  assert.equal(session.canMuteThere, false);
  await assert.rejects(session.muteThere(true), /not supported/);
});

test('binary session started in view mode refuses audio.mute until control is granted', async t => {
  const { session, state, controls } = await pair(t, ['audio.listen', 'audio.mute'], 'view');
  assert.equal(session.canMuteThere, true);
  await assert.rejects(session.muteThere(true), /view-only/);
  assert.equal(controls.filter(m => m.type === 'audio.mute').length, 0);

  await state.control.write(encodeRemoteDesktopControlMessage({
    type: 'mode.changed', viewerId: session.viewerId, mode: 'control',
  }));
  await session.muteThere(true);
  assert.deepEqual(controls.filter(m => m.type === 'audio.mute'), [{ type: 'audio.mute', on: true }]);
});
