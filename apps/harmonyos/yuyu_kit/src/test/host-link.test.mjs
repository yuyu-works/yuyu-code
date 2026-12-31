import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ChannelMessageTooLarge, ClientDataLane, currentCryptoPrimitives, encodeBase64Url, EncryptedChannel, formatDiskBytes,
  HostLink, MAX_CHANNEL_BYTES,
  MAX_UPLOAD_BYTES, NoiseHandshake, RemoteDesktopClient, LaneRequestError, encodeRemoteDesktopControlMessage,
  OwnRelayAccess, TerminalOutput, Vt100Emulator,
} from '../main/ets/index.ts';
import { controls, load, open, textOn } from './ets-page.mjs';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { HostImportState } from '../../../entry/src/main/ets/state/HostImportState.ts';
import { HostStorageState, canClean } from '../../../entry/src/main/ets/state/HostStorageState.ts';
import { DesktopChoices, RemoteDesktopViewer } from '../../../entry/src/main/ets/state/RemoteDesktopViewer.ts';
import { candidate, peerSystem, sdp } from './rd-p2p-fixture.mjs';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { buildTerminalsResizeParams } from '../../../entry/src/main/ets/state/TerminalProtocol.ts';
import { parseBotView } from '../../../entry/src/main/ets/state/BotProtocol.ts';
import { mayHaveArrived } from '../../../entry/src/main/ets/state/PendingSend.ts';
import * as kit from '../main/ets/index.ts';
import { personalAgentCopy, shareFailureText } from '../../../entry/src/main/ets/yuyu/YuyuPersonalAgentText.ts';
import { HostRequestNotStarted, HostSessions, isUnsentHostRequest } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { GitHubReferences, GitHubReferenceWatch } from '../../../entry/src/main/ets/state/GitHubReferences.ts';
import { SharePage } from '../../../entry/src/main/ets/yuyu/share/SharePage.ts';
import { ShareSession, countVisitors } from '../../../entry/src/main/ets/yuyu/share/ShareSession.ts';

async function until(predicate) {
  for (let i = 0; i < 1000; i++) {
    if (predicate()) return;
    await delay(1);
  }
  assert.fail('Host state did not settle');
}

async function fixture(t, welcome = () => ({}), options = {}, peers) {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const rounds = [];
  const states = [];
  const connections = [];
  const received = [];
  const dialer = {
    async dialDirect() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      const round = { messages: [], wireMessages: [], requests: [], closed: false };
      rounds.push(round);
      let frameHandler;
      let closeHandler;
      let channel;
      round.deliver = bytes => frameHandler(bytes);
      round.send = value => channel.send({ kind: 'json', value });
      round.sendBytes = (stream, data) => channel.send({ kind: 'bytes', stream, data });
      round.drop = () => closeHandler(1006);
      return {
        onFrame(handler) { frameHandler = handler; },
        onClose(handler) { closeHandler = handler; },
        close() { round.closed = true; },
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const response = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { round.deliver(bytes); },
              message(message) {
                // The ping a session begins with is no heartbeat, and here gets no answer.
                if (message.value?.type === 'ping' && !round.began) {
                  round.began = true;
                  return;
                }
                round.wireMessages.push(message);
                if (message.kind === 'json') {
                  round.messages.push(message.value);
                  if (message.value.type === 'request') round.requests.push(message.value);
                }
              },
              end(error) { throw error; },
            });
            frameHandler(response);
          } else {
            if (round.blockWrites) await round.blockWrites;
            if (round.closed) throw new Error('Transport closed');
            const before = round.wireMessages.length;
            await channel.receive(frame);
            for (const wire of round.wireMessages.slice(before)) {
              if (round.onMessage) await round.onMessage(wire);
              if (wire.kind !== 'json') continue;
              const message = wire.value;
              if (message.type === 'hello' && message.standby === 'join') {
                round.hello = message;
                await round.send({ type: 'standby' });
              } else if (message.type === 'hello' || message.type === 'standby.promote') {
                round.hello = message;
                await round.send({
                  type: 'welcome', protocol: 4, resume: 'test-token',
                  host: { name: 'Desktop', platform: 'linux', version: '1' }, device: { id: 'phone' },
                  ...await welcome(rounds.length, message),
                });
              }
              if (message.type === 'ping' && !round.manualPongs) await round.send({ type: 'pong' });
            }
          }
        },
      };
    },
  };
  const link = new HostLink(dialer, { appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' }, ...options }, {
    onState(state) { states.push(state); },
    onConnected(host, resumed, deviceId) { connections.push({ host, resumed, deviceId }); },
    onReceive(raw) { received.push(JSON.parse(raw)); },
  }, undefined, peers);
  t.after(() => link.close());
  const id = encodeBase64Url(hostKey.publicKey);
  const host = { id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 1234 }] };
  link.start(host, key);
  await until(() => connections.length === 1);
  return { link, rounds, states, connections, received, dialer, host, key };
}

const peerWelcome = () => ({ role: 'owner', features: ['p2p', 'p2p-data', 'data-lane'] });

test('peer signaling stays on encrypted control, counts for resume and opens a separate IK data lane', async t => {
  const system = peerSystem();
  const features = Object.freeze(['relay-regions']);
  const { link, rounds, dialer, host, received } = await fixture(t, peerWelcome, { features }, system);
  const [control] = rounds;
  for (const feature of ['relay-regions', 'p2p', 'p2p-data']) assert.ok(control.hello.features.includes(feature));
  const connect = dialer.dialDirect;
  dialer.dialDirect = async () => {
    dialer.dialDirect = connect;
    throw new Error('No direct data route');
  };
  const binding = link.desktopConnection(host.id, () => {}, () => {});
  const stages = [];
  binding.options.onStage = stage => stages.push(stage);
  binding.options.bypassPeerBackoff = true;
  const opening = ClientDataLane.dial(binding.options);
  await until(() => control.messages.some(m => m.type === 'p2p.candidate'));
  const { id } = control.messages.find(m => m.type === 'p2p.offer');
  assert.deepEqual(control.messages.filter(m => m.type.startsWith('p2p.')), [
    { type: 'p2p.offer', id, sdp }, { type: 'p2p.candidate', id, candidate, mid: '0' },
  ]);
  await control.send({ type: 'p2p.answer', id: 'stale', sdp });
  await control.send({ type: 'p2p.answer', id, sdp: 'm=audio 1 RTP' });
  await control.send({ type: 'p2p.candidate', id, candidate, mid: '0' });
  await control.send({ type: 'p2p.answer', id, sdp });
  const [peer] = system.peers;
  await until(() => peer.answers.length > 0);
  assert.deepEqual(peer.answers, [sdp]);
  assert.deepEqual(peer.remoteIce, [[candidate, '0']]);
  const [data] = peer.channels;
  assert.equal(data.label, 'kettu-data');
  const socket = await dialer.dialDirect();
  data.send = frame => socket.send(frame);
  socket.onFrame(bytes => data.events.onMessage(bytes));
  data.open();
  const lane = await opening;
  t.after(() => lane.close());
  assert.equal(lane.route, 'p2p');
  assert.deepEqual(stages, ['direct', 'p2p']);
  assert.equal(rounds[1].hello.role, 'data');
  await until(() => control.messages.some(m => m.type === 'ack' && m.received === 4));
  assert.deepEqual(received, []);
  control.drop();
  await until(() => rounds[2]?.hello !== undefined);
  assert.equal(rounds[2].hello.resume.received, 4);
  // This host replied with a new session. Only that welcome ends the independent lane.
  await until(() => lane.closed);
  assert.ok(peer.isClosed && data.isClosed && lane.closed);
});

test('a foreground lock stops peer traffic and requires a new viewer after unlock', async t => {
  const system = peerSystem();
  const { link, rounds, host } = await fixture(t, peerWelcome, {}, system);
  let ends = 0;
  const bind = () => link.desktopConnection(host.id, () => {}, () => { ends++; });
  const binding = bind();
  const opening = binding.options.openPeer(undefined, true);
  await until(() => rounds[0].messages.some(m => m.type === 'p2p.offer'));
  const { id } = rounds[0].messages.find(m => m.type === 'p2p.offer');
  const peer = system.peers[0];
  await rounds[0].send({ type: 'p2p.answer', id, sdp });
  await until(() => peer.answers.length > 0);
  const data = peer.channels[0];
  data.open();
  const transport = await opening;
  const late = data.events;
  let received = 0;
  transport.onFrame(() => { received++; });
  late.onMessage(Uint8Array.of(1));
  await transport.send(Uint8Array.of(2));
  link.setDesktopLocked(true);
  assert.ok(peer.isClosed && data.isClosed && binding.options.signal.aborted);
  late.onMessage(Uint8Array.of(3));
  await assert.rejects(transport.send(Uint8Array.of(4)));
  await assert.rejects(link.openPeerData(), { reason: 'closed' });
  assert.equal(received, 1);
  assert.equal(data.writes.length, 1);
  assert.equal(bind(), undefined);
  assert.equal(ends, 1);
  assert.equal(rounds[0].closed, false);
  link.setDesktopLocked(false);
  await assert.rejects(binding.options.openPeer(undefined, true), { reason: 'closed' });
  assert.equal(system.peers.length, 1);
  bind().dispose();
});

test('a peer belongs to its active control connection and foreground interval only', async t => {
  const system = peerSystem();
  const { link, rounds, connections, received } = await fixture(t, peerWelcome, {}, system);
  const closed = { name: 'P2pPunchError', reason: 'closed' };
  const first = assert.rejects(link.openPeerData(), closed);
  await until(() => rounds[0].messages.some(m => m.type === 'p2p.offer'));
  const old = rounds[0].messages.find(m => m.type === 'p2p.offer');
  const late = system.peers[0].events;
  rounds[0].drop();
  await first;
  await until(() => connections.length === 2);
  const second = assert.rejects(link.openPeerData(), closed);
  const next = rounds[1];
  await until(() => next.messages.some(m => m.type === 'p2p.offer'));
  late.onIceCandidate(candidate, '0');
  await next.send({ type: 'p2p.answer', id: old.id, sdp });
  await next.send({ type: 'event', event: { type: 'session.summary' } });
  await until(() => received.length === 1);
  assert.equal(received[0].type, 'event');
  assert.ok(!next.messages.some(m => m.id === old.id));
  assert.deepEqual(system.peers[1].answers, []);
  link.setForeground(false);
  await second;
  await assert.rejects(link.openPeerData(), closed);
  link.setForeground(true);
  for (const stop of [() => link.networkChanged(true), () => link.accountChanged(), () => link.close()]) {
    const attempt = assert.rejects(link.openPeerData(), closed);
    stop();
    await attempt;
  }
  assert.equal(system.peers.length, 5);
  assert.ok(system.peers.every(peer => peer.isClosed));
});

test('peer dialing requires a local adapter and data support in the authenticated welcome', async t => {
  const noAdapter = await fixture(t, peerWelcome);
  const system = peerSystem();
  const oldHost = await fixture(t, () => ({ features: ['p2p'] }), {}, system);
  assert.ok(!noAdapter.rounds[0].hello.features.includes('p2p-data'));
  for (const { link } of [noAdapter, oldHost]) {
    await assert.rejects(link.openPeerData(), { name: 'P2pPunchError', reason: 'unsupported' });
  }
  assert.deepEqual(system.peers, []);
});

test('desktop RPCs share ordered wire IDs but never replay or deliver events to the session client', async t => {
  const f = await fixture(t, round => round > 1 ? { resumed: { request: 1 } } : {});
  const events = [];
  let ended = 0;
  const open = id => f.link.desktopConnection(id, e => events.push(e), () => { ended++; });
  assert.equal(open('not-this-host'), undefined);
  const binding = open(f.host.id);
  assert.equal(binding.link.route, 'direct');
  assert.equal(open(f.host.id), undefined);
  const client = new RemoteDesktopClient(binding.link);
  const normal = f.link.send(JSON.stringify({ type: 'request', method: 'sessions.list', id: 41, params: {} }));
  const opening = client.openLegacy({ mode: 'view' });
  const first = f.rounds[0];
  await until(() => first.requests.length === 2);
  assert.deepEqual(first.requests.map(m => [m.id, m.method]), [[1, 'sessions.list'], [2, 'remoteDesktop.open']]);
  const event = { type: 'remoteDesktop.frame', viewerId: 'viewer', seq: 1, data: 'AA' };
  await first.send({ type: 'event', event });
  await first.send({ type: 'response', id: 2, result: { viewerId: 'viewer' } });
  assert.deepEqual(await opening, { viewerId: 'viewer' });
  assert.deepEqual(events, [event]);
  assert.deepEqual(f.received, []);
  const pending = assert.rejects(client.pause('viewer', true), /offline/);
  await until(() => first.requests.length === 3);
  first.drop();
  await pending;
  await until(() => f.connections.length === 2);
  assert.equal(ended, 1);
  assert.ok(binding.options.signal.aborted);
  assert.equal(f.rounds[1].hello.resume.received, 2);
  await assert.rejects(client.status(), /offline/);
  await f.rounds[1].send({ type: 'response', id: 3, result: {} });
  await f.rounds[1].send({ type: 'event', event });
  await f.rounds[1].send({ type: 'response', id: 1, result: [] });
  await normal;
  assert.deepEqual(f.received, [{ type: 'response', id: 41, result: [] }]);
  assert.deepEqual(f.rounds[1].requests, []);
  assert.deepEqual(events, [event]);
  binding.dispose();
  const next = open(f.host.id);
  next.dispose();
  assert.equal(ended, 1);
  await assert.rejects(next.link.request('remoteDesktop.status', {}), /offline/);
});

for (const cause of ['lock', 'background', 'account change', 'dispose', 'resume']) {
  test('a late legacy open after ' + cause + ' only closes the abandoned viewer', async t => {
    let account = 'first';
    const f = await fixture(t, n => n > 1 ? { resumed: { request: 1 } } : {}, { getAccount: () => account });
    const events = [];
    const bind = () => f.link.desktopConnection(f.host.id, e => events.push(e), () => {});
    const binding = bind();
    const opening = assert.rejects(new RemoteDesktopClient(binding.link).openLegacy({ mode: 'control' }), /offline/);
    const first = f.rounds[0];
    await until(() => first.requests.length === 1);
    const [open] = first.requests;
    assert.equal(open.method, 'remoteDesktop.open');
    if (cause === 'lock') f.link.setDesktopLocked(true);
    if (cause === 'background') f.link.setForeground(false);
    if (cause === 'account change') { account = 'second'; f.link.accountChanged(); }
    if (cause === 'dispose') binding.dispose();
    if (cause === 'resume') first.drop();
    await opening;
    assert.ok(binding.options.signal.aborted);
    if (cause === 'resume') await until(() => f.connections.length === 2);
    const active = f.rounds.at(-1);
    const reply = { type: 'response', id: open.id, result: { viewerId: 'abandoned' } };
    await active.send(reply);
    await active.send(reply);
    await active.send({ type: 'event', event: { type: 'remoteDesktop.frame', viewerId: 'abandoned' } });
    await active.send({ type: 'event', event: { type: 'session.summary' } });
    await until(() => f.received.length > 0);
    assert.deepEqual(events, []);
    assert.deepEqual(f.received, [{ type: 'event', event: { type: 'session.summary' } }]);
    await f.link.sendControl(JSON.stringify({ type: 'ping' }));
    assert.deepEqual(f.rounds.flatMap(round => round.requests).slice(1), [
      { type: 'request', id: 2, method: 'remoteDesktop.close', params: { viewerId: 'abandoned' } },
    ]);
    assert.equal(active.closed, false);
    f.link.setDesktopLocked(false);
    f.link.setForeground(true);
    bind().dispose();
  });
}

test('a fresh session can reuse an abandoned legacy open ID without closing another viewer', async t => {
  const f = await fixture(t);
  const binding = f.link.desktopConnection(f.host.id, () => {}, () => {});
  const opening = assert.rejects(binding.link.request('remoteDesktop.open', {}), /offline/);
  await until(() => f.rounds[0].requests.length === 1);
  f.rounds[0].drop();
  await opening;
  await until(() => f.connections.length === 2);
  const fresh = f.rounds[1];
  const sent = f.link.send(JSON.stringify({ type: 'request', id: 42, method: 'sessions.list', params: {} }));
  await until(() => fresh.requests.length === 1);
  assert.equal(fresh.requests[0].id, 1);
  await fresh.send({ type: 'response', id: 1, result: { viewerId: 'unrelated' } });
  await until(() => f.received.length > 0 || fresh.requests.length > 1);
  assert.equal(fresh.requests.length, 1);
  await sent;
  assert.equal(f.received[0].id, 42);
});

for (const explicit of [false, true]) {
  test('an acknowledged legacy open closes exactly once ' + (explicit ? 'with' : 'without') + ' viewer cleanup', async t => {
    const f = await fixture(t);
    const binding = f.link.desktopConnection(f.host.id, () => {}, () => {
      if (explicit) void binding.link.request('remoteDesktop.close', { viewerId: 'known' }).catch(() => {});
    });
    const opening = binding.link.request('remoteDesktop.open', { mode: 'view' });
    const round = f.rounds[0];
    await until(() => round.requests.length === 1);
    await round.send({ type: 'response', id: 1, result: { viewerId: 'known' } });
    await opening;
    f.link.setDesktopLocked(true);
    await f.link.sendControl(JSON.stringify({ type: 'ping' }));
    assert.deepEqual(round.requests.slice(1), [
      { type: 'request', id: 2, method: 'remoteDesktop.close', params: { viewerId: 'known' } },
    ]);
  });
}

test('desktop teardown only lets the original legacy viewer release input and close before backgrounding', async t => {
  const f = await fixture(t);
  const sent = [];
  const issue = (method, params = {}) => {
    sent.push(binding.link.request('remoteDesktop.' + method, { viewerId: 'v', ...params }).catch(() => {}));
  };
  const binding = f.link.desktopConnection(f.host.id, () => {}, () => {
    issue('takeOver');
    issue('input', { event: { kind: 'text', text: 'discard' } });
    issue('input', { event: { kind: 'key', code: 'KeyA', action: 'up' } });
    issue('releaseAll');
    issue('close');
    binding.dispose();
  });
  f.link.setForeground(false);
  await Promise.all(sent);
  await until(() => f.rounds[0].requests.length >= 3);
  assert.deepEqual(f.rounds[0].requests.map(r => r.method),
    ['remoteDesktop.input', 'remoteDesktop.releaseAll', 'remoteDesktop.close']);
  assert.equal(f.rounds[0].requests[0].params.event.action, 'up');
  assert.equal(binding.options.signal.aborted, true);
  await assert.rejects(binding.link.request('remoteDesktop.close', { viewerId: 'v' }), /offline/);
});

test('desktop options keep negotiated capabilities, restrict owner routes and cancel stale attempts', async t => {
  const pin = encodeBase64Url(new Uint8Array(32));
  const own = 'https://owner.invalid';
  const official = 'https://verified.invalid';
  const other = 'https://other.invalid';
  const relay = { id: 'a'.repeat(26), urls: [], owns: [{ url: own, pin }, { url: official, pin }, { url: other }] };
  const f = await fixture(t, () => ({ ...peerWelcome(), relay }), {
    getRelayPin: origin => origin === official ? pin : null,
    resolveRelayTargets: (_relay, options) => {
      assert.equal(options.includeOfficial, false);
      return [
        { origin: other, pin: null, sendsToken: true },
        { origin: official, pin, sendsToken: false, own: true },
        { origin: own, pin: null, sendsToken: false },
        { origin: own, pin, sendsToken: false },
      ];
    },
  }, peerSystem());
  let ended = 0;
  const open = () => f.link.desktopConnection(f.host.id, () => {}, () => { ended++; });
  const binding = open();
  assert.deepEqual(binding.options.relayTargets, [{ origin: own, pin, sendsToken: false, own: true }]);
  assert.deepEqual(binding.options.controlFeatures, peerWelcome().features);
  await assert.rejects(binding.link.request('remoteDesktop.open', {}));
  const stages = [];
  binding.options.onStage = stage => stages.push(stage);
  const lane = await ClientDataLane.dial(binding.options);
  assert.deepEqual(stages, ['direct']);
  assert.equal(lane.route, 'direct');
  lane.close();
  f.link.setForeground(false);
  assert.equal(open(), undefined);
  assert.equal(ended, 1);
  await assert.rejects(ClientDataLane.dial(binding.options));
  f.link.setForeground(true);
  await assert.rejects(binding.options.openPeer(undefined, true), { reason: 'closed' });
  for (const invalidate of [() => f.link.accountChanged(), () => f.link.networkChanged(true), () => f.link.close()]) {
    const next = open();
    invalidate();
    assert.ok(next.options.signal.aborted);
    await assert.rejects(next.link.request('remoteDesktop.status', {}), /offline/);
  }
  assert.equal(ended, 4);
});

test('a comparison does not start on a relay withdrawn just after authentication', async t => {
  const origin = 'https://candidate.corp.test';
  let allowed = true;
  const ownRelayAccess = new OwnRelayAccess(() => allowed);
  const f = await fixture(t, () => ({ features: ['bytes'] }), { ownRelayAccess });
  f.dialer.dialRelay = f.dialer.dialDirect;
  const endpoint = { ...f.host, addresses: [], relay: { id: 'a'.repeat(26), urls: [], own: { url: origin } } };
  const candidate = f.link.makeConnection();
  t.after(() => candidate.disconnect());
  await candidate.prepare(endpoint, f.key, candidate.routes(endpoint, false));
  allowed = false;
  await assert.rejects(candidate.openTrial());
  assert.equal(f.rounds[0].closed, false);
});

test('a relay withdrawn between its welcome and handoff cannot replace a working route', async t => {
  const origin = 'https://candidate.corp.test';
  let allowed = true;
  const ownRelayAccess = new OwnRelayAccess(() => allowed);
  const f = await fixture(t, () => ({ features: ['bytes'] }), { ownRelayAccess });
  const original = f.link.connection;
  f.dialer.dialRelay = f.dialer.dialDirect;
  const endpoint = { ...f.host, addresses: [], relay: { id: 'a'.repeat(26), urls: [], own: { url: origin } } };
  const candidate = f.link.makeConnection();
  await candidate.prepare(endpoint, f.key, candidate.routes(endpoint, false));
  const prepared = candidate.connectPrepared.bind(candidate);
  candidate.connectPrepared = async options => {
    const welcome = await prepared(options);
    allowed = false;
    return welcome;
  };
  assert.equal(await f.link.move(original, candidate, false), false);
  assert.equal(f.link.connection, original);
  assert.equal(f.rounds[0].closed, false);
  assert.equal(f.rounds[1].closed, true);
  assert.equal(f.connections.length, 1);
});

test('a policy change closes the actual owner lane without closing LAN or the other viewer', async t => {
  const a = 'https://a.corp.test';
  const b = 'https://b.corp.test';
  const relay = { id: 'a'.repeat(26), urls: [], owns: [{ url: a }, { url: b }] };
  const allowed = new Set([a, b]);
  const ownRelayAccess = new OwnRelayAccess(origin => allowed.has(origin));
  const f = await fixture(t, () => ({ ...peerWelcome(), relay }), { ownRelayAccess });
  const socket = f.dialer.dialDirect;
  f.dialer.dialDirect = async () => { throw new Error('No direct route'); };
  f.dialer.dialRelay = async () => socket();
  const desktop = f.link.desktopConnection(f.host.id, () => {}, () => {});
  const live = f.link.computerLiveConnection(f.host.id, 'r', 's', () => {}, () => {});
  const lane = await ClientDataLane.dial(desktop.options);
  assert.equal(lane.route, 'ownRelay');
  const other = await live.options.dialer.dialRelay(b, relay.id, null);
  let closed = false;
  other.onClose(() => { closed = true; });
  allowed.delete(b);
  ownRelayAccess.refresh();
  assert.equal(closed, true);
  assert.equal(lane.closed, false);
  allowed.delete(a);
  ownRelayAccess.refresh();
  await until(() => lane.closed);
  assert.equal(f.rounds[0].closed, false);
  assert.equal(f.link.signal, 'connected');
});

test('desktop dials a ranked owner with its pin and no token, rechecking policy after the direct race', async t => {
  const origin = 'https://owner.invalid';
  const pin = encodeBase64Url(new Uint8Array(32));
  const relay = { id: 'a'.repeat(26), urls: [origin], own: { url: origin, pin } };
  let allowed = true;
  const f = await fixture(t, () => ({ ...peerWelcome(), relay }), {
    resolveRelayTargets: () => allowed ? [{ origin, pin, sendsToken: false }] : [],
  });
  const socket = f.dialer.dialDirect;
  const calls = [];
  f.dialer.dialDirect = async () => { throw new Error('No direct route'); };
  f.dialer.dialRelay = async (url, id, token, drain, expectedPin) => {
    calls.push([url, id, token, expectedPin]);
    return socket();
  };
  const open = () => f.link.desktopConnection(f.host.id, () => {}, () => {});
  const first = open();
  const lane = await ClientDataLane.dial(first.options);
  assert.equal(lane.route, 'ownRelay');
  assert.deepEqual(calls, [[origin, relay.id, null, pin]]);
  lane.close();
  first.dispose();
  const next = open();
  next.options.onStage = stage => { if (stage === 'ownRelay') allowed = false; };
  await assert.rejects(ClientDataLane.dial(next.options).then(lane => lane.close()), { relay: 'failed' });
  assert.equal(calls.length, 1);
});

test('resuming an unread retry replays the original failure and returns skipped', async t => {
  const f = await fixture(t, round => round > 1 ? { resumed: { request: 0 } } : {});
  const wire = new LiveSessions('h1', 'Mac');
  const failure = { noticeId: 'n', turnId: 'turn-a' };
  const retry = wire.retrySession('s', { agentId: 'backup' }, failure);
  const done = f.link.send(JSON.stringify(retry));
  await until(() => f.rounds[0].requests.length === 1);
  f.rounds[0].drop();
  await until(() => f.connections.length === 2 && f.rounds[1].requests.length === 1);
  const [replayed] = f.rounds[1].requests;
  await f.rounds[1].send({ type: 'response', id: replayed.id, result: 'skipped' });
  await done;
  assert.equal(replayed.method, 'sessions.retry');
  assert.deepEqual(replayed.params, { sessionId: 's', switchAgent: { agentId: 'backup' }, failure });
  assert.equal(wire.receive(f.received[0]).result, 'skipped');
});

test('resume preserves read requests, retransmits unread requests with fresh wire IDs and carries receive cursor', async t => {
  const f = await fixture(t, round => round > 1 ? { resumed: { request: 1 } } : {});
  const one = f.link.send(JSON.stringify({ type: 'request', id: 41, method: 'sessions.prompt', params: {} }));
  const two = f.link.send(JSON.stringify({ type: 'request', id: 42, method: 'sessions.queue', params: {} }));
  await until(() => f.rounds[0].requests.length === 2);
  await f.rounds[0].send({ type: 'event', event: { type: 'session.summary' } });
  await until(() => f.received.length === 1);
  f.rounds[0].drop();
  await until(() => f.connections.length === 2 && f.rounds[1].requests.length === 1);
  assert.deepEqual(f.rounds[1].hello.resume, { token: 'test-token', received: 1 });
  assert.deepEqual(f.rounds[1].requests.map(request => [request.id, request.method]), [[3, 'sessions.queue']]);
  assert.equal(f.connections[1].resumed, true);
  await f.rounds[1].send({ type: 'response', id: 1, result: null });
  await f.rounds[1].send({ type: 'response', id: 3, result: { itemId: 'queued' } });
  await Promise.all([one, two]);
  assert.deepEqual(f.received.slice(1).map(message => message.id), [41, 42]);
  await until(() => f.rounds[1].messages.some(message => message.type === 'ack' && message.received === 3));
  assert.equal(f.states.includes('reconnecting'), true);
});

for (const method of ['roles.save', 'sessions.snapshot']) {
  test('losing half a streamed ' + method + ' reply never becomes a refusal on resume', async t => {
    const f = await fixture(t, round => round > 1 ? { resumed: { request: 1 } } : {});
    const old = f.rounds[0];
    const done = f.link.send(JSON.stringify({ type: 'request', id: 81, method, params: {} }))
      .then(() => 'answered', error => error.message);
    await until(() => old.requests.length === 1);
    const bytes = Buffer.from('{"entries":[]}');
    await old.send({ type: 'response.stream', id: 1, stream: 2, size: bytes.length });
    await old.sendBytes(2, bytes.subarray(0, 7));
    await until(() => f.link.connection.downloads.active.get(2)?.offset === 7);
    old.drop();
    await until(() => f.connections.length === 2);
    assert.deepEqual(f.received, []);
    const next = f.rounds[1];
    assert.equal(next.hello.resume.received, 2);
    if (method === 'roles.save') {
      assert.equal(await done, 'transport');
      assert.deepEqual(next.requests, []);
    } else {
      await until(() => next.requests.length === 1);
      assert.equal(next.requests[0].method, method);
      assert.notEqual(next.requests[0].id, 1);
      await next.send({ type: 'response', id: next.requests[0].id, result: { entries: [] } });
      assert.equal(await done, 'answered');
      assert.deepEqual(f.received, [{ type: 'response', id: 81, result: { entries: [] } }]);
    }
    assert.equal(f.link.requests.size, 0);
    assert.equal(f.link.inFlight.size, 0);
  });
}

test('resume never repeats a worktree retry or skip, even when the host did not read it', async t => {
  // src/remote-host/server.ts:2285,2738 (resume cursor) and src/agent-host/host.ts:12427-12431 (list without since).
  const f = await fixture(t, round => round > 1 ? { resumed: { request: 0 } } : {});
  const actions = ['worktrees.retrySetup', 'worktrees.skipSetup'].map((method, i) =>
    f.link.send(JSON.stringify({ type: 'request', id: 41 + i, method, params: { sessionId: 's' + i } }))
      .then(() => 'answered', () => 'unconfirmed'));
  await until(() => f.rounds[0].requests.length === 2);
  f.rounds[0].drop();
  await until(() => f.connections.length === 2);
  const read = f.link.send(JSON.stringify({ type: 'request', id: 43, method: 'sessions.list', params: {} }));
  await until(() => f.rounds[1].requests.some(r => r.method === 'sessions.list'));
  await f.rounds[1].send({ type: 'response', id: f.rounds[1].requests.at(-1).id, result: [] });
  await read;
  assert.deepEqual(f.rounds[1].requests.map(r => r.method), ['sessions.list']);
  assert.deepEqual(await Promise.all(actions), ['unconfirmed', 'unconfirmed']);
});

test('unread role writes never replay on resume, while role reads still recover', async t => {
  const f = await fixture(t, round => round > 1 ? { resumed: { request: 0 } } : {});
  const call = (id, method) => f.link.send(JSON.stringify({ type: 'request', id, method, params: {} }));
  const writes = [call(1, 'roles.save'), call(2, 'roles.delete')].map(p => p.catch(e => e.message));
  const read = call(3, 'roles.list');
  await until(() => f.rounds[0].requests.length === 3);
  f.rounds[0].drop();
  await until(() => f.connections.length === 2 && f.rounds[1].requests.some(r => r.method === 'roles.list'));
  const replay = f.rounds[1].requests;
  await f.rounds[1].send({ type: 'response', id: replay.at(-1).id, result: { roles: [] } });
  await read;
  assert.deepEqual(replay.map(r => r.method), ['roles.list']);
  assert.deepEqual(await Promise.all(writes), ['Request cancelled', 'Request cancelled']);
});

test('reconnecting never sends a storage cleanup or an import batch again', async t => {
  const f = await fixture(t, n => n > 1 ? { resumed: { request: 0 } } : {});
  const writes = ['storage.clean', 'sessions.importBatch'].map((method, i) =>
    f.link.send(JSON.stringify({ type: 'request', id: i + 1, method, params: {} })).catch(e => e.message));
  await until(() => f.rounds[0].requests.length === 2);
  f.rounds[0].drop();
  await until(() => f.connections.length === 2);
  const read = f.link.send(JSON.stringify({ type: 'request', id: 3, method: 'storage.scan', params: null }));
  await until(() => f.rounds[1].requests.some(r => r.method === 'storage.scan'));
  await f.rounds[1].send({ type: 'response', id: f.rounds[1].requests.at(-1).id, result: {} });
  await read;
  assert.deepEqual(f.rounds[1].requests.map(r => r.method), ['storage.scan'], 'writes replayed on resume');
  assert.deepEqual(await Promise.all(writes), ['Request cancelled', 'Request cancelled']);
});

async function linkedApp(t, overrides = {}, account, resume = false) {
  const { link, rounds, connections } = await fixture(t, n => ({
    features: ['bytes'], account, ...(resume && n > 1 ? { resumed: { request: 0 } } : {})
  }));
  const securityLock = { isLocked: false, lockCount: 0 };
  const { store } = openApp(new Map(), { securityLock, ...overrides });
  const connection = {
    connectionGeneration: 1, connect: async () => {}, send: (...args) => link.send(...args),
    cancelRequest: id => link.cancelRequest(id),
  };
  store.newLink = () => connection;
  store.savedHosts.set('h1', { id: 'h1', name: 'Mac', account: connections[0].host.account });
  store.connections.delete('h1');
  store.hostOnline = () => true;
  store.receiveUpdate = () => {};
  await store.reconnect('h1');
  const client = store.clients.get('h1');
  t.after(() => client.close());
  link.callbacks.onReceive = raw => client.receive(JSON.parse(raw));
  await until(() => rounds[0].began);
  return { store, securityLock, link, client, peer: rounds[0], connection, rounds, connections };
}

// Only the peer is simulated. Let HostLink decide whether a dropped write was ever sent.
async function sharingLink(t, resume) {
  const { store, link, connection, rounds, connections } = await linkedApp(t, {}, undefined, resume);
  const { ArtifactShareSheet } = load('yuyu/share/ShareSheet.ets', {
    SharePage, ShareSession, countVisitors, emptyInstanceSnapshot: () => ({ policy: { allowPublicSharing: true } }),
    setTimeout: () => 0, clearTimeout() {}
  });
  const host = {
    status: { kettu: { offered: true, account: { email: 'a@example.com' } }, cloudflare: { accountId: 'cf' }, published: [] },
    writes: [], failures: [],
    async open(version) {
      const sheet = open(ArtifactShareSheet, { store, art: { hostId: 'h1', id: 'a' }, headVersion: version });
      t.after(() => sheet.aboutToDisappear());
      await until(() => sheet.snapshot.availability !== 'loading');
      const session = sheet.session;
      return {
        view: () => sheet.snapshot,
        select: value => session.select(sheet.snapshot.serial, value),
        act: (action = 'publish', confirmed = false) => session.perform(sheet.snapshot.serial, action, confirmed),
        item: kind => session.item(sheet.snapshot.serial, kind, 'Code'),
        refresh: () => session.open(),
        close: () => sheet.aboutToDisappear()
      };
    },
    async reconnect() {
      rounds[0].drop();
      store.hostOnline = () => false;
      store.notifyHostAvailabilityChanged('h1');
      await until(() => connections.length === 2);
      assert.equal(connections[1].resumed, resume);
      connection.connectionGeneration++;
      listen(rounds[1]);
      store.hostOnline = () => true;
      store.notifyHostAvailabilityChanged('h1');
    }
  };
  const send = connection.send;
  connection.send = async (...args) => {
    try {
      await send(...args);
    } catch (error) {
      host.failures.push([args[4], error.message]);
      throw error;
    }
  };
  function listen(peer) {
    peer.onMessage = async ({ value }) => {
      if (value?.type !== 'request') return;
      const { method, params, id } = value;
      let result;
      if (method === 'host.info') result = { sharing: true };
      else if (method === 'sharing.refresh') result = host.status;
      else if (method === 'sharing.visitors') result = 0;
      else {
        host.writes.push({ method, ...params });
        if (peer === rounds[0]) return;
        result = { failed: 'storage_full' };
      }
      await peer.send({ type: 'response', id, result });
    };
  }
  listen(rounds[0]);
  return { host, link, peer: rounds[0] };
}

for (const resume of [true, false]) {
  for (const target of ['cloudflare', 'kettu']) {
    test('sharing keeps a dispatched ' + target + ' publish across a lost reply, resume=' + resume, async t => {
      const { host, peer } = await sharingLink(t, resume);
      const cloud = target === 'cloudflare';
      const access = cloud ? 'public' : 'private';
      const empty = host.status;
      const page = { id: 'a', version: 11, target, access, url: 'https://page.example/' };
      const old = { ...empty, unanswered: [{ id: 'a', access, otherAccount: false, unmatched: true }] };
      if (resume && !cloud) host.status = old;
      const first = await host.open(11);
      first.select(target);
      const write = first.act();
      await until(() => peer.requests.some(r => r.method === 'sharing.publish'));
      first.close();
      await host.reconnect();
      await write;
      assert.deepEqual(host.failures, [['noReplay', 'Request cancelled']]);
      const original = [{ method: 'sharing.publish', id: 'a', version: 11, target, access }];
      const other = { ...empty, published: [page], cloudflare: { accountId: 'other' },
        kettu: { offered: true, account: { email: 'other@example.com' } } };
      for (host.status of [host.status, old, other, { ...empty, published: [{ ...page, otherAccount: true }] },
        { ...empty, published: [{ ...page, version: 10 }] },
        { ...empty, published: [{ ...page, target: cloud ? 'kettu' : 'cloudflare', access: 'public' }] },
        { ...empty, published: [{ ...page, access: 'code' }] }, empty]) {
        const next = await host.open(12);
        next.select(cloud ? 'private' : 'public');
        await next.act();
        await next.act('update');
        await next.act('access:public');
        assert.deepEqual(host.writes, original);
        next.close();
      }
      const last = await host.open(12);
      assert.equal(last.view().availability, 'pending');
      host.status = { ...empty, published: [page] };
      await last.refresh();
      assert.equal(last.view().plan.link, true);
      await last.act('access:public');
      assert.deepEqual(host.writes, original);
      if (!cloud) {
        await last.act('access:public', true);
        assert.deepEqual(host.writes[1], { method: 'sharing.setAccess', id: 'a', access: 'public' });
      }
    });
  }
}

test('sharing releases a local publish cancelled before the transport write', async t => {
  const { host, link, peer } = await sharingLink(t, false);
  const first = await host.open(11);
  const held = Promise.withResolvers();
  t.after(held.resolve);
  peer.blockWrites = held.promise;
  const connection = link.connection;
  connection.sendPing();
  const result = first.act();
  await until(() => connection.channel.normalQueue.length === 1);
  first.close();
  await host.reconnect();
  held.resolve();
  await result;
  assert.deepEqual(host.failures, [['noReplay', 'offline']]);
  assert.deepEqual(host.writes, []);
  const next = await host.open(12);
  await next.act();
  assert.deepEqual(host.writes, [{ method: 'sharing.publish', id: 'a', version: 12, target: 'kettu', access: 'private' }]);
});

test('sharing keeps the open viewer read-only until a new receipt settles on the resumed link', async t => {
  const { host } = await sharingLink(t, true);
  const sheet = await host.open(11);
  const write = sheet.act();
  await until(() => host.writes.length === 1);
  await host.reconnect();
  await write;
  await until(() => sheet.view().availability !== 'loading');
  assert.equal(sheet.view().availability, 'pending');
  const receipt = { id: 'a', access: 'private', otherAccount: false };
  host.status.unanswered = [receipt];
  await sheet.refresh();
  await sheet.act();
  assert.equal(host.writes.length, 1);
  host.status.unanswered = [{ ...receipt, unmatched: true }];
  await sheet.refresh();
  assert.equal(sheet.view().plan.notice, 'unmatched');
  assert.equal(host.writes.length, 1);
  await sheet.act();
  assert.equal(host.writes.length, 2);
});

test('sharing protects a code when a timed-out write is still queued during a successful refresh', async t => {
  const { host, peer } = await sharingLink(t, false);
  const page = { id: 'a', url: 'https://page.example/', version: 11, target: 'kettu', access: 'code', code: 'test' };
  host.status.published = [page];
  const first = await host.open(11);
  const result = first.act('newCode');
  await until(() => host.writes.length === 1);
  // The remote host reports an admin timeout without cancelling work in the main process.
  const { id } = peer.requests.find(request => request.method === 'sharing.newCode');
  await peer.send({ type: 'error', id, error: { code: 'internal', message: 'Request timed out' } });
  await result;
  first.close();
  const second = await host.open(11);
  await second.refresh();
  assert.equal(second.item('code'), undefined);
  assert.equal(second.item('send'), undefined);
  assert.deepEqual(second.item('copy'), { text: page.url, sensitive: false });
  assert.ok(peer.requests.filter(r => r.method === 'sharing.refresh').length >= 3);
  second.close();
  host.status.published = [{ ...page, code: 'next' }];
  const last = await host.open(11);
  assert.equal(last.item('code')?.text, 'NEXT');
  assert.deepEqual(host.writes, [{ method: 'sharing.newCode', id: 'a' }]);
});

test('a queued task change waits for a new tap after locking, while a sent retry keeps its reply', async t => {
  const { store, securityLock, link, peer, client } = await linkedApp(t);
  const { TaskScreen } = load('pages/TaskScreen.ets', {});
  const page = Object.assign(new TaskScreen.struct(), { store, hostId: 'h1', taskId: 'task' });
  const failures = [];
  store.showToast = text => failures.push(text);
  const retry = () => page.runAction(() => store.retryTaskStep('h1', 'task', 'step'));
  const held = Promise.withResolvers();
  t.after(held.resolve);
  peer.blockWrites = held.promise;
  link.connection.sendPing();
  const first = retry();
  await until(() => link.connection.channel.normalQueue.length === 1);
  assert.equal(page.actionBusy, true);
  securityLock.isLocked = true;
  securityLock.lockCount++;
  held.resolve();
  const refresh = client.call(client.wire.request('sessions.list'));
  await until(() => peer.requests.at(-1)?.method === 'sessions.list');
  assert.deepEqual(peer.requests.map(r => r.method), ['sessions.list']);
  await peer.send({ type: 'response', id: peer.requests[0].id, result: [] });
  await Promise.all([first, refresh]);
  assert.equal(page.actionBusy, false);
  assert.equal(failures.length, 1);
  securityLock.isLocked = false;
  assert.deepEqual(peer.requests.map(r => r.method), ['sessions.list']);
  const second = retry();
  await until(() => peer.requests.at(-1)?.method === 'tasks.retry');
  securityLock.isLocked = true;
  securityLock.lockCount++;
  await peer.send({ type: 'response', id: peer.requests.at(-1).id,
    result: { id: 'task', status: 'running', updatedAt: 2, needs: [] } });
  await second;
  assert.equal(page.actionBusy, false);
  assert.equal(failures.length, 1);
  assert.equal(store.tasks[0].id, 'task');
  assert.deepEqual(peer.requests.map(r => r.method), ['sessions.list', 'tasks.retry']);
});

test('an upload behind a heartbeat checks access before opening the stream', async t => {
  const { link, peer, client, securityLock } = await linkedApp(t);
  const held = Promise.withResolvers();
  t.after(held.resolve);
  peer.blockWrites = held.promise;
  link.connection.sendPing();
  const upload = client.call(client.wire.request('files.upload', { source: { bytes: null } }),
    Uint8Array.of(1)).catch(error => error);
  await until(() => link.connection.channel.normalQueue.length === 1);
  securityLock.isLocked = true;
  securityLock.lockCount++;
  held.resolve();
  const read = link.send(JSON.stringify({ type: 'request', id: 200, method: 'sessions.list' }));
  await until(() => peer.requests.at(-1)?.method === 'sessions.list');
  assert.equal(peer.messages.some(message => message.type === 'stream.open'), false);
  assert.deepEqual(peer.requests.map(request => request.method), ['sessions.list']);
  assert.ok(isUnsentHostRequest(await upload));
  await peer.send({ type: 'response', id: peer.requests[0].id, result: [] });
  await read;
});

test('an ordinary queued change belongs to the same unlocked foreground, computer and account', async t => {
  const { store, connection, link, peer, securityLock } = await linkedApp(t);
  peer.onMessage = message => {
    if (message.value?.type === 'request') return peer.send({ type: 'response', id: message.value.id, result: null });
  };
  for (const change of [
    () => securityLock.lockCount++, () => connection.connectionGeneration++,
    () => store.accountConnectionEpoch++, () => { store.foreground = false; },
    () => { store.savedHosts.get('h1').account = 'another'; },
  ]) {
    const held = Promise.withResolvers();
    t.after(held.resolve);
    peer.blockWrites = held.promise;
    link.connection.sendPing();
    const push = store.requestHost('h1', 'git.push', {}).catch(error => error);
    await until(() => link.connection.channel.normalQueue.length === 1);
    change();
    held.resolve();
    const error = await push;
    assert.equal(peer.requests.length, 0);
    assert.ok(isUnsentHostRequest(error));
    store.foreground = true;
  }
});

test('a lock after staging an upload cancels the stream before the file change', async t => {
  const { peer, client, securityLock } = await linkedApp(t);
  peer.onMessage = message => {
    if (message.value?.type === 'stream.end') {
      securityLock.isLocked = true;
      securityLock.lockCount++;
    }
  };
  const upload = client.call(client.wire.request('files.upload', { source: { bytes: null } }),
    Uint8Array.of(1)).catch(error => error);
  await until(() => peer.requests.length || peer.messages.some(message => message.type === 'stream.cancel'));
  assert.deepEqual(peer.requests, []);
  assert.ok(isUnsentHostRequest(await upload));
  assert.equal(peer.closed, false);
});

test('a change already writing its first frame finishes and receives its reply under the lock', async t => {
  const { store, link, peer, securityLock } = await linkedApp(t);
  const channel = link.connection.channel;
  const write = channel.writeFrame.bind(channel);
  let frames = 0;
  channel.writeFrame = async (...args) => {
    await write(...args);
    if (++frames === 1) {
      securityLock.isLocked = true;
      securityLock.lockCount++;
    }
  };
  const retry = store.retryTaskStep('h1', 'task', 'step', 'x'.repeat(MAX_CHANNEL_BYTES), () => true)
    .catch(error => error);
  await until(() => peer.requests.length || peer.closed);
  assert.deepEqual(peer.requests.map(request => request.method), ['tasks.retry']);
  assert.ok(frames > 1);
  await peer.send({ type: 'response', id: peer.requests[0].id,
    result: { id: 'task', status: 'running', updatedAt: 2, needs: [] } });
  assert.equal((await retry).summary.id, 'task');
  assert.equal(peer.closed, false);
});

test('app lock blocks extension undo at enqueue and behind an upload until a new tap', async t => {
  const { link, rounds } = await fixture(t, () => ({ features: ['bytes'] }));
  const peer = rounds[0];
  const blocked = Promise.withResolvers();
  t.after(blocked.resolve);
  peer.onMessage = message => {
    if (message.kind === 'bytes') return blocked.promise;
    if (message.value?.type === 'request') return peer.send({ type: 'response', id: message.value.id, result: null });
  };
  let locked = false;
  let queued = 0;
  const client = new HostSessions('mac', 'Mac', (...args) => {
    queued++;
    return link.send(...args);
  }, () => {});
  t.after(() => client.close());
  client.isAppLocked = () => locked;
  link.callbacks.onReceive = raw => client.receive(JSON.parse(raw));
  const undo = () => client.call(client.wire.undoExtensionChange('session', 'entry'), undefined, () => true);
  const upload = link.send(attachment(500), Uint8Array.of(1));
  await until(() => peer.wireMessages.some(m => m.kind === 'bytes'));
  const pending = undo().catch(error => error.message);
  assert.equal(queued, 1);
  locked = true;
  blocked.resolve();
  await upload;
  assert.equal(await pending, 'offline');
  await assert.rejects(undo(), /Unlock the app|请先解锁应用/);
  assert.equal(queued, 1);
  locked = false;
  assert.deepEqual(peer.requests.map(r => r.method), ['attachments.add']);
  await undo();
  assert.deepEqual(peer.requests.map(r => r.method), ['attachments.add', 'market.undoExtensionChange']);
});

const connectionActions = [
  'settings.update', 'notifications.set', 'memory.setEnabled', 'memory.setBotEnabled',
  'plugins.install', 'plugins.setChannelKinds',
  'plugins.linkCard', 'market.undoExtensionChange',
  'terminals.input', 'terminals.create',
  'worktrees.retrySetup', 'worktrees.skipSetup', 'roles.save', 'roles.delete',
  'sessions.importBatch', 'storage.clean', 'usage.clearRecord', 'diagnostics.clearVerbose', 'sshVault.importServers',
  'sshVault.upsertServer', 'sshVault.upsertCredential',
  'agents.draftReport', 'host.report', 'host.submitReport',
  'fs.write', 'fs.delete', 'fs.mkdir', 'fs.rename', 'files.upload', 'genui.saveState',
];

function sendActions(link, firstId) {
  const outcomes = {};
  for (const [i, method] of connectionActions.entries()) {
    const upload = method === 'files.upload';
    const params = upload ? { source: { bytes: null } } : {};
    const raw = JSON.stringify({ type: 'request', id: firstId + i, method, params });
    void link.send(raw, upload ? Uint8Array.of(7) : undefined).then(
      () => { outcomes[method] = 'answered'; },
      error => { outcomes[method] = error.message; });
  }
  return outcomes;
}

async function checkActions(outcomes, reason) {
  // Pending calls must already have failed, without waiting for another welcome.
  await new Promise(setImmediate);
  assert.deepEqual({ ...outcomes }, Object.fromEntries(connectionActions.map(method => [method, reason])));
}

test('connection actions fail on drop, refuse to queue and never cross a resumed or fresh session', async t => {
  for (const resumed of [true, false]) {
    const welcome = Promise.withResolvers();
    const f = await fixture(t, round => round === 1 ? { features: ['bytes'] } : welcome.promise);
    const send = (id, method) => f.link.send(JSON.stringify({ type: 'request', id, method, params: {} }))
      .then(() => 'answered', error => error.message);
    const sent = sendActions(f.link, 1);
    const controls = ['files.write', 'fs.roots'];
    const pending = controls.map((method, i) => send(50 + i, method));
    await until(() => f.rounds[0].requests.length === connectionActions.length + controls.length);
    assert.deepEqual(f.rounds[0].requests.map(r => r.method), [...connectionActions, ...controls]);
    f.rounds[0].drop();
    await until(() => f.rounds[1]?.hello);
    await checkActions(sent, 'Request cancelled');
    await checkActions(sendActions(f.link, 101), 'offline');
    const barrier = send(200, 'sessions.list');
    welcome.resolve({ features: ['bytes'], ...(resumed ? { resumed: { request: 0 } } : {}) });
    const next = f.rounds[1];
    await until(() => next.requests.some(r => r.method === 'sessions.list'));
    assert.deepEqual(next.requests.map(r => r.method), resumed ? [...controls, 'sessions.list'] : ['sessions.list']);
    assert.equal(next.wireMessages.some(m => m.kind === 'bytes'), false);
    for (const { id } of next.requests) await next.send({ type: 'response', id, result: {} });
    assert.equal(await barrier, 'answered');
    assert.deepEqual(await Promise.all(pending), controls.map(() => resumed ? 'answered' : 'host_restarted'));
  }
});

test('connection actions behind an upload are cancelled when moving and refused during the move', async t => {
  const welcome = Promise.withResolvers();
  const f = await fixture(t, round => round === 1 ? { features: ['bytes'] } : welcome.promise);
  const blocked = Promise.withResolvers();
  t.after(blocked.resolve);
  f.rounds[0].onMessage = msg => msg.kind === 'bytes' ? blocked.promise : undefined;
  const upload = f.link.send(attachment(500), Uint8Array.of(1)).catch(error => error.message);
  await until(() => f.rounds[0].wireMessages.some(m => m.kind === 'bytes'));
  const queued = sendActions(f.link, 1);
  const from = f.link.connection;
  const target = f.link.makeConnection();
  await target.prepare(f.host, f.key, from.routes(f.host, false));
  const moving = f.link.move(from, target, false);
  await until(() => f.rounds[1]?.hello);
  await checkActions(queued, 'offline');
  await checkActions(sendActions(f.link, 101), 'offline');
  welcome.resolve({ features: ['bytes'], resumed: { request: 0 } });
  assert.equal(await moving, true);
  blocked.resolve();
  const barrier = f.link.send(JSON.stringify({ type: 'request', id: 501, method: 'sessions.list' }));
  await until(() => f.rounds[1].requests.some(r => r.method === 'sessions.list'));
  assert.equal(f.rounds[0].requests.length, 0);
  assert.deepEqual(f.rounds[1].requests.map(r => r.method), ['attachments.add', 'sessions.list']);
  for (const { id } of f.rounds[1].requests) await f.rounds[1].send({ type: 'response', id, result: {} });
  await barrier;
  assert.equal(await upload, undefined);
});

test('a failed move refuses only the SSH import still queued behind an attachment', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  const peer = f.rounds[0];
  const blocked = Promise.withResolvers();
  t.after(blocked.resolve);
  peer.onMessage = msg => msg.kind === 'bytes' ? blocked.promise : undefined;
  const upload = f.link.send(attachment(500), Uint8Array.of(1)).catch(error => error.message);
  await until(() => peer.wireMessages.some(m => m.kind === 'bytes'));
  const submit = id => f.link.send(JSON.stringify({ type: 'request', id, method: 'sshVault.importServers',
    params: { candidates: [{ alias: 'web' }] } })).catch(error => error.message);
  const queued = submit(41);
  const target = f.link.makeConnection();
  target.connectPrepared = async () => { throw new Error('Failed to switch paths'); };
  assert.equal(await f.link.move(f.link.connection, target, false), false);
  blocked.resolve();
  const sent = submit(42);
  await until(() => peer.requests.length === 2);
  assert.deepEqual(peer.requests.map(r => r.method), ['attachments.add', 'sshVault.importServers']);
  peer.drop();
  assert.equal(await sent, 'Request cancelled');
  assert.equal(await queued, 'offline');
  await upload;
});

test('closing a link cancels connection actions even without a drop callback', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  const sent = sendActions(f.link, 1);
  await until(() => f.rounds[0].requests.length === connectionActions.length);
  f.link.close();
  await checkActions(sent, 'Request cancelled');
});

test('resuming never replays SSH imports or saves even when the host reports them unread', async t => {
  const f = await fixture(t, round => round > 1 ? { resumed: { request: 0 } } : {});
  const writes = ['sshVault.importServers', 'sshVault.upsertServer', 'sshVault.upsertCredential'].map((method, i) =>
    f.link.send(JSON.stringify({ type: 'request', id: 39 + i, method,
      params: i === 0 ? { candidates: [{ alias: 'web' }] } : { input: {} } })).catch(error => error));
  const read = f.link.send(JSON.stringify({ type: 'request', id: 42, method: 'sshVault.get', params: null }));
  await until(() => f.rounds[0].requests.length === 4);
  f.rounds[0].drop();
  await until(() => f.rounds[1]?.requests.some(r => r.method === 'sshVault.get'));
  const requests = f.rounds[1].requests;
  await f.rounds[1].send({ type: 'response', id: requests.at(-1).id, result: { servers: [] } });
  await read;
  assert.deepEqual(requests.map(r => r.method), ['sshVault.get']);
  for (const write of writes) {
    const error = await write;
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Request cancelled');
  }
});

test('fresh host session rejects uncertain sent writes instead of replaying them', async t => {
  const f = await fixture(t);
  const pending = f.link.send(JSON.stringify({ type: 'request', id: 7, method: 'sessions.prompt', params: {} }));
  const failed = assert.rejects(pending, /host_restarted/);
  await until(() => f.rounds[0].requests.length === 1);
  f.rounds[0].drop();
  await failed;
  await until(() => f.connections.length === 2);
  assert.equal(f.rounds[1].requests.length, 0);
  const next = f.link.send(JSON.stringify({ type: 'request', id: 8, method: 'sessions.list', params: {} }));
  await until(() => f.rounds[1].requests.length === 1);
  assert.equal(f.rounds[1].requests[0].id, 1);
  await f.rounds[1].send({ type: 'response', id: 1, result: [] });
  await next;
});

test('background pace and network probes are control messages outside receive acknowledgement counts', async t => {
  const f = await fixture(t);
  f.link.setForeground(false);
  await until(() => f.rounds[0].messages.some(message => message.type === 'pace' && message.ms === 1000));
  f.link.setForeground(true);
  await until(() => f.rounds[0].messages.some(message => message.type === 'pace' && message.ms === 0));
  f.link.networkChanged(false);
  await until(() => f.rounds[0].messages.some(message => message.type === 'ping'));
  await f.rounds[0].send({ type: 'ping' });
  await until(() => f.rounds[0].messages.some(message => message.type === 'pong'));
  assert.deepEqual(f.received, []);
  assert.equal(f.rounds[0].messages.some(message => message.type === 'ack'), false);
});

test('reconnect reads the current account and sign-out omits a stale account', async t => {
  let account = 'account-one';
  const f = await fixture(t, () => ({}), { account: 'stale', getAccount: () => account });
  assert.equal(f.rounds[0].hello.account, 'account-one');
  account = 'account-two';
  f.rounds[0].drop();
  await until(() => f.connections.length === 2);
  assert.equal(f.rounds[1].hello.account, 'account-two');
  account = undefined;
  f.rounds[1].drop();
  await until(() => f.connections.length === 3);
  assert.equal(f.rounds[2].hello.account, undefined);
});

test('account changes disconnect another account host and reconnect when allowed', async t => {
  let account = 'account-one';
  const f = await fixture(t, () => ({ account: 'account-one' }), { getAccount: () => account });
  account = 'account-two';
  f.link.accountChanged();
  assert.equal(f.rounds[0].closed, true);
  assert.equal(f.link.signal, 'unreachable');
  f.link.networkChanged(false);
  await delay(10);
  assert.equal(f.rounds.length, 1);
  account = undefined;
  f.link.accountChanged();
  await until(() => f.connections.length === 2);
  assert.equal(f.rounds[1].hello.account, undefined);
});

test('a host that refused an account wakes when the account changes', async t => {
  let account = 'account-one';
  const f = await fixture(t, () => ({}), { getAccount: () => account });
  await f.rounds[0].send({ type: 'closing', reason: 'other_account' });
  await until(() => f.link.signal === 'unreachable');
  f.link.networkChanged(false);
  await delay(10);
  assert.equal(f.rounds.length, 1);
  account = 'account-two';
  f.link.accountChanged();
  await until(() => f.connections.length === 2);
  assert.equal(f.rounds[1].hello.account, 'account-two');
});

test('network recovery cancels the old dial and resets backoff', async t => {
  const f = await fixture(t);
  let resolveOld;
  let oldClosed = false;
  const dial = f.dialer.dialDirect;
  f.dialer.dialDirect = () => new Promise(resolve => { resolveOld = resolve; });
  f.rounds[0].drop();
  await until(() => resolveOld !== undefined);
  f.link.failures = 5;
  f.dialer.dialDirect = dial;
  f.link.networkChanged(false);
  resolveOld({ close() { oldClosed = true; } });
  await until(() => f.connections.length === 2 && oldClosed);
  assert.equal(f.link.failures, 0);
});

for (const reason of ['stopping', 'unavailable', undefined]) {
  test(`board distinguishes a welcomed host closing (${reason ?? 'transport drop'}) during the next dial`, async t => {
    const f = await fixture(t);
    const { store } = openApp();
    const host = { ...f.host, id: 'h1' };
    store.connections.set(host.id, f.link);
    store.syncSelection = () => {};
    f.link.callbacks.onState = (signal, cause) => store.showHost(host, signal, cause);
    f.link.callbacks.onRoundMissed = () => store.boardRoundMissed(host.id);
    let rejectDial;
    f.dialer.dialDirect = () => new Promise((_, reject) => { rejectDial = reject; });
    if (reason) await f.rounds[0].send({ type: 'closing', reason });
    else f.rounds[0].drop();
    await until(() => rejectDial !== undefined);
    const status = () => store.boardWork('h1/p').status;
    assert.equal(f.link.signal, 'reconnecting');
    assert.equal(status(), reason ? 'lost' : 'connecting');
    store.hostUpdateTrackersByHost.h1 = { status: { phase: 'restarting' } };
    assert.equal(status(), 'connecting');
    delete store.hostUpdateTrackersByHost.h1;
    rejectDial(new Error('No route'));
    await until(() => f.link.failures > 0);
    assert.equal(status(), 'lost');
    const before = rejectDial;
    await until(() => rejectDial !== before);
    assert.equal(status(), 'lost');
  });
}

test('the next try is told while the signal still says how the last one ended', async t => {
  const f = await fixture(t);
  let missed = 0;
  f.link.callbacks.onRoundMissed = () => { missed++; };
  const dial = f.dialer.dialDirect;
  f.dialer.dialDirect = async () => { throw new Error('No route'); };
  f.rounds[0].drop();
  await until(() => f.link.signal === 'reconnecting');
  f.link.retry();
  await until(() => f.link.signal === 'unreachable');
  assert.ok(missed > 0);
  assert.ok(f.link.timeToDial > 0 && f.link.timeToDial <= 1000, `tries again in ${f.link.timeToDial} ms`);

  f.link.setForeground(false);
  assert.equal(f.link.timeToDial, null);
  f.dialer.dialDirect = dial;
  f.link.setForeground(true);
  assert.deepEqual([f.link.signal, f.link.timeToDial], ['unreachable', 0]);
  await until(() => f.connections.length === 2);
  assert.equal(f.link.signal, 'connected');
});

test('closing rejects pending requests and closes the transport', async t => {
  const f = await fixture(t);
  const pending = f.link.send(JSON.stringify({ type: 'request', id: 9, method: 'sessions.queue', params: {} }));
  const failed = assert.rejects(pending, /host_restarted|offline/);
  await until(() => f.rounds[0].requests.length === 1);
  f.link.close();
  await failed;
  assert.equal(f.rounds[0].closed, true);
  await assert.rejects(f.link.send(JSON.stringify({ type: 'request', id: 10 })), /offline/);
});

test('oversized local messages fail once while the existing connection remains usable', async t => {
  const f = await fixture(t);
  const request = { type: 'request', id: 1, method: 'sessions.prompt', params: { text: 'x'.repeat(32 * 1024 * 1024) } };
  await assert.rejects(f.link.send(JSON.stringify(request)), /32 MiB/);
  assert.equal(f.connections.length, 1);
  assert.equal(f.rounds[0].closed, false);
  const next = f.link.send(JSON.stringify({ type: 'request', id: 2, method: 'sessions.list', params: {} }));
  await until(() => f.rounds[0].requests.length === 1);
  await f.rounds[0].send({ type: 'response', id: f.rounds[0].requests[0].id, result: [] });
  await next;
});

test('a resume started before expiry can finish after expiry without losing pending requests', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  let welcome;
  const heldWelcome = new Promise(resolve => { welcome = resolve; });
  const f = await fixture(t, round => round === 2 ? heldWelcome : {});
  const pending = f.link.send(JSON.stringify({ type: 'request', id: 1, method: 'sessions.prompt', params: {} }));
  let failure;
  pending.catch(error => { failure = error; });
  await until(() => f.rounds[0].requests.length === 1);
  f.link.setForeground(false);
  f.rounds[0].drop();
  await until(() => f.states.includes('reconnecting'));
  t.mock.timers.tick(299000);
  f.link.setForeground(true);
  await until(() => f.rounds[1]?.hello);
  t.mock.timers.tick(1000);
  await Promise.resolve();
  assert.equal(failure, undefined);
  welcome({ resumed: { request: 1 } });
  await until(() => f.connections.length === 2);
  await f.rounds[1].send({ type: 'response', id: 1, result: null });
  await pending;
  assert.equal(f.rounds[1].requests.length, 0);
});

test('a slow multi-frame event keeps the same connection alive while a request waits', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t);
  const round = f.rounds[0];
  const queued = [];
  const deliver = round.deliver;
  round.deliver = frame => queued.push(frame);
  const request = f.link.send(JSON.stringify({ type: 'request', id: 7, method: 'sessions.list' }));
  request.catch(() => {});
  await until(() => round.requests.length === 1);
  const event = { type: 'event', event: { type: 'session.summary', text: 'x'.repeat(190 * 1024) } };
  await round.send(event);
  assert.equal(queued.length, 3);
  // Runs the decoder's zero-delay yields without advancing the simulated network clock.
  const settled = predicate => until(() => {
    t.mock.timers.tick(0);
    return predicate();
  });

  // At 20 KiB/s a full frame takes 3.2s. The host's pongs queue behind the event.
  // The clock moves only after the connection has written its ping or read the frame, since it times
  // the next step from there.
  const connection = f.link.connection;
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(2000);
    await settled(() => round.closed || connection.isPingPending);
    assert.equal(round.closed, false);
    assert.equal(round.messages.filter(m => m.type === 'ping').length, i + 1);
    t.mock.timers.tick(1200);
    assert.equal(f.received.length, 0);
    deliver(queued.shift());
    await settled(() => connection.lastRead === Date.now());
  }
  await settled(() => f.received.length === 1);
  assert.deepEqual(f.received[0], event);
  round.deliver = deliver;
  for (const frame of queued) deliver(frame);
  await round.send({ type: 'response', id: round.requests[0].id, result: [] });
  await request;
  assert.equal(f.received[1].id, 7);
  assert.equal(f.rounds.length, 1);
  assert.equal(f.states.includes('reconnecting'), false);
});

test('a heartbeat queued behind an upload starts its timeout only after being written', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t);
  let release;
  f.rounds[0].blockWrites = new Promise(resolve => { release = resolve; });
  const pending = f.link.send(JSON.stringify({ type: 'request', id: 1, method: 'sessions.prompt', params: {} }));
  let failure;
  pending.catch(error => { failure = error; });
  t.mock.timers.tick(2000);
  t.mock.timers.tick(4000);
  assert.equal(f.link.signal, 'connected');
  assert.equal(failure, undefined);
  assert.equal(f.rounds[0].messages.some(message => message.type === 'ping'), false);
  release();
  await until(() => f.rounds[0].requests.length === 1);
  await f.rounds[0].send({ type: 'response', id: 1, result: null });
  await pending;
  assert.equal(f.rounds[0].closed, false);
});

test('late relay candidates receive a full connection window', async t => {
  const f = await fixture(t);
  f.link.close();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const urls = Array.from({ length: 8 }, (_, index) => `https://relay-${index}.yuyu-code-relay.anzhiyu.com`);
  const attempted = [];
  let connected = false;
  const link = new HostLink({
    async dialRelay(url) {
      attempted.push(url);
      return url === urls[5] ? f.dialer.dialDirect() : new Promise(() => {});
    },
  }, { appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' } }, {
    onState() {}, onReceive() {}, onConnected() { connected = true; },
  });
  t.after(() => link.close());
  link.start({ ...f.host, addresses: [], relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls } }, f.key);
  // The first five stay silent, so the sixth is tried only after the 10s that a single relay gets.
  for (let tried = 1; tried <= 5; tried++) {
    await until(() => attempted.length === tried);
    t.mock.timers.tick(2000);
  }
  await until(() => connected);
  assert.deepEqual(attempted, urls.slice(0, 6));
  assert.equal(link.signal, 'connected');
});

function attachment(id, source = { name: 'image.png', mimeType: 'image/png', bytes: null }) {
  return JSON.stringify({ type: 'request', id, method: 'attachments.add', params: { sessionId: 'session', source } });
}

test('uploads use the welcome bytes feature and leave the hello download features unchanged', async t => {
  for (const features of [undefined, [], 'bytes', ['bytes']]) {
    const f = await fixture(t, () => ({ features }));
    assert.equal(f.link.carriesBytes, Array.isArray(features) && features.includes('bytes'));
    assert.deepEqual(f.rounds[0].hello.features, [
      'image-refs',
      'tool-digests',
      'tool-output-append',
      'response-stream',
      'device-list-watch',
      'data-lane',
      'computer-live-v1',
    ]);
    if (!f.link.carriesBytes) {
      await assert.rejects(f.link.send(attachment(10), new Uint8Array(1)), /does not support byte uploads/);
      assert.equal(f.rounds[0].messages.some(message => message.type === 'stream.open'), false);
    }
    const pending = f.link.send(JSON.stringify({ type: 'request', id: 11, method: 'sessions.list' }));
    await until(() => f.rounds[0].requests.length === 1);
    await f.rounds[0].send({ type: 'response', id: f.rounds[0].requests[0].id, result: [] });
    await pending;
    assert.equal(f.received.at(-1).id, 11);
    f.link.close();
    assert.equal(f.link.carriesBytes, false);
  }
});

test('uploads snapshot bytes, use odd stream IDs and finish before their requests in send order', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  const bytes = Uint8Array.from({ length: MAX_CHANNEL_BYTES + 7 }, (_, index) => index % 251);
  const expected = bytes.slice();
  const first = f.link.send(attachment(40), bytes);
  bytes.fill(0);
  const empty = f.link.send(attachment(41), new Uint8Array());
  const ordinary = f.link.send(JSON.stringify({ type: 'request', id: 42, method: 'sessions.list' }));
  await until(() => f.rounds[0].requests.length === 3);
  const sent = f.rounds[0].wireMessages.filter(message => message.value?.type !== 'hello');
  assert.deepEqual(sent.map(message => message.kind === 'bytes' ? 'bytes' : message.value.type),
    ['stream.open', 'bytes', 'bytes', 'stream.end', 'request', 'stream.open', 'stream.end', 'request', 'request']);
  assert.deepEqual(sent[0].value, { type: 'stream.open', stream: 1, size: expected.length });
  assert.equal(sent[1].data.length, MAX_CHANNEL_BYTES);
  assert.equal(sent[2].data.length, 7);
  assert.deepEqual(Buffer.concat(sent.filter(message => message.kind === 'bytes').map(message => message.data)),
    Buffer.from(expected));
  assert.deepEqual(sent[3].value, { type: 'stream.end', stream: 1 });
  assert.deepEqual(sent[5].value, { type: 'stream.open', stream: 3, size: 0 });
  assert.deepEqual(f.rounds[0].requests.map(request => [request.id, request.params?.source?.bytes]),
    [[1, { $stream: 1 }], [2, { $stream: 3 }], [3, undefined]]);
  assert.equal(f.rounds[0].requests[0].params.source.name, 'image.png');
  for (const request of f.rounds[0].requests) await f.rounds[0].send({ type: 'response', id: request.id, result: {} });
  await Promise.all([first, empty, ordinary]);
  assert.deepEqual(f.received.map(message => message.id), [40, 41, 42]);
});

test('upload size and placeholder errors stay local and the 20 MiB boundary is accepted', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  await assert.rejects(f.link.send(attachment(1), new Uint8Array(MAX_UPLOAD_BYTES + 1)), /20 MiB/);
  for (const raw of [attachment(2, { bytes: 'base64' }), attachment(2, {}),
    JSON.stringify({ type: 'request', id: 2, method: 'sessions.prompt', params: { source: { bytes: null } } })]) {
    await assert.rejects(f.link.send(raw, new Uint8Array(1)), /attachments.add with source.bytes set to null/);
  }
  assert.equal(f.rounds[0].messages.some(message => message.type === 'stream.open'), false);
  const pending = f.link.send(attachment(3), new Uint8Array(MAX_UPLOAD_BYTES));
  await until(() => f.rounds[0].requests.length === 1);
  const chunks = f.rounds[0].wireMessages.filter(message => message.kind === 'bytes');
  assert.equal(chunks.reduce((size, chunk) => size + chunk.data.length, 0), MAX_UPLOAD_BYTES);
  assert.ok(chunks.every(chunk => chunk.data.length <= MAX_CHANNEL_BYTES));
  await f.rounds[0].send({ type: 'response', id: f.rounds[0].requests[0].id, result: {} });
  await pending;
  assert.equal(f.connections.length, 1);
});

test('host upload cancellation settles only that request and counts once in the resume cursor', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  f.rounds[0].onMessage = async message => {
    if (message.value?.type === 'stream.open') {
      await f.rounds[0].send({ type: 'stream.cancel', stream: message.value.stream,
        error: { code: 'busy', message: 'A device may have at most 8 uploads at once' } });
      await until(() => f.received.some(message => message.id === 30));
    }
  };
  const rejected = f.link.send(attachment(30), new Uint8Array(MAX_CHANNEL_BYTES + 1));
  const ordinary = f.link.send(JSON.stringify({ type: 'request', id: 31, method: 'sessions.list' }));
  await rejected;
  await until(() => f.rounds[0].requests.length === 1);
  assert.equal(f.rounds[0].requests[0].method, 'sessions.list');
  assert.equal(f.rounds[0].wireMessages.some(message => message.kind === 'bytes'), false);
  assert.deepEqual(f.received[0], { type: 'error', id: 30,
    error: { code: 'busy', message: 'A device may have at most 8 uploads at once' } });
  await f.rounds[0].send({ type: 'response', id: f.rounds[0].requests[0].id, result: [] });
  await ordinary;
  await until(() => f.rounds[0].messages.some(message => message.type === 'ack' && message.received === 2));
  assert.equal(f.connections.length, 1);
});

test('an upload can receive unrelated responses and events while its next write is blocked', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  const ordinary = f.link.send(JSON.stringify({ type: 'request', id: 10, method: 'sessions.list' }));
  await until(() => f.rounds[0].requests.length === 1);
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  t.after(release);
  f.rounds[0].onMessage = message => message.kind === 'bytes' ? blocked : undefined;
  const pending = f.link.send(attachment(11), new Uint8Array(MAX_CHANNEL_BYTES + 1));
  await until(() => f.rounds[0].wireMessages.some(message => message.kind === 'bytes'));
  await f.rounds[0].send({ type: 'response', id: 1, result: [] });
  await f.rounds[0].send({ type: 'event', event: { type: 'session.summary' } });
  await ordinary;
  await until(() => f.received.length === 2);
  assert.equal(f.received[0].id, 10);
  assert.equal(f.rounds[0].requests.length, 1);
  await f.rounds[0].send({ type: 'stream.cancel', stream: 1, error: { code: 'busy', message: 'Cancelled' } });
  await pending;
  release();
  const next = f.link.send(JSON.stringify({ type: 'request', id: 12, method: 'sessions.list' }));
  await until(() => f.rounds[0].requests.length === 2);
  assert.equal(f.rounds[0].wireMessages.filter(message => message.kind === 'bytes').length, 1);
  assert.equal(f.rounds[0].messages.some(message => message.type === 'stream.end'), false);
  await f.rounds[0].send({ type: 'response', id: f.rounds[0].requests[1].id, result: [] });
  await next;
});

test('failed request encoding cancels its finished upload and releases the connection for later calls', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  // The oversized local message test exercises the real limit. Fail only the first upload's
  // final request here, without encoding a second 32 MiB string on the test thread.
  const channel = f.link.connection.channel;
  const encode = channel.encodeMessage.bind(channel);
  t.mock.method(channel, 'encodeMessage', message => {
    const request = message.value;
    if (request?.method === 'attachments.add' && request.params.source.bytes.$stream === 1) {
      throw new ChannelMessageTooLarge();
    }
    return encode(message);
  });
  await assert.rejects(f.link.send(attachment(20), new Uint8Array(1)), /32 MiB/);
  assert.deepEqual(f.rounds[0].messages.filter(message => message.type.startsWith('stream.')).map(message => message.type),
    ['stream.open', 'stream.end', 'stream.cancel']);
  assert.equal(f.rounds[0].requests.length, 0);
  const next = f.link.send(attachment(21), new Uint8Array(1));
  await until(() => f.rounds[0].requests.length === 1);
  assert.deepEqual(f.rounds[0].requests[0].params.source.bytes, { $stream: 3 });
  await f.rounds[0].send({ type: 'response', id: f.rounds[0].requests[0].id, result: {} });
  await next;
  assert.equal(f.connections.length, 1);
});

test('share writes do not replay while ordinary uploads and creates still resume', async t => {
  const f = await fixture(t, n => ({ features: ['bytes'], ...(n > 1 ? { resumed: { request: 0 } } : {}) }));
  const client = new HostSessions('mac', 'Mac', (...args) => f.link.send(...args), () => {});
  t.after(() => client.close());
  const bytes = Uint8Array.of(10, 20, 30);
  const shared = [
    client.call(client.wire.addAttachment('shared.png', 'image/png', null), bytes, () => true, 'noReplay'),
    client.call(client.wire.createSession('pi', '/shared'), undefined, () => true, 'noReplay'),
  ].map(p => p.catch(error => error.message));
  const upload = f.link.send(attachment(100), bytes);
  const create = f.link.send(JSON.stringify({ type: 'request', method: 'sessions.create', id: 101,
    params: { agentId: 'pi', projectPath: '/other' } }));
  await until(() => f.rounds[0].requests.length === 4);
  f.rounds[0].drop();
  await until(() => f.rounds[1]?.requests.some(r => r.params.projectPath === '/other'));
  const resumed = f.rounds[1].requests;
  for (const r of resumed) await f.rounds[1].send({ type: 'response', id: r.id, result: {} });
  await Promise.all([upload, create]);
  assert.deepEqual(resumed.map(r => r.params.source?.name ?? r.params.projectPath), ['image.png', '/other']);
  assert.deepEqual(await Promise.all(shared), ['Request cancelled', 'Request cancelled']);
  await assert.rejects(client.call(client.wire.createSession('pi', '/shared'), undefined, () => false, 'noReplay'),
    /offline/);
});

test('resumed uploads resend unread bytes with increasing stream IDs and preserve read requests', async t => {
  const f = await fixture(t, round => ({ features: ['bytes'], ...(round > 1 ? { resumed: { request: 1 } } : {}) }));
  const bytes = Uint8Array.of(10, 20, 30);
  const read = f.link.send(attachment(50), bytes);
  const unread = f.link.send(attachment(51), bytes);
  await until(() => f.rounds[0].requests.length === 2);
  f.rounds[0].drop();
  await until(() => f.connections.length === 2 && f.rounds[1].requests.length === 1);
  assert.deepEqual(f.rounds[1].requests.map(request => [request.id, request.params.source.bytes]), [[3, { $stream: 5 }]]);
  assert.deepEqual(f.rounds[1].wireMessages.find(message => message.kind === 'bytes').data, bytes);
  await f.rounds[1].send({ type: 'response', id: 1, result: {} });
  await f.rounds[1].send({ type: 'response', id: 3, result: {} });
  await Promise.all([read, unread]);
  assert.deepEqual(f.received.map(message => message.id), [50, 51]);
});

test('disconnecting mid-upload stops the old sender and resumes the full upload on a new stream', async t => {
  const f = await fixture(t, round => ({ features: ['bytes'], ...(round > 1 ? { resumed: { request: 0 } } : {}) }));
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  t.after(release);
  f.rounds[0].onMessage = message => message.kind === 'bytes' ? blocked : undefined;
  const bytes = new Uint8Array(MAX_CHANNEL_BYTES + 8).fill(17);
  const pending = f.link.send(attachment(60), bytes);
  await until(() => f.rounds[0].wireMessages.some(message => message.kind === 'bytes'));
  f.rounds[0].drop();
  await until(() => f.rounds[1]?.requests.length === 1);
  release();
  await f.rounds[1].send({ type: 'response', id: f.rounds[1].requests[0].id, result: {} });
  await pending;
  assert.deepEqual(f.rounds[1].requests[0].params.source.bytes, { $stream: 3 });
  assert.equal(f.rounds[0].wireMessages.filter(message => message.kind === 'bytes').length, 1);
  assert.equal(f.rounds[0].requests.length, 0);
  assert.equal(f.rounds[0].messages.some(message => message.type === 'stream.end'), false);
  assert.deepEqual(Buffer.concat(f.rounds[1].wireMessages.filter(message => message.kind === 'bytes').map(message => message.data)),
    Buffer.from(bytes));
});

test('a fresh session fails uncertain uploads and resets stream IDs for new calls', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  const pending = f.link.send(attachment(70), Uint8Array.of(1));
  const failed = assert.rejects(pending, /host_restarted/);
  await until(() => f.rounds[0].requests.length === 1);
  f.rounds[0].drop();
  await failed;
  await until(() => f.connections.length === 2);
  assert.equal(f.rounds[1].requests.length, 0);
  const next = f.link.send(attachment(71), Uint8Array.of(2));
  await until(() => f.rounds[1].requests.length === 1);
  assert.deepEqual(f.rounds[1].requests[0].params.source.bytes, { $stream: 1 });
  await f.rounds[1].send({ type: 'response', id: 1, result: {} });
  await next;
});

test('resuming against a host without bytes fails only unread uploads', async t => {
  const f = await fixture(t, round => round === 1 ? { features: ['bytes'] } : { resumed: { request: 0 }, features: [] });
  const upload = f.link.send(attachment(80), Uint8Array.of(1));
  const failed = assert.rejects(upload, /does not support byte uploads/);
  const ordinary = f.link.send(JSON.stringify({ type: 'request', id: 81, method: 'sessions.list' }));
  await until(() => f.rounds[0].requests.length === 2);
  f.link.setForeground(false);
  f.rounds[0].drop();
  await until(() => f.states.includes('reconnecting'));
  assert.equal(f.link.carriesBytes, false);
  f.link.setForeground(true);
  await failed;
  await until(() => f.rounds[1].requests.length === 1);
  assert.equal(f.link.carriesBytes, false);
  assert.equal(f.rounds[1].requests[0].method, 'sessions.list');
  await f.rounds[1].send({ type: 'response', id: f.rounds[1].requests[0].id, result: [] });
  await ordinary;
});

test('completed uploads release their cancellation mapping before a request ID is reused', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  const first = f.link.send(attachment(90), Uint8Array.of(1));
  await until(() => f.rounds[0].requests.length === 1);
  await f.rounds[0].send({ type: 'response', id: 1, result: { id: 'attachment' } });
  await first;
  const next = f.link.send(attachment(90), Uint8Array.of(2));
  await until(() => f.rounds[0].requests.length === 2);
  await f.rounds[0].send({ type: 'stream.cancel', stream: 1, error: { code: 'busy', message: 'Late cancellation' } });
  await f.rounds[0].send({ type: 'stream.cancel', stream: 3, error: { code: 'invalid_params', message: 'Upload expired' } });
  await next;
  assert.deepEqual(f.received, [
    { type: 'response', id: 90, result: { id: 'attachment' } },
    { type: 'error', id: 90, error: { code: 'invalid_params', message: 'Upload expired' } },
  ]);
  assert.equal(f.rounds[0].closed, false);
});

test('closing mid-upload rejects the call and prevents the remaining stream frames', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  t.after(release);
  f.rounds[0].onMessage = message => message.kind === 'bytes' ? blocked : undefined;
  const pending = f.link.send(attachment(100), new Uint8Array(MAX_CHANNEL_BYTES + 1));
  const failed = assert.rejects(pending, /host_restarted|offline/);
  await until(() => f.rounds[0].wireMessages.some(message => message.kind === 'bytes'));
  f.link.close();
  await failed;
  release();
  await delay(10);
  assert.equal(f.link.carriesBytes, false);
  assert.equal(f.rounds[0].wireMessages.filter(message => message.kind === 'bytes').length, 1);
  assert.equal(f.rounds[0].messages.some(message => message.type === 'stream.end'), false);
  assert.equal(f.rounds[0].requests.length, 0);
});

test('a byte upload uses the idle heartbeat interval while its transport is busy', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  t.after(release);
  f.rounds[0].onMessage = message => message.kind === 'bytes' ? blocked : undefined;
  const pending = f.link.send(attachment(110), Uint8Array.of(1));
  await until(() => f.rounds[0].wireMessages.some(message => message.kind === 'bytes'));
  t.mock.timers.tick(2000);
  release();
  await until(() => f.rounds[0].requests.length === 1);
  assert.equal(f.rounds[0].messages.some(message => message.type === 'ping'), false);
  await f.rounds[0].send({ type: 'response', id: 1, result: {} });
  await pending;
});

test('RD node negotiation belongs to one paired control path and never carries credentials', async t => {
  const id = 'a'.repeat(26);
  const relay = { id, urls: ['https://owner.invalid'] };
  const account = 'signed-in';
  const rdAccess = {
    rdAccountCurrent: value => value === account,
    allowsRdRelay: () => true,
    isSponsorOrigin: () => false,
  };
  const f = await fixture(t, () => ({ role: 'owner', features: ['rd-relay-v1', 'data-lane'], relay, account }),
    { account, rdAccess });
  const round = f.rounds[0];
  assert.ok(round.hello.features.includes('rd-relay-v1'));
  assert.ok(round.hello.features.includes('relay-sponsors'));
  const binding = f.link.desktopConnection(f.host.id, () => {}, () => {});
  const control = binding.options.rd;
  const info = { regionId: 's-test', generation: 7, viewerId: 'rd_one' };
  assert.equal(control.check(), undefined);
  await assert.rejects(f.link.sendControl(JSON.stringify({ type: 'rd.prepare', ...info })));
  const reply = control.prepare({ ...info, url: 'https://example.invalid', token: 'not-a-credential' });
  await until(() => round.messages.some(m => m.type === 'rd.prepare'));
  assert.deepEqual(round.messages.filter(m => m.type === 'rd.prepare'), [{ type: 'rd.prepare', ...info }]);
  for (const patch of [{ purpose: 'computer-live-v1' }, { reason: null }, { reason: 'unknown' },
    { generation: 6 }, { viewerId: 'other' }, { regionId: 's-other' }]) {
    await round.send({ type: 'rd.prepared', ...info, ...patch });
  }
  await round.send({ type: 'rd.prepared', ...info, reason: 'busy' });
  assert.equal(await reply, 'busy');
  control.cancel(info);
  assert.equal(f.received.some(m => m.type === 'rd.prepared'), false);
  await until(() => round.messages.some(m => m.type === 'rd.cancel'));
  binding.dispose();
  assert.ok(control.check());
});

test('RD node availability tracks both welcome accounts, relay policy and foreground lock', async t => {
  const account = 'signed-in';
  const relay = { id: 'a'.repeat(26), urls: ['https://owner.invalid'] };
  let active = account;
  let allowed = true;
  const rdAccess = { rdAccountCurrent: v => v === active, allowsRdRelay: () => allowed, isSponsorOrigin: () => false };
  const f = await fixture(t, () => ({ role: 'owner', features: ['data-lane', 'rd-relay-v1'], account, relay }),
    { getAccount: () => active, rdAccess });
  const binding = f.link.desktopConnection(f.host.id, () => {}, () => {});
  const rd = binding.options.rd;
  assert.equal(rd.check(), undefined);
  allowed = false;
  assert.equal(rd.check(), 'policy');
  allowed = true;
  active = undefined;
  assert.equal(rd.check(), 'signed-out');
  active = 'other';
  assert.equal(rd.check(), 'forbidden');
  active = account;
  const pending = rd.prepare({ viewerId: 'rd_one', regionId: 's-test', generation: 2 });
  await until(() => f.rounds[0].messages.some(m => m.type === 'rd.prepare'));
  f.link.setDesktopLocked(true);
  assert.equal(await pending, 'failed');
  assert.ok(rd.check());
  assert.ok(binding.options.signal.aborted);
});

test('RD node excludes listed sponsor origins even when a peer advertises them as owner relays', async t => {
  const origin = 'https://192.0.2.10:35443';
  const relay = { id: 'a'.repeat(26), urls: [origin], own: { url: origin } };
  const f = await fixture(t, () => ({ role: 'owner', features: ['data-lane', 'rd-relay-v1'], relay }),
    { rdAccess: { isSponsorOrigin: value => value === origin } });
  const binding = f.link.desktopConnection(f.host.id, () => {}, () => {});
  assert.deepEqual(binding.options.relayTargets, []);
});


test('resumed connection re-registers expectRawResponse and clears stale raw handlers on failed move reclaim', async t => {
  // 1. Reconnect with resumed request: wire <= read must re-register expectRawResponse on the new connection.
  {
    const f = await fixture(t, round => round > 1 ? { resumed: { request: 1 } } : {});
    const rawGot = [];
    const req = f.link.send(
      JSON.stringify({ type: 'request', id: 77, method: 'sessions.snapshot', params: { sessionId: 's1' } }),
      undefined,
      bytes => rawGot.push(Buffer.from(bytes).toString('utf8')),
    );
    await until(() => f.rounds[0].requests.length === 1);
    assert.equal(f.rounds[0].requests[0].id, 1);

    f.rounds[0].drop();
    await until(() => f.connections.length === 2);

    const payload = new Uint8Array(Buffer.from(JSON.stringify({ ok: 'resumed-raw' }), 'utf8'));
    await f.rounds[1].send({ type: 'response.stream', id: 1, stream: 2, size: payload.length });
    await f.rounds[1].sendBytes(2, payload);
    await f.rounds[1].send({ type: 'stream.end', stream: 2 });
    await req;

    assert.deepEqual(rawGot, [JSON.stringify({ ok: 'resumed-raw' })]);
    assert.deepEqual(f.received, []);
  }

  // 2. Failed move reclaiming original standby-capable connection: wire > read clears stale raw handler before resending.
  {
    const crypto = currentCryptoPrimitives();
    const hostKey = await crypto.generateX25519KeyPair();
    const key = await crypto.generateX25519KeyPair();
    const id = encodeBase64Url(hostKey.publicKey);
    const originA = 'https://a.example.test';
    const originB = 'https://b.example.test';
    const relay = { id: 'a'.repeat(26), urls: [originA, originB] };
    const received = [];
    const connections = [];
    let allowDirect = false;
    const dialedRounds = [];

    const makeTransport = async (kind, shouldFailPromote) => {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      const round = { kind, requests: [], closed: false };
      dialedRounds.push(round);
      let frameHandler;
      let closeHandler;
      let channel;
      round.send = value => channel.send({ kind: 'json', value });
      round.sendBytes = (stream, data) => channel.send({ kind: 'bytes', stream, data });
      round.drop = () => { round.closed = true; closeHandler?.(1006); };
      return {
        onFrame(h) { frameHandler = h; },
        onClose(h) { closeHandler = h; },
        close() { round.closed = true; },
        async send(frame) {
          if (round.closed) throw new Error('Transport closed');
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const response = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler?.(bytes); },
              message(msg) {
                if (msg.kind !== 'json') return;
                const value = msg.value;
                if (value.type === 'hello' || value.type === 'standby.promote') {
                  if (shouldFailPromote && (value.resume !== undefined || value.type === 'standby.promote')) {
                    round.drop();
                    return;
                  }
                  const resumed = (value.resume !== undefined || value.type === 'standby.promote') ? { request: 1 } : undefined;
                  void round.send({
                    type: 'welcome',
                    protocol: 4,
                    features: ['bytes', 'standby'],
                    resume: 'tok',
                    host: { name: 'Desktop', platform: 'linux', version: '1' },
                    device: { id: 'phone' },
                    addresses: [{ host: '127.0.0.1', port: 1234 }],
                    relay,
                    ...(resumed ? { resumed } : {}),
                  });
                  return;
                }
                if (value.type === 'ping') {
                  void round.send({ type: 'pong' });
                  return;
                }
                if (value.type === 'request') {
                  round.requests.push(value);
                }
              },
              end() {},
            });
            frameHandler?.(response);
            return;
          }
          await channel.receive(frame);
        },
      };
    };

    const link = new HostLink(
      {
        dialDirect: () => allowDirect ? makeTransport('direct', true) : Promise.reject(new Error('No direct')),
        dialRelay: () => makeTransport('relay', false),
      },
      {
        appVersion: '1',
        osVersion: 'HarmonyOS',
        device: { name: 'Phone', model: 'Test' },
        resolveRelayEndpoints: () => [originA],
      },
      {
        onState() {},
        onConnected(host, resumed, deviceId) { connections.push({ host, resumed, deviceId }); },
        onReceive(raw) { received.push(JSON.parse(raw)); },
      },
    );
    t.after(() => link.close());

    link.start({
      id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'relay',
      addresses: [{ host: '127.0.0.1', port: 1234 }], relay,
    }, key);
    await until(() => connections.length === 1);
    const fromRound = dialedRounds.find(r => r.kind === 'relay' && !r.closed);
    assert.ok(fromRound);

    const raw1 = [];
    const raw2 = [];
    const p1 = link.send(
      JSON.stringify({ type: 'request', id: 81, method: 'sessions.snapshot', params: { sessionId: 's1' } }),
      undefined,
      b => raw1.push(Buffer.from(b).toString('utf8')),
    );
    const p2 = link.send(
      JSON.stringify({ type: 'request', id: 82, method: 'sessions.snapshot', params: { sessionId: 's2' } }),
      undefined,
      b => raw2.push(Buffer.from(b).toString('utf8')),
    );
    await until(() => fromRound.requests.length === 2);
    assert.deepEqual(fromRound.requests.map(r => r.id), [1, 2]);

    // Trigger a move to direct whose promote fails, forcing from.promote() reclaim with resumed.request = 1.
    allowDirect = true;
    const fromConn = link.connection;
    const directRoutes = fromConn.routes(link.host, false).filter(r => r.kind === 'direct');
    const directCandidate = link.makeConnection();
    await directCandidate.prepare(link.host, key, directRoutes);
    const moved = await link.move(fromConn, directCandidate, false);
    assert.equal(moved, false);
    await until(() => fromRound.requests.length === 3);

    // Wire 2 (> read = 1) must have had its stale raw handler cleared on fromConn and resent as wire 3.
    assert.equal(fromRound.requests[2].id, 3);
    assert.equal(fromConn.downloads.hasRawResponse(2), false, 'stale wire 2 raw handler must be cleared on reclaim');
    assert.equal(fromConn.downloads.hasRawResponse(1), true);
    assert.equal(fromConn.downloads.hasRawResponse(3), true);

    const b1 = new Uint8Array(Buffer.from(JSON.stringify({ s: 1 }), 'utf8'));
    const b2 = new Uint8Array(Buffer.from(JSON.stringify({ s: 2 }), 'utf8'));
    await fromRound.send({ type: 'response.stream', id: 1, stream: 2, size: b1.length });
    await fromRound.sendBytes(2, b1);
    await fromRound.send({ type: 'stream.end', stream: 2 });
    await fromRound.send({ type: 'response.stream', id: 3, stream: 4, size: b2.length });
    await fromRound.sendBytes(4, b2);
    await fromRound.send({ type: 'stream.end', stream: 4 });
    await Promise.all([p1, p2]);

    assert.deepEqual(raw1, [JSON.stringify({ s: 1 })]);
    assert.deepEqual(raw2, [JSON.stringify({ s: 2 })]);
    assert.deepEqual(received, []);
  }
});

test('host files stream project uploads in source.bytes', async t => {
  const f = await fixture(t, () => ({ features: ['bytes'] }));
  const first = f.rounds[0];
  const params = { projectPath: '/p', path: 'notes', source: { bytes: null } };
  const send = f.link.send(JSON.stringify({ type: 'request', id: 1, method: 'files.upload', params }), Uint8Array.of(7));
  await Promise.race([send, until(() => first.requests.length === 1)]);
  assert.deepEqual(first.requests[0].params.source.bytes, { $stream: 1 });
  assert.deepEqual([...first.wireMessages.find(m => m.kind === 'bytes').data], [7]);
  await first.send({ type: 'response', id: first.requests[0].id, result: null });
  await send;
});

test('host file actions never move to a resumed connection or wait for one', async t => {
  const welcome = Promise.withResolvers();
  const f = await fixture(t, n => n === 1 ? { features: ['bytes'] } : welcome.promise);
  const actions = [
    ['fs.delete', { paths: ['/a'], permanently: true }],
    ['fs.write', { path: '/a', text: 'changed', version: null }],
    ['files.upload', { projectPath: '/', path: 'a', source: { bytes: null }, replace: true }],
    ['fs.mkdir', { path: '/b' }], ['fs.rename', { from: '/b', to: '/c' }],
  ];
  function send(id, method, params) {
    return f.link.send(JSON.stringify({ type: 'request', id, method, params }),
      method === 'files.upload' ? Uint8Array.of(7) : undefined).then(() => 'ok', e => e.message);
  }
  const pending = actions.map(([method, params], i) => send(i + 1, method, params));
  await until(() => f.rounds[0].requests.length === actions.length);
  f.rounds[0].drop();
  await until(() => f.rounds.length === 2);
  const offline = send(21, ...actions[0]);
  const read = send(22, 'fs.roots', {});
  welcome.resolve({ resumed: { request: 0 }, features: ['bytes'] });
  await until(() => f.rounds[1]?.requests.some(r => r.method === 'fs.roots'));
  assert.deepEqual(f.rounds[1].requests.map(r => r.method), ['fs.roots']);
  assert.equal(f.rounds[1].wireMessages.some(m => m.kind === 'bytes'), false);
  await f.rounds[1].send({ type: 'response', id: f.rounds[1].requests[0].id, result: {} });
  assert.equal(await read, 'ok');
  assert.equal(await offline, 'offline');
  assert.deepEqual(await Promise.all(pending), actions.map(() => 'Request cancelled'));
});

test('project writes and deletes still resume when the host has not read them', async t => {
  const welcome = Promise.withResolvers();
  const f = await fixture(t, n => n === 1 ? {} : welcome.promise);
  const actions = [
    ['files.write', { projectPath: '/p', path: 'a', text: 'changed', version: 'v1' }],
    ['files.delete', { projectPath: '/p', paths: ['b'] }],
  ];
  const pending = actions.map(([method, params], i) =>
    f.link.send(JSON.stringify({ type: 'request', id: i + 1, method, params })).then(() => 'ok', e => e.message));
  await until(() => f.rounds[0].requests.length === actions.length);
  f.rounds[0].drop();
  await until(() => f.rounds.length === 2);
  const read = f.link.send(JSON.stringify({ type: 'request', id: 3, method: 'fs.roots', params: {} }));
  welcome.resolve({ resumed: { request: 0 } });
  await until(() => f.rounds[1].requests.some(r => r.method === 'fs.roots'));
  const received = f.rounds[1].requests;
  for (const request of received) await f.rounds[1].send({ type: 'response', id: request.id, result: {} });
  await read;
  assert.deepEqual(await Promise.all(pending), ['ok', 'ok']);
  assert.deepEqual(received.slice(0, 2).map(r => [r.method, r.params]), actions);
});

async function resumableDesktop(t, change = '', route = 'rdRelay') {
  const relay = { id: 'a'.repeat(26), urls: ['https://relay.invalid'], groups: ['community'] };
  let allowed = true, account = 'alice';
  const rdAccess = {
    rdAccountCurrent: id => id === account, allowsRdRelay: () => allowed, isSponsorOrigin: () => false,
  };
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  const f = await fixture(t, async round => {
    if (round > 1) await gate.promise;
    return { role: 'owner', features: round > 1 && change === 'unsupported' ? ['data-lane'] :
      ['data-lane', 'rd-relay-v1'], relay: round > 1 && change === 'no-relay' ? null :
        round > 1 && change === 'no-nodes' ? { ...relay, groups: [] } : relay, account,
      ...round > 1 && change !== 'forgotten' ? { resumed: { request: 0 } } : {} };
  }, { rdAccess, getAccount: () => account, isOfficialRelayAllowed: () => allowed });
  const ends = [];
  const binding = f.link.desktopConnection(f.host.id, () => {}, why => ends.push(why));
  const rd = binding.options.rd;
  const info = { regionId: 's-test', generation: 7, viewerId: 'rd_one' };
  if (route === 'rdRelay') {
    const pending = rd.prepare(info);
    await until(() => f.rounds[0].messages.some(m => m.type === 'rd.prepare'));
    await f.rounds[0].send({ type: 'rd.prepared', ...info });
    assert.equal(await pending, undefined);
  }
  binding.options.selected(route);
  f.rounds[0].drop();
  await until(() => f.rounds[1]?.hello);
  assert.equal(binding.options.signal.aborted, false, 'an open data lane survives a dropped session path');
  return { ...f, ends, binding, rd, info, resume: gate.resolve,
    withdraw: action => {
      if (action === 'relay-off') { allowed = false; f.link.relayChanged(); }
      else if (action === 'locked') f.link.setDesktopLocked(true);
      else if (action === 'removed') f.link.close();
      else { account = action === 'sign-out' ? undefined : 'bob'; f.link.accountChanged(); }
    } };
}

test('a viewer registration moves with a resumed session, including a cancel while offline', async t => {
  for (const away of [true, false]) {
    const f = await resumableDesktop(t);
    assert.equal(f.rd.check(), undefined);
    if (away) f.binding.dispose();
    f.resume();
    await until(() => f.connections.length === 2);
    if (!away) {
      assert.equal(f.rd.check(), undefined);
      assert.ok(!f.binding.options.signal.aborted);
      f.binding.dispose();
    }
    await until(() => f.rounds[1].messages.some(m => m.type === 'rd.cancel'));
    assert.deepEqual(f.rounds[1].messages.filter(m => m.type.startsWith('rd.')), [{ type: 'rd.cancel', ...f.info }]);
    assert.deepEqual(f.ends, []);
  }
});

test('a new session or a resumed computer that no longer permits a node ends its viewer', async t => {
  for (const change of ['forgotten', 'no-relay', 'no-nodes', 'unsupported']) {
    const f = await resumableDesktop(t, change);
    f.resume();
    await until(() => f.connections.length === 2);
    assert.ok(f.binding.options.signal.aborted, change);
    assert.equal(f.ends.length, 1);
    assert.deepEqual(f.ends, [change === 'forgotten' ? 'cut' : 'over'], change);
    if (change === 'forgotten') assert.ok(!f.rounds[1].messages.some(m => m.type === 'rd.cancel'));
    else await until(() => f.rounds[1].messages.some(m => m.type === 'rd.cancel'));
  }
});

test('account, policy, lock and unpairing end the picture even between session paths', async t => {
  for (const action of ['sign-out', 'switch', 'relay-off', 'locked', 'removed']) {
    const f = await resumableDesktop(t);
    f.withdraw(action);
    assert.ok(f.binding.options.signal.aborted, action);
    assert.deepEqual(f.ends, ['over']);
    f.resume();
  }
});

test('resume expiry ends even a direct picture while a new welcome is outstanding', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const f = await resumableDesktop(t, '', 'direct');
  t.mock.timers.tick(60000);
  assert.ok(f.binding.options.signal.aborted);
  assert.equal(f.ends.length, 1);
  assert.deepEqual(f.ends, ['cut']);
  f.resume();
});

function watchDesktop(t, f, selected = true) {
  const ends = [], welcomes = [];
  const binding = f.link.desktopConnection(f.host.id, () => {}, why => ends.push(why));
  if (selected) binding.options.selected('direct');
  t.after(binding.observe(network => { if (!network) welcomes.push(f.connections.length); }));
  return { binding, ends, welcomes };
}

for (const selected of [false, true]) {
  test('stopping cuts the desktop and starts a fresh control session during ' +
    (selected ? 'viewing' : 'setup'), async t => {
    const f = await fixture(t, peerWelcome);
    const { binding, ends, welcomes } = watchDesktop(t, f, selected);
    const pending = f.link.send(JSON.stringify({ type: 'request', id: 41, method: 'sessions.prompt', params: {} }));
    const failed = assert.rejects(pending, /host_restarted/);
    await until(() => f.rounds[0].requests.length === 1);
    await f.rounds[0].send({ type: 'closing', reason: 'stopping' });
    await until(() => f.connections.length === 2);
    await failed;
    assert.deepEqual(ends, ['cut']);
    assert.ok(binding.options.signal.aborted && binding.allowed());
    assert.equal(f.rounds[1].hello.resume, undefined);
    assert.equal(f.connections[1].resumed, false);
    assert.deepEqual(f.rounds[1].requests, []);
    assert.deepEqual(welcomes, [2]);
  });
}

for (const seconds of [59, 61, 120, 301]) {
  test('desktop recovery keeps the original control resume deadline when online after ' + seconds + ' s', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
    const f = await fixture(t, (_, hello) => hello.resume ?
      { ...peerWelcome(), resumed: { request: 1 } } : peerWelcome());
    const { binding, ends, welcomes } = watchDesktop(t, f);
    const failures = [];
    const pending = f.link.send(JSON.stringify({ type: 'request', id: 41, method: 'sessions.prompt', params: {} }))
      .catch(error => { failures.push(error.message); });
    await until(() => f.rounds[0].requests.length === 1);
    const dial = f.dialer.dialDirect;
    f.dialer.dialDirect = async () => { throw new Error('No route'); };
    f.rounds[0].drop();
    await until(() => f.link.timeToDial > 0);
    t.mock.timers.tick(59000);
    await until(() => f.link.timeToDial > 0);
    assert.deepEqual(ends, []);
    assert.deepEqual(failures, []);
    assert.equal(binding.options.signal.aborted, false);
    const expired = seconds > 60;
    if (expired) {
      // Expire between dials so no in-progress resume can keep a control request alive.
      t.mock.timers.tick(1000);
      await relayTurn();
      assert.deepEqual(failures, ['host_restarted']);
      assert.deepEqual(ends, ['cut']);
      assert.ok(binding.options.signal.aborted && binding.allowed());
      t.mock.timers.tick((seconds - 60) * 1000);
      await until(() => f.link.timeToDial > 0);
    }
    f.dialer.dialDirect = dial;
    f.link.networkChanged(false);
    await until(() => f.connections.length === 2);
    assert.deepEqual(welcomes, [2]);
    assert.equal(f.connections[1].resumed, !expired);
    assert.equal(f.rounds[1].hello.resume?.token, expired ? undefined : 'test-token');
    assert.deepEqual(f.rounds[1].requests, []);
    assert.deepEqual(ends, expired ? ['cut'] : []);
    assert.equal(binding.options.signal.aborted, expired);
    if (!expired) await f.rounds[1].send({ type: 'response', id: 1, result: null });
    await pending;
    assert.deepEqual(failures, expired ? ['host_restarted'] : []);
  });
}

test('a fresh welcome cuts a surviving direct picture exactly once and allows a new viewer', async t => {
  const f = await resumableDesktop(t, 'forgotten', 'direct');
  const notices = [];
  t.after(f.binding.observe(network => notices.push(network)));
  assert.equal(f.rounds[1].hello.resume.token, 'test-token');
  f.resume();
  await until(() => f.connections.length === 2);
  assert.equal(f.connections[1].resumed, false);
  assert.deepEqual(f.ends, ['cut']);
  assert.deepEqual(notices, [false]);
  assert.ok(f.binding.options.signal.aborted && f.binding.allowed());
  const next = f.link.desktopConnection(f.host.id, () => {}, () => {});
  f.binding.dispose();
  assert.equal(next.options.signal.aborted, false);
  next.dispose();
  assert.deepEqual(f.ends, ['cut']);
});

test('turning off remote access or expiring a pairing ends the desktop even if control reconnects', async t => {
  for (const reason of ['remote_off', 'expired']) {
    const f = await fixture(t, peerWelcome);
    const { ends, binding } = watchDesktop(t, f);
    await f.rounds[0].send({ type: 'closing', reason });
    await until(() => f.connections.length === 2);
    assert.deepEqual(ends, ['over'], reason);
    assert.ok(binding.options.signal.aborted);
    assert.equal(f.rounds[1].hello.resume, undefined);
  }
});

test('removing a device ends the desktop and prevents redial even after a network change', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const f = await fixture(t, peerWelcome);
  const { ends, binding, welcomes } = watchDesktop(t, f);
  await f.rounds[0].send({ type: 'closing', reason: 'removed' });
  await until(() => f.link.signal === 'unreachable');
  f.link.networkChanged(false);
  t.mock.timers.tick(301000);
  await relayTurn();
  assert.deepEqual(ends, ['over']);
  assert.ok(binding.options.signal.aborted && !binding.allowed());
  assert.deepEqual(welcomes, []);
  assert.equal(f.link.timeToDial, null);
  assert.equal(f.rounds.length, 1);
});

test('failed punches belong to one network and a late attempt cannot blame a new one', async t => {
  const f = await fixture(t, peerWelcome);
  const open = () => f.link.desktopConnection(f.host.id, () => {}, () => {});
  const first = open();
  first.options.notePunch(false);
  first.dispose();
  const second = open();
  assert.equal(second.options.punchFailed, true);
  f.link.networkChanged(true);
  second.options.notePunch(false);
  const third = open();
  assert.equal(third.options.punchFailed, false);
  third.options.notePunch(false);
  f.link.setForeground(false);
  f.link.setForeground(true);
  assert.equal(open().options.punchFailed, false);
});

test('a live data lane remains usable through a control reconnect, then ends on unpairing', async t => {
  const resumed = Promise.withResolvers();
  t.after(resumed.resolve);
  const f = await fixture(t, async (round, hello) => {
    if (hello.role !== 'data' && round > 1) await resumed.promise;
    return { ...peerWelcome(), ...(round > 2 ? { resumed: { request: 0 } } : {}) };
  });
  const binding = f.link.desktopConnection(f.host.id, () => {}, () => {});
  const lane = await ClientDataLane.dial(binding.options);
  const [control, picture] = f.rounds;
  control.drop();
  await until(() => f.rounds[2]?.hello);
  assert.equal(lane.closed, false, 'keep the independent picture');
  await picture.send({ type: 'ping' });
  await until(() => picture.messages.some(m => m.type === 'pong'));
  resumed.resolve();
  await until(() => f.connections.length === 2);
  assert.equal(lane.closed, false);
  f.link.close();
  assert.ok(lane.closed && picture.closed);
});

test('only the original control connection can answer for a closing viewer', async t => {
  const f = await fixture(t, (n) => ({ ...peerWelcome(), ...(n > 1 ? { resumed: { request: 0 } } : {}) }));
  const binding = f.link.desktopConnection(f.host.id, () => {}, () => {});
  binding.options.selected('p2p');
  assert.equal(await binding.link.hostAnswers(), true);
  const blocked = Promise.withResolvers();
  t.after(blocked.resolve);
  f.rounds[0].blockWrites = blocked.promise;
  const checking = binding.link.hostAnswers();
  f.rounds[0].drop();
  await until(() => f.connections.length === 2);
  assert.equal(await checking, false);
  assert.equal(await binding.link.hostAnswers(), false);
  binding.dispose();
  assert.ok(binding.allowed());
  f.link.accountChanged();
  assert.equal(binding.allowed(), false, 'a queued retry must not outlive a sign-in');
});

test('a forbidden desktop status reply survives the control adapter as a refusal', async t => {
  const f = await fixture(t, peerWelcome);
  const binding = f.link.desktopConnection(f.host.id, () => {}, () => {});
  const pending = binding.link.request('remoteDesktop.status', {});
  const rejected = assert.rejects(pending, error => error instanceof LaneRequestError && error.code === 'forbidden');
  await until(() => f.rounds[0].requests.length);
  await f.rounds[0].send({ type: 'error', id: f.rounds[0].requests[0].id,
    error: { code: 'forbidden', message: 'private host text' } });
  await rejected;
  binding.dispose();
});

test('changing an owner relay only retires a viewer whose winning way used it', async t => {
  for (const way of ['direct', 'p2p', 'ownRelay']) {
    const origin = 'https://owner.invalid';
    const pin = encodeBase64Url(new Uint8Array(32));
    const relay = { id: 'a'.repeat(26), urls: [origin], own: { url: origin, pin } };
    let allowed = true;
    const f = await fixture(t, () => ({ ...peerWelcome(), relay }), {
      resolveRelayTargets: () => allowed ? [{ origin, pin, sendsToken: false }] : [],
    });
    f.dialer.dialRelay = async () => { throw new Error('unreachable'); };
    const binding = f.link.desktopConnection(f.host.id, () => {}, () => {});
    await assert.rejects(binding.options.dialer.dialRelay(origin, relay.id, null, undefined, pin, {}));
    binding.options.selected(way);
    allowed = false;
    f.link.relayChanged();
    assert.equal(binding.options.signal.aborted, way === 'ownRelay', way);
    binding.dispose();
  }
});

for (const change of ['background', 'network', 'drop']) {
  test('an old host demotion during video setup survives ' + change, async t => {
    const { link, host, rounds } = await fixture(t, () => ({ role: 'owner', features: ['data-lane'] }));
    const [control] = rounds;
    const choices = new DesktopChoices();
    choices.lostId = 'previous';
    async function start() {
      const viewer = new RemoteDesktopViewer({
        update() {}, cursor() {}, video() {}, resetDisplay() {}, depth: () => 0, nowMs: Date.now,
      });
      const binding = link.desktopConnection(host.id, e => viewer.event(e), why => viewer.disconnected(why));
      const index = control.requests.length;
      const opening = viewer.start(binding, choices, true);
      await until(() => control.requests[index]);
      await control.send({ type: 'response', id: control.requests[index].id,
        result: { supported: true, installed: true, enabled: true, permissionsReady: true } });
      const lane = () => rounds.find(r => !r.closed && r.hello?.role === 'data');
      await until(() => lane()?.messages.some(m => m.target?.channel === 'rd/control'));
      const data = lane();
      const { stream, meta } = data.messages.find(m => m.target?.channel === 'rd/control');
      return { viewer, opening, data, stream, meta };
    }
    const { opening, data, stream, meta } = await start();
    assert.equal(meta.mode, 'control');
    await data.send({ type: 'lane.ack', stream, ok: true, initWindow: 262144 });
    await until(() => data.messages.some(m => m.target?.channel === 'rd/video'));
    await data.sendBytes(stream, encodeRemoteDesktopControlMessage({
      type: 'mode.changed', mode: 'view', viewerId: meta.viewerId,
    }));
    await data.send({ type: 'ping' });
    await until(() => data.messages.some(m => m.type === 'pong'));
    const saved = [choices.viewOnly, choices.lostId];
    if (change === 'background') link.setForeground(false);
    else if (change === 'network') link.networkChanged(false);
    else data.drop();
    await opening;
    link.setForeground(true);
    const next = await start();
    next.viewer.close('paused');
    await next.opening;
    assert.equal(next.meta.mode, 'view');
    assert.equal(next.meta.takeOver, undefined);
    assert.equal(next.meta.replaces, undefined);
    assert.deepEqual(saved, [true, ''], 'remember the decision before the path ends');
  });
}

for (const stage of ['preparing', 'waiting', 'opening', 'live']) {
  test('an official-only relay update when the sponsored node is ' + stage, async t => {
    const vectors = JSON.parse(readFileSync(
      new URL('../../../../../src/shared/remote/rd-relay-vectors.json', import.meta.url), 'utf8'));
    t.mock.timers.enable({ apis: ['Date'], now: vectors.now });
    const entry = JSON.parse(Buffer.from(vectors.sponsors.payload, 'base64url')).regions[0];
    const claims = JSON.parse(Buffer.from(vectors.token.split('.')[1], 'base64url'));
    const grant = {
      node: { id: entry.id, name: 'Node', names: {}, generation: entry.rd.generation, maxStreams: entry.rd.maxStreams,
        ordinary: entry.url, pin: entry.pin, origin: entry.url.replace(/:\d+$/, ':' + entry.rd.port) },
      token: vectors.token, expiresAtMs: claims.e, account: claims.a, family: claims.f, authorization: {},
    };
    const account = 'alice';
    const relay = { id: 'a'.repeat(26), urls: ['https://relay.invalid'], groups: ['community'] };
    const rdAccess = {
      rdAccountCurrent: id => id === account, allowsRdRelay: () => true, isSponsorOrigin: () => false,
      rdGrant: async () => grant, isRdGrantCurrent: () => true, onRdChange: () => () => {},
      rdApproval: async () => ({ approved: () => true }),
    };
    const { link, host, rounds, dialer } = await fixture(t, () => ({
      role: 'owner', features: ['data-lane', 'p2p-data', 'rd-relay-v1'], relay, account,
    }), { account, rdAccess });
    const control = rounds[0], ends = [];
    const binding = link.desktopConnection(host.id, () => {}, why => ends.push(why));
    const options = binding.options;
    options.relayed = true;
    const punch = Promise.withResolvers();
    if (stage !== 'preparing') options.host.addresses = [];
    if (stage === 'waiting' || stage === 'opening') options.openPeer = () => punch.promise;
    options.punchFailed = stage === 'opening';
    dialer.dialRdRelay = () => dialer.dialDirect();
    let nodeReady = false;
    options.onStage = route => { if (route === 'rdRelay') nodeReady = true; };
    const result = new RemoteDesktopClient(binding.link).open(options, { mode: 'view' }, {
      consent: assert.fail, onControl() {}, onVideo() {}, onClose() {}, decoderQueueDepth: () => 0, nowUs: () => 0,
    });
    void result.catch(() => {});
    const open = (lane, name) => lane.messages.find(m => m.target?.channel === 'rd/' + name);
    const ack = async (lane, name) => {
      await until(() => open(lane, name));
      await lane.send({ type: 'lane.ack', stream: open(lane, name).stream, ok: true, initWindow: 262144 });
    };
    const prepare = () => control.messages.find(m => m.type === 'rd.prepare');
    await until(prepare);
    if (stage !== 'preparing') {
      await control.send({ ...prepare(), type: 'rd.prepared' });
      await until(() => nodeReady);
    }
    if (stage === 'waiting') punch.resolve(await dialer.dialDirect());
    const node = rounds.find(r => r.hello?.rd);
    const lane = stage === 'opening' || stage === 'live' ? node : rounds.at(-1);
    await ack(lane, 'control');
    await until(() => open(lane, 'video'));
    if (stage === 'live') {
      await ack(lane, 'video');
      await result;
    }
    await control.send({ type: 'relay', relay: { ...relay, groups: ['official'] } });
    await until(() => control.messages.some(m => m.type === 'rd.cancel'));
    assert.equal(options.rd.bindingActive, false);
    if (node) assert.ok(node.closed, 'close even a waiting socket');
    if (stage === 'live') {
      assert.deepEqual(ends, ['over']);
      assert.equal((await result).closed, true);
    } else {
      assert.deepEqual(ends, [], 'only a selected node can end the desktop');
      assert.equal(options.signal.aborted, false);
      if (stage === 'preparing') await control.send({ ...prepare(), type: 'rd.prepared' });
      if (stage === 'opening') {
        punch.resolve(await dialer.dialDirect());
        await ack(rounds.at(-1), 'control');
      }
      await ack(rounds.at(-1), 'video');
      const session = await result;
      assert.equal(session.closed, false);
      assert.equal(session.viewerId, open(rounds.at(-1), 'control').meta.viewerId);
      session.close();
    }
    assert.deepEqual(control.messages.filter(m => m.type === 'rd.cancel'), [{ ...prepare(), type: 'rd.cancel' }]);
  });
}

/** The store's connection callbacks and cancellation path, with the real request queue. */
async function connectedAppFixture(t, resumeFirst = true) {
  const f = await fixture(t, round => ({
    relay: { id: 'a'.repeat(26), urls: ['https://relay.invalid'] },
    features: ['bytes'], ...(round > 1 && (resumeFirst || round > 2) ? { resumed: { request: 0 } } : {}),
  }));
  const { store } = openApp(new Map(), {
    GitHubReferenceWatch, deviceInfo: {}, getAppVersionName: () => '1',
    LiveHost: class {
      constructor(_, callbacks) { this.callbacks = callbacks; }
      get connectionGeneration() { return f.link.connectionGeneration; }
      setForeground() {}
      networkChanged() {}
    },
  });
  const host = { ...store.hosts[0], addresses: [], platform: 'linux', route: 'direct' };
  const link = store.newLink(host.id);
  store.connections.set(host.id, link);
  store.savedHosts.set(host.id, host);
  for (const name of ['refreshCommands', 'refreshAgentOptions', 'refreshHostAgents', 'refreshDevices', 'syncRelayPrefer', 'refreshAgentInbox',
    'readChangingLists', 'loadHostList', 'reportSession', 'refreshBots', 'refreshSshServers',
    'refreshPendingDiscovery', 'refreshHostSettings', 'refreshHostRemoteStatus', 'refreshStarState',
    'reconcileHostUpdateOnConnect', 'scheduleNotificationSync']) store[name] = () => {};
  const client = new HostSessions(host.id, host.name, raw => f.link.send(raw),
    update => store.receiveUpdate(host.id, update), id => f.link.cancelRequest(id));
  store.clients.set(host.id, client);
  t.after(() => client.close());
  const connected = f.link.callbacks.onConnected;
  f.link.callbacks.onState = link.callbacks.onState;
  f.link.callbacks.onComputerLiveReady = link.callbacks.onComputerLiveReady;
  f.link.callbacks.onReceive = link.callbacks.onReceive;
  f.link.callbacks.onConnected = (next, resumed, device) => {
    connected(next, resumed, device);
    link.callbacks.onConnected(host, resumed, device);
  };
  link.callbacks.onConnected(host, false, 'phone');
  // A request behind the watches proves the queue has drained, even when no watch should arrive.
  const delivered = async round => {
    await until(() => f.rounds[round]?.hello && f.link.welcomed);
    const peer = f.rounds[round];
    const start = peer.requests.length;
    const barrier = () => peer.requests.slice(start).find(r => r.method === 'sessions.list');
    const sent = f.link.send(JSON.stringify({ type: 'request', id: 9999, method: 'sessions.list', params: {} }));
    await until(barrier);
    await peer.send({ type: 'response', id: barrier().id, result: [] });
    await sent;
    return peer.requests.filter(r => r.method.startsWith('git.'));
  };
  const offline = async () => {
    f.link.setForeground(false);
    f.rounds.at(-1).drop();
    await until(() => !store.hostOnline(host.id));
  };
  return { ...f, store, delivered, offline, callbacks: link.callbacks, hostInfo: host };
}

test('Git panel reads do not accumulate across four resumes with unread requests', async t => {
  const f = await connectedAppFixture(t);
  void f.store.watchPanelGit('h1', '/work');
  const counts = [];
  for (let round = 0; round <= 4; round++) {
    if (round) f.rounds[round - 1].drop();
    const received = await f.delivered(round);
    counts.push(received.filter(r => r.method === 'git.status' && r.params.projectPath === '/work').length);
  }
  assert.deepEqual(counts, [1, 1, 1, 1, 1]);
});

for (const resume of [true, false]) {
  test(`GitHub watches queued behind an upload die on disconnect before ${resume ? 'resume' : 'a fresh connection'}`, async t => {
    const f = await connectedAppFixture(t, resume);
    const blocked = Promise.withResolvers();
    t.after(blocked.resolve);
    f.rounds[0].onMessage = msg => msg.kind === 'bytes' ? blocked.promise : undefined;
    const upload = f.link.send(attachment(9000), Uint8Array.of(1)).catch(() => {});
    await until(() => f.rounds[0].wireMessages.some(msg => msg.kind === 'bytes'));
    const watch = f.store.gitHubReferenceWatch('h1');
    const page = new GitHubReferences('h1', async () => null, watch);
    watch.update(page, ['https://github.com/Acme/demo/issues/2']);
    assert.equal(f.rounds[0].requests.length, 0);
    await f.offline();
    page.dispose();
    blocked.resolve();
    f.link.setForeground(true);
    const received = await f.delivered(1);
    if (resume) {
      const request = f.rounds[1].requests.find(r => r.method === 'attachments.add');
      await f.rounds[1].send({ type: 'response', id: request.id, result: {} });
    }
    await upload;
    assert.deepEqual(received.map(r => r.params.urls), resume ? [[]] : []);
  });
}

async function openGitPanel(f) {
  const first = f.store.watchPanelGit('h1', '/one');
  const [request] = await f.delivered(0);
  await f.rounds[0].send({ type: 'response', id: request.id, result: { projectPath: '/one' } });
  await first;
}

for (const resume of [true, false]) {
  test(`Git panel folders left offline are ${resume ? 'unwatched once on resume' : 'forgotten on a fresh link'}`, async t => {
    const f = await connectedAppFixture(t, resume);
    await openGitPanel(f);
    await f.offline();
    const left = ['/one', '/two', '/three'];
    for (const [index, folder] of left.entries()) {
      f.store.unwatchPanelGit('h1', folder);
      await f.store.watchPanelGit('h1', left[index + 1] ?? '/four');
    }
    f.link.setForeground(true);
    const received = await f.delivered(1);
    const paths = method => received.filter(r => r.method === method && r.params.watcher === 'panel')
      .map(r => r.params.projectPath).sort();
    assert.deepEqual(paths('git.unwatch'), resume ? left.sort() : []);
    assert.deepEqual(paths('git.status'), ['/four']);
    for (const request of received) {
      await f.rounds[1].send({ type: 'response', id: request.id, result: { projectPath: request.params.projectPath } });
    }
    await until(() => f.store.gitPanelWatches.size === 1);
    f.rounds[1].drop();
    assert.deepEqual((await f.delivered(2)).map(r => r.method), ['git.status']);
  });
}

for (const offline of [true, false]) {
  test(`Git panel reopened offline cancels an ${offline ? 'offline' : 'unacknowledged'} unwatch`, async t => {
    const f = await connectedAppFixture(t);
    await openGitPanel(f);
    if (offline) await f.offline();
    f.store.unwatchPanelGit('h1', '/one');
    if (!offline) {
      await until(() => f.rounds[0].requests.some(r => r.method === 'git.unwatch'));
      await f.offline();
    }
    await f.store.watchPanelGit('h1', '/one');
    f.link.setForeground(true);
    const received = await f.delivered(1);
    assert.deepEqual(received.map(r => [r.method, r.params.projectPath]), [['git.status', '/one']]);
  });
}

test('Git watches restore once per welcome even with relay.own and a rename', async t => {
  const f = await connectedAppFixture(t);
  for (const folder of ['/one', '/two', '/closed']) void f.store.watchPanelGit('h1', folder);
  const sent = [];
  for (let round = 0; round <= 4; round++) {
    if (round) {
      await f.offline();
      if (round === 1) f.store.unwatchPanelGit('h1', '/closed');
      f.link.setForeground(true);
      await until(() => f.rounds[round]?.hello && f.link.welcomed);
    }
    const peer = f.rounds[round];
    const before = f.connections.length;
    await peer.send({ type: 'relay.own', own: null });
    await until(() => f.connections.length > before);
    if (round === 2) {
      await peer.send({ type: 'host.renamed', name: 'Updated' });
      await until(() => f.connections.length === before + 2);
    }
    const received = await f.delivered(round);
    sent.push(received.map(r => r.method + r.params.projectPath).sort());
    for (const { id, params } of received) {
      await peer.send({ type: 'response', id, result: { projectPath: params.projectPath } });
    }
    await until(() => f.link.requests.size === 0);
  }
  const reads = ['git.status/one', 'git.status/two'];
  assert.deepEqual(sent, [['git.status/closed', ...reads], [...reads, 'git.unwatch/closed'], reads, reads, reads]);
});

test('Git watches cancel the old queue before moving from relay to direct without a disconnect', async t => {
  const f = await connectedAppFixture(t);
  const { link, store } = f;
  f.dialer.dialRelay = f.dialer.dialDirect;
  const move = async kind => {
    const from = link.connection;
    const target = link.makeConnection();
    const routes = from.routes(link.host, false).filter(r => r.kind === kind);
    await target.prepare(link.host, f.key, routes);
    assert.equal(await link.move(from, target, false), true);
    assert.equal(link.host.route, kind);
  };
  await move('relay');
  const blocked = Promise.withResolvers();
  t.after(blocked.resolve);
  f.rounds[1].onMessage = msg => msg.kind === 'bytes' ? blocked.promise : undefined;
  const upload = link.send(attachment(9000), Uint8Array.of(1)).catch(() => {});
  await until(() => f.rounds[1].wireMessages.some(msg => msg.kind === 'bytes'));
  const watch = store.gitHubReferenceWatch('h1');
  const page = new GitHubReferences('h1', async () => null, watch);
  watch.update(page, ['https://github.com/Acme/demo/issues/2']);
  page.dispose();
  void store.watchPanelGit('h1', '/open');
  void store.watchPanelGit('h1', '/closed');
  store.unwatchPanelGit('h1', '/closed');
  assert.equal(f.rounds[1].requests.length, 0);
  const client = store.clients.get('h1');
  const connected = client.setConnected.bind(client);
  let queued;
  client.setConnected = online => {
    if (online) queued = [...link.requests.values()].map(r => r.message.method);
    connected(online);
  };
  await move('direct');
  blocked.resolve();
  const received = await f.delivered(2);
  const request = f.rounds[2].requests.find(r => r.method === 'attachments.add');
  await f.rounds[2].send({ type: 'response', id: request.id, result: {} });
  await upload;
  const lists = received.filter(r => r.method === 'git.watchReferences');
  assert.deepEqual(lists.map(r => r.params.urls), [[]]);
  await f.rounds[2].send({ type: 'response', id: lists[0].id, result: {} });
  assert.deepEqual(await f.delivered(2), received);
  assert.deepEqual(queued, ['attachments.add']);
  assert.deepEqual(received.filter(r => r.method !== 'git.watchReferences').map(r => [r.method, r.params.projectPath]),
    [['git.status', '/open'], ['git.unwatch', '/closed']]);
});

for (const replacement of [false, true]) {
  test(`Git watches restore once when ${replacement ? 'a new link has the same generation' : 'computer live is ready first'}`, async t => {
    const f = await connectedAppFixture(t);
    await openGitPanel(f);
    if (replacement) {
      const next = f.store.newLink('h1');
      f.store.connections.set('h1', next);
      next.callbacks.onConnected(f.hostInfo, true, 'phone');
      next.callbacks.onConnected(f.hostInfo, true, 'phone');
    } else {
      const connected = f.link.callbacks.onConnected;
      f.link.callbacks.onConnected = (...args) => {
        f.callbacks.onComputerLiveReady();
        assert.equal(f.store.hostConnectionGenByHost.get('h1'), f.link.connectionGeneration);
        connected(...args);
      };
      f.rounds[0].drop();
      await until(() => f.connections.length === 2);
      f.callbacks.onConnected(f.hostInfo, true, 'phone');
    }
    const received = await f.delivered(replacement ? 0 : 1);
    assert.deepEqual(received.slice(replacement ? 1 : 0).map(r => r.params.projectPath), ['/one']);
  });
}

test('Git watches forget a folder when its last page closes after host removal', async t => {
  const f = await connectedAppFixture(t);
  await openGitPanel(f);
  f.store.closeClient('h1');
  f.store.unwatchPanelGit('h1', '/one');
  assert.equal(f.store.gitPanelWatches.size, 0);
});

async function storagePage(t, name, method, result) {
  const f = await connectedAppFixture(t);
  const parts = { HostImportState, HostStorageState, canClean, formatDiskBytes, scaledFont: n => n,
    ...load('theme/HostAdminStrings.ets'), ...load('yuyu/HostStorageStrings.ets') };
  let dialog;
  const page = open(load('pages/' + name + '.ets', parts)[name], {
    store: f.store, hostId: f.hostInfo.id, palette: {}, strings: { language: 'en' },
    getUIContext: () => ({ showAlertDialog(d) { dialog = d; } }),
  });
  t.after(() => page.aboutToDisappear());
  const peer = f.rounds[0];
  const read = () => peer.requests.find(r => r.method === method);
  await until(read);
  await peer.send({ type: 'response', id: read().id, result });
  await until(() => page.model.ready());
  const press = label => controls(page).find(c => c.label.includes(label)).press();
  return { ...f, page, press, confirm: () => dialog.secondaryButton.action() };
}

async function duringFailedMove(f, submit) {
  const from = f.link.connection;
  const target = f.link.makeConnection();
  const welcome = Promise.withResolvers();
  target.connectPrepared = () => welcome.promise;
  const moving = f.link.move(from, target, false);
  assert.equal(f.link.moving, true);
  submit();
  await new Promise(setImmediate);
  welcome.reject(new Error('Failed to switch paths'));
  assert.equal(await moving, false);
  assert.equal(f.link.connection, from);
  await f.delivered(0);
  assert.deepEqual(f.rounds.flatMap(round => round.requests.filter(r =>
    r.method === 'storage.clean' || r.method === 'sessions.importBatch')), []);
}

test('cleanup during a failed move keeps the scan and requires a new confirmation', async t => {
  const category = { id: 'caches', bytes: 10, fileCount: 1, cleanable: true, protected: false };
  const f = await storagePage(t, 'HostStoragePage', 'storage.scan',
    { scannedAt: 5, totalBytes: 10, cleanableBytes: 10, categories: [category] });
  const scan = f.page.model.scan;
  f.press('HTTP');
  f.press('Clean selected');
  await duringFailedMove(f, f.confirm);
  const peer = f.rounds[0];
  const refresh = peer.requests.filter(r => r.method === 'storage.scan')[1];
  assert.ok(refresh);
  await peer.send({ type: 'response', id: refresh.id, result: scan });
  await until(() => f.page.model.ready());
  assert.match(textOn(f.page), /Cleanup request was not sent/);
  assert.doesNotMatch(textOn(f.page), /couldn’t be confirmed/);
  assert.deepEqual(f.page.model.scan, scan);
  assert.deepEqual([...f.page.model.selected], ['caches']);
  assert.deepEqual(f.page.model.confirmation, []);
  f.page.strings = { language: 'zh-CN' };
  assert.match(textOn(f.page), /清理请求没有发出去，什么都没清/);
  f.confirm();
  await f.delivered(0);
  assert.equal(f.rounds[0].requests.some(r => r.method === 'storage.clean'), false);
});

test('session import during a failed move keeps ordinary sessions and copies selected', async t => {
  const sessions = ['ordinary', 'copy'].map(key => ({
    dedupeKey: key, title: key, harnessId: 'codex', acpSessionId: key, held: key === 'copy',
  }));
  const f = await storagePage(t, 'HostImportSessionsPage', 'sessions.discoverImportable', { sessions });
  f.press('Select all');
  await duringFailedMove(f, () => f.press('Import 2'));
  const peer = f.rounds[0];
  const refresh = peer.requests.filter(r => r.method === 'sessions.discoverImportable')[1];
  assert.ok(refresh);
  await peer.send({ type: 'response', id: refresh.id, result: { sessions } });
  await until(() => !f.page.model.loading);
  assert.match(textOn(f.page), /This batch was not sent/);
  assert.doesNotMatch(textOn(f.page), /A copy may already exist|Some results are unknown/);
  assert.deepEqual([...f.page.model.selected], ['ordinary', 'copy']);
  assert.equal(f.page.model.uncertain.size, 0);
  assert.equal(f.page.model.ready(), true);
  f.page.strings = { language: 'zh-CN' };
  assert.match(textOn(f.page), /这一批没有发出去/);
  assert.match(textOn(f.page), /导入 2 条/);
  assert.equal(f.page.model.inFlight.length, 0);
});

const relayTurn = () => new Promise(resolve => setImmediate(resolve));

async function coldDial(t, options = {}, own, direct = false, welcome) {
  const f = await fixture(t, welcome);
  f.link.close();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const { RELAY_URL } = await import('../main/ets/index.ts');
  const held = Promise.withResolvers();
  const attempts = [];
  const states = [];
  const reasons = [];
  const relay = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [RELAY_URL], own };
  const dialer = {
    dialDirect: f.dialer.dialDirect,
    async dialRelay(origin, id, token) {
      attempts.push({ origin, token });
      return f.dialer.dialDirect();
    },
  };
  const link = new HostLink(dialer, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    prepareRelayToken: () => held.promise, ...options,
  }, { onState: (state, reason) => { states.push(state); reasons.push(reason); }, onReceive() {}, onConnected() {} });
  t.after(() => link.close());
  const start = () => link.start({ ...f.host, addresses: direct ? f.host.addresses : [], relay }, f.key);
  return { link, dialer, states, reasons, attempts, held, start, rounds: f.rounds, serve: f.dialer.dialDirect };
}

test('a twelve second token exchange leaves a full relay attempt', async t => {
  const f = await coldDial(t);
  f.start();
  t.mock.timers.tick(12000);
  await relayTurn();
  assert.deepEqual(f.states, ['connecting'], 'token wait spent the connection round');
  f.held.resolve('fresh');
  await relayTurn();
  assert.equal(f.attempts.length, 1);
  await until(() => f.link.signal === 'connected');
  assert.deepEqual(f.states, ['connecting', 'connected']);
});

async function reconnectingRelay(t, options = {}) {
  let first = true;
  const waits = [];
  const f = await coldDial(t, {
    ...options,
    prepareRelayToken: async () => {
      if (first) return 'initial';
      const wait = Promise.withResolvers();
      waits.push(wait);
      return wait.promise;
    },
  });
  f.start();
  await until(() => f.link.signal === 'connected');
  first = false;
  f.rounds.at(-1).drop();
  await until(() => waits.length === 1);
  assert.equal(f.link.signal, 'reconnecting');
  return { ...f, waits };
}

test('reconnecting spends its five seconds only outside token waits', async t => {
  const f = await reconnectingRelay(t);
  f.dialer.dialRelay = () => new Promise(() => {});
  await relayTurn();
  t.mock.timers.tick(6000);
  assert.equal(f.link.signal, 'reconnecting', 'token wait spent the reconnect grace period');
  f.waits[0].resolve('renewed');
  await relayTurn();
  t.mock.timers.tick(4999);
  assert.equal(f.link.signal, 'reconnecting');
  t.mock.timers.tick(1);
  assert.equal(f.link.signal, 'unreachable');
});

test('disabling the last relay during a token wait resumes the reconnect timer', async t => {
  let enabled = true;
  const f = await reconnectingRelay(t, { isOfficialRelayAllowed: () => enabled });
  t.mock.timers.tick(3000);
  enabled = false;
  f.link.relayChanged();
  await relayTurn();
  t.mock.timers.tick(4999);
  assert.equal(f.link.signal, 'reconnecting');
  t.mock.timers.tick(1);
  assert.equal(f.link.signal, 'unreachable');
});

test('a network change preserves dial time and excludes both token waits', async t => {
  const { HostClosedError } = await import('../main/ets/index.ts');
  const f = await reconnectingRelay(t);
  const dial = Promise.withResolvers();
  f.dialer.dialRelay = () => dial.promise;
  f.waits[0].resolve('cached');
  await relayTurn();
  t.mock.timers.tick(1000);
  dial.reject(new HostClosedError('unauthorized'));
  await relayTurn();
  assert.equal(f.waits.length, 2);
  t.mock.timers.tick(3000);
  f.link.networkChanged(true);
  await relayTurn();
  assert.equal(f.waits.length, 3);
  t.mock.timers.tick(6000);
  assert.equal(f.link.signal, 'reconnecting');
  f.dialer.dialRelay = () => new Promise(() => {});
  f.waits[2].resolve('renewed');
  await relayTurn();
  t.mock.timers.tick(3999);
  assert.equal(f.link.signal, 'reconnecting');
  t.mock.timers.tick(1);
  assert.equal(f.link.signal, 'unreachable');
});

test('manual retry clears the reconnect timer throughout a twelve second token wait', async t => {
  const f = await reconnectingRelay(t);
  const dial = f.dialer.dialRelay;
  f.dialer.dialRelay = () => new Promise(() => {});
  f.waits[0].resolve('cached');
  await relayTurn();
  f.dialer.dialRelay = dial;
  f.link.retry();
  await relayTurn();
  assert.equal(f.waits.length, 2);
  t.mock.timers.tick(12000);
  assert.deepEqual(f.states, ['connecting', 'connected', 'reconnecting', 'connecting']);
  f.waits[1].resolve('renewed');
  await until(() => f.link.signal === 'connected');
  assert.equal(f.states.includes('unreachable'), false);
});

test('a 4403 refresh gets its own wait and one retry', async t => {
  const { HostClosedError } = await import('../main/ets/index.ts');
  const f = await coldDial(t, {
    prepareRelayToken: async refused => refused ? f.held.promise : 'initial',
  });
  const dial = f.dialer.dialRelay;
  let refused = 0;
  f.dialer.dialRelay = async (...args) => {
    if (args[2] === 'initial') { refused++; throw new HostClosedError('forbidden'); }
    return dial(...args);
  };
  f.start();
  await relayTurn();
  assert.equal(refused, 1);
  t.mock.timers.tick(12000);
  assert.equal(f.link.signal, 'connecting', '4403 refresh spent the connection round');
  f.held.resolve('replacement');
  await until(() => f.link.signal === 'connected');
  assert.equal(f.attempts.length, 1);
  assert.ok(f.attempts[0].token === 'replacement');
});

test('an owner relay can win without a token while the account is silent', async t => {
  const own = { url: 'https://own.example' };
  const f = await coldDial(t, {}, own);
  f.start();
  await relayTurn();
  assert.equal(f.attempts.length, 1, 'the owner waited for the account');
  assert.equal(f.attempts[0].origin, own.url);
  assert.ok(f.attempts[0].token === null);
  await until(() => f.link.signal === 'connected');
  f.held.resolve('late');
  await relayTurn();
  assert.equal(f.attempts.length, 1);
});

test('an official route disabled during a token wait is never opened', async t => {
  let enabled = true;
  const f = await coldDial(t, { isOfficialRelayAllowed: () => enabled });
  f.start();
  enabled = false;
  f.held.resolve('late');
  await relayTurn();
  assert.equal(f.attempts.length, 0, 'disabled relay was dialed');
});

test('a direct winner cancels the pending relay lookup', async t => {
  const f = await coldDial(t, {}, undefined, true);
  f.start();
  await until(() => f.link.signal === 'connected');
  f.held.resolve('late');
  await relayTurn();
  assert.equal(f.attempts.length, 0);
});

test('a direct handshake keeps the original round while the relay waits', async t => {
  const f = await coldDial(t, {}, undefined, true);
  let closed = false;
  f.dialer.dialDirect = async () => ({
    onFrame() {}, onClose() {}, send: () => new Promise(() => {}), close() { closed = true; },
  });
  f.start();
  await relayTurn();
  t.mock.timers.tick(10000);
  assert.ok(closed, 'direct handshake outlived its round');
  assert.equal(f.link.signal, 'connecting', 'direct timeout stopped relay preparation');
  f.held.resolve('ready');
  await until(() => f.link.signal === 'connected');
});

test('an unanswered token wait has a deadline and retries', async t => {
  const f = await coldDial(t);
  f.start();
  t.mock.timers.tick(60000);
  await relayTurn();
  assert.equal(f.link.signal, 'unreachable');
  t.mock.timers.tick(1000);
  await relayTurn();
  assert.equal(f.link.signal, 'connecting', 'retry did not start another bounded token wait');
  f.held.resolve('ready');
  await until(() => f.link.signal === 'connected');
  assert.equal(f.attempts.length, 1);
});

test('a direct winner still needs its welcome inside the original round', async t => {
  const welcome = Promise.withResolvers();
  const f = await coldDial(t, {}, undefined, true, round => round === 1 ? {} : welcome.promise);
  const socket = Promise.withResolvers();
  f.dialer.dialDirect = () => socket.promise;
  f.start();
  t.mock.timers.tick(8000);
  socket.resolve(await f.serve());
  await until(() => f.rounds.at(-1).hello);
  t.mock.timers.tick(2000);
  assert.equal(f.link.signal, 'unreachable', 'direct welcome borrowed relay time');
  welcome.resolve({});
});

test('an owner known only to the live relay list can join before the token arrives', async t => {
  const own = 'https://own.example';
  const f = await coldDial(t, {
    resolveRelayTargets: () => [{ origin: own, own: true, sendsToken: false, pin: null }],
  });
  f.start();
  await relayTurn();
  assert.ok(f.attempts[0]?.origin === own, 'live owner waited for the account');
  assert.ok(f.attempts[0].token === null);
  await until(() => f.link.signal === 'connected');
});

test('a silent account service explains a failed dial and is retried normally', async t => {
  const f = await coldDial(t, { getAccount: () => 'signed-in' });
  f.start();
  t.mock.timers.tick(60000);
  await relayTurn();
  assert.equal(f.link.signal, 'unreachable');
  assert.equal(f.reasons.at(-1), 'account_unreachable');
  assert.equal(f.attempts.length, 0);
  t.mock.timers.tick(1000);
  f.held.resolve('fresh');
  await until(() => f.link.signal === 'connected');
  assert.equal(f.reasons.at(-1), undefined);
});

test('disabling the official relay clears the account reason while still unreachable', async t => {
  let enabled = true;
  const f = await coldDial(t, { getAccount: () => 'signed-in', isOfficialRelayAllowed: () => enabled });
  f.start();
  f.held.resolve(null);
  await relayTurn();
  assert.equal(f.reasons.at(-1), 'account_unreachable');
  enabled = false;
  t.mock.timers.tick(1000);
  await relayTurn();
  assert.deepEqual(f.states.slice(-2), ['unreachable', 'unreachable']);
  assert.deepEqual(f.reasons.slice(-2), ['account_unreachable', undefined]);
  const count = f.states.length;
  t.mock.timers.tick(2000);
  await relayTurn();
  assert.equal(f.states.length, count);
});

test('a relay failure with credentials is not an account failure', async t => {
  const f = await coldDial(t, { getAccount: () => 'signed-in' });
  f.dialer.dialRelay = async () => { throw new Error('no route'); };
  f.start();
  f.held.resolve('fresh');
  await relayTurn();
  assert.equal(f.link.signal, 'unreachable');
  assert.equal(f.reasons.at(-1), undefined);
});

test('an owner relay failure keeps its own verdict while account lookup fails', async t => {
  const f = await coldDial(t, { getAccount: () => 'signed-in' }, { url: 'https://own.example' });
  let tried = false;
  f.dialer.dialRelay = async origin => {
    tried = origin === 'https://own.example';
    throw new Error('no route');
  };
  f.start();
  await relayTurn();
  f.held.resolve(null);
  await relayTurn();
  assert.ok(tried);
  assert.equal(f.link.signal, 'unreachable');
  assert.equal(f.reasons.at(-1), undefined);
});

test('a signed-out or disabled official route cannot blame the account service', async t => {
  let enabled = true;
  const f = await coldDial(t, { getAccount: () => 'signed-in', isOfficialRelayAllowed: () => enabled });
  f.start();
  enabled = false;
  f.held.resolve(null);
  await relayTurn();
  assert.equal(f.link.signal, 'unreachable');
  assert.equal(f.reasons.at(-1), undefined);
});

test('a failed account lookup during reconnection keeps its cause through the grace period', async t => {
  const f = await reconnectingRelay(t, { getAccount: () => 'signed-in' });
  for (const ms of [1000, 2000, 2000]) {
    f.waits.at(-1).resolve(null);
    await relayTurn();
    t.mock.timers.tick(ms);
    await relayTurn();
  }
  assert.equal(f.link.signal, 'unreachable');
  assert.equal(f.reasons.at(-1), 'account_unreachable');
});

test('resume rechecks unread calls, leaves read calls alone and preserves valid retries', async t => {
  const { link, rounds } = await fixture(t, n => n > 1 ? { resumed: { request: 1 } } : {});
  const client = new HostSessions('mac', 'Mac', (...args) => link.send(...args), () => {});
  t.after(() => client.close());
  link.callbacks.onReceive = raw => client.receive(JSON.parse(raw));
  const checks = [];
  let locked = false;
  client.isAppLocked = () => locked;
  const answer = () => client.call(client.wire.respond('s', 'p', 'once'));
  const read = answer();
  const unread = answer().catch(err => err.message);
  const valid = client.call(client.wire.request('sessions.list'), undefined, retry => {
    checks.push(!!retry);
    return true;
  });
  await until(() => rounds[0].requests.length === 3);
  locked = true;
  rounds[0].drop();
  await until(() => rounds[1]?.requests.some(r => r.method === 'sessions.list'));
  const next = rounds[1];
  await next.send({ type: 'response', id: 1, result: null });
  for (const r of next.requests) await next.send({ type: 'response', id: r.id, result: [] });
  await Promise.all([read, valid]);
  assert.deepEqual(next.requests.map(r => r.method), ['sessions.list']);
  assert.deepEqual(checks, [false, true]);
  assert.equal(await unread, 'offline');
});

test('an unread verified Bot response rechecks its recipient through the first frame on resume', async t => {
  const { link, rounds } = await fixture(t, n => n > 1 ? { resumed: { request: 0 } } : {});
  const client = new HostSessions('mac', 'Mac', (...args) => link.send(...args), () => {});
  t.after(() => client.close());
  link.callbacks.onReceive = raw => client.receive(JSON.parse(raw));
  let first = true;
  const writes = [];
  client.writeGuard = () => () => first;
  const check = (resuming, writing) => {
    if (writing) writes.push(resuming);
    return resuming === !first;
  };
  const answer = client.call(client.wire.respond('review', 'p', 'once'), undefined,
    check, 'resumeBotAnswer', undefined, 'permissions.respond');
  await until(() => rounds[0].requests.length === 1);
  first = false;
  rounds[0].drop();
  await until(() => rounds[1]?.requests.length === 1);
  const request = rounds[1].requests[0];
  assert.equal(request.params.sessionId, 'review');
  await rounds[1].send({ type: 'response', id: request.id, result: null });
  await answer;
  assert.deepEqual(writes, [false, true]);
});

const usageChanges = [
  ['usage.clearRecord', null],
  ['usage.reimport', { agentId: 'codex' }],
  ['agents.spendReset', { agentId: 'codex', creditId: 'credit', requestId: 'once' }],
];

async function usageConnection(t) {
  const { link, rounds } = await fixture(t, n => n > 1 ? { resumed: { request: 0 } } : {});
  const securityLock = { isLocked: false, lockCount: 0 };
  const { store } = openApp(new Map(), { securityLock });
  const client = new HostSessions('h1', 'Mac', (...args) => link.send(...args), () => {}, id => link.cancelRequest(id));
  t.after(() => client.close());
  store.clients.set('h1', client);
  store.hostOnline = () => true;
  client.isAppLocked = () => store.isAppLocked();
  link.callbacks.onReceive = raw => client.receive(JSON.parse(raw));
  await until(() => rounds[0].began);
  function change(method, params) {
    let cancel;
    const result = store.requestHost('h1', method, params, stop => { cancel = stop; },
      store.hostWriteGuard('h1'), 'noReplay').catch(error => error);
    return { result, cancel };
  }
  return { link, rounds, securityLock, change };
}

for (const [method, params] of usageChanges) {
  test(method + ' follows the confirmation while a ping occupies the channel', async t => {
    const { link, rounds, securityLock, change } = await usageConnection(t);
    const peer = rounds[0];
    const connection = link.connection;
    for (const event of ['locked', 'unlocked', 'cancel', 'current']) {
      const held = Promise.withResolvers();
      t.after(held.resolve);
      peer.blockWrites = held.promise;
      connection.sendPing();
      const { result, cancel } = change(method, params);
      await until(() => connection.channel.normalQueue.length === 1);
      if (event === 'cancel') cancel();
      if (event === 'locked' || event === 'unlocked') {
        securityLock.lockCount++;
        securityLock.isLocked = event === 'locked';
        link.setDesktopLocked(securityLock.isLocked);
      }
      const before = peer.requests.length;
      held.resolve();
      const next = link.send(JSON.stringify({ type: 'request', id: 100, method: 'sessions.list' }));
      await until(() => peer.requests.at(-1)?.method === 'sessions.list' && peer.requests.length > before);
      const requests = peer.requests.slice(before);
      assert.deepEqual(requests.map(r => r.method), event === 'current' ? [method, 'sessions.list'] : ['sessions.list'], event);
      for (const r of requests) await peer.send({ type: 'response', id: r.id, result: r.method === 'sessions.list' ? [] : null });
      await next;
      const outcome = await result;
      if (event === 'cancel') assert.ok(outcome instanceof HostRequestNotStarted);
      else if (event !== 'current') assert.ok(isUnsentHostRequest(outcome));
      else assert.ok(!(outcome instanceof Error));
      assert.equal(peer.closed, false);
      securityLock.isLocked = false;
      link.setDesktopLocked(false);
    }
    assert.equal(peer.messages.filter(m => m.type === 'ping').length, 4);
  });
}

test('a guarded usage change checks again just before the channel writes its frame', async t => {
  const { link, rounds, securityLock, change } = await usageConnection(t);
  const channel = link.connection.channel;
  const writeFrame = channel.writeFrame.bind(channel);
  const held = Promise.withResolvers();
  t.after(held.resolve);
  let ready = false;
  channel.writeFrame = async (...args) => {
    ready = true;
    await held.promise;
    return writeFrame(...args);
  };
  const { result } = change(...usageChanges[1]);
  await until(() => ready);
  securityLock.lockCount++;
  held.resolve();
  await until(() => rounds[0].requests.length || rounds[0].closed);
  assert.deepEqual(rounds[0].requests, []);
  assert.ok(isUnsentHostRequest(await result));
  await until(() => rounds[1]?.hello);
  assert.deepEqual(rounds[1].requests, []);
});

test('a disconnected channel releases a usage change still waiting behind a ping as unsent', async t => {
  const { link, rounds, change } = await usageConnection(t);
  const held = Promise.withResolvers();
  t.after(held.resolve);
  rounds[0].blockWrites = held.promise;
  link.connection.sendPing();
  const { result } = change(...usageChanges[0]);
  await until(() => link.connection.channel.normalQueue.length === 1);
  rounds[0].drop();
  held.resolve();
  assert.ok(isUnsentHostRequest(await result));
  await until(() => rounds[1]?.began);
  assert.deepEqual(rounds.flatMap(r => r.requests), []);
});

test('a usage change handed to the transport stays unconfirmed and is never replayed', async t => {
  const { link, rounds, securityLock, change } = await usageConnection(t);
  const channel = link.connection.channel;
  const write = channel.handlers.write;
  const held = Promise.withResolvers();
  t.after(held.resolve);
  rounds[0].blockWrites = held.promise;
  let handedOff = false;
  channel.handlers.write = frame => { handedOff = true; return write(frame); };
  const { result, cancel } = change(...usageChanges[2]);
  await until(() => handedOff);
  securityLock.lockCount++;
  cancel();
  const error = await result;
  assert.ok(error instanceof Error && !(error instanceof HostRequestNotStarted) && !isUnsentHostRequest(error));
  held.resolve();
  await until(() => rounds[0].requests.length === 1);
  rounds[0].drop();
  await until(() => rounds[1]?.began);
  assert.deepEqual(rounds.flatMap(r => r.requests.map(req => req.method)), ['agents.spendReset']);
});

test('prefix cancellation removes waiting writes and leaves sent outcomes unconfirmed', async t => {
  const { link, rounds } = await fixture(t, () => ({ features: ['bytes'] }));
  const client = new HostSessions('mac', 'Mac', (...args) => link.send(...args), () => {}, id => link.cancelRequest(id));
  t.after(() => client.close());
  const peer = rounds[0];
  const blocked = Promise.withResolvers();
  t.after(blocked.resolve);
  peer.onMessage = msg => msg.kind === 'bytes' ? blocked.promise : undefined;
  const clear = () => client.call(client.wire.request('usage.clearRecord')).catch(err => err.message);
  const sent = clear();
  await until(() => peer.requests.length === 1);
  const upload = link.send(attachment(500), Uint8Array.of(1));
  await until(() => peer.wireMessages.some(m => m.kind === 'bytes'));
  const waiting = clear();
  client.cancelCalls('usage.');
  const rest = link.send(JSON.stringify({ type: 'request', id: 501, method: 'sessions.list' }));
  blocked.resolve();
  await until(() => peer.requests.some(r => r.method === 'sessions.list'));
  for (const r of peer.requests) await peer.send({ type: 'response', id: r.id, result: {} });
  await Promise.all([upload, rest]);
  assert.deepEqual(peer.requests.map(r => r.method), ['usage.clearRecord', 'attachments.add', 'sessions.list']);
  assert.deepEqual(await Promise.all([sent, waiting]), ['Request cancelled', 'offline']);
});

for (const boundary of ['message', 'file message', 'account change', 'disconnect', 'bytes', 'attachments.add']) {
  test('a share behind a heartbeat checks access at the channel before ' + boundary, async t => {
    const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'one' } } }, sessionGeneration: 1 };
    const { link, peer, store, connection, securityLock } = await linkedApp(t, {
      accountSession, mayHaveArrived, shareFailureText, SharedFileError: class extends Error {},
    });
    const channel = link.connection.channel;
    securityLock.canProcessShares = true;
    securityLock.snapshot = () => ({ enabled: true });
    connection.carriesBytes = true;
    connection.setDesktopLocked = () => {};
    const bot = { id: 'bot-pa', name: 'Assistant', handle: 'me', agentId: 'claude-code', targets: [],
      scope: { level: 'commands', web: false }, status: 'idle', createdAt: 1, updatedAt: 1 };
    store.bots = [parseBotView(bot, 'h1')];
    const blocked = Promise.withResolvers();
    t.after(blocked.resolve);
    const block = () => {
      peer.blockWrites = blocked.promise;
      return channel.send({ kind: 'json', value: { type: 'ping' } }, { priority: 'high' });
    };
    const file = ['bytes', 'attachments.add', 'file message'].includes(boundary);
    const after = boundary === 'bytes' ? 'stream.open' :
      boundary === 'file message' ? 'attachments.add' : 'stream.end';
    const observed = [];
    let ping;
    peer.onMessage = frame => {
      const m = frame.value;
      if (m?.type === 'ping') return;
      observed.push(m?.method ?? m?.type ?? frame.kind);
      if ((m?.method ?? m?.type) === after && !ping) ping = block();
      if (m?.type === 'request') return peer.send({ type: 'response', id: m.id,
        result: m.method === 'attachments.add' ? { id: 'file', type: 'file', name: 'a.txt' } : { bot, sessionId: 's' } });
    };
    if (!file) ping = block();
    await store.handOverToBot(store.bots[0], 'Note', 'Note', file ? ['file:///staged/a.txt'] : [],
      file ? ['a.txt'] : [], file ? ['file'] : [], 'original');
    await until(() => ping && channel.normalQueue.length > 0);
    const before = [...observed];
    assert.deepEqual(peer.requests.map(r => r.method), boundary === 'file message' ? ['attachments.add'] : []);
    if (boundary === 'disconnect') {
      peer.drop();
      blocked.resolve();
      await ping.catch(() => {});
      await until(() => store.botShareQueue().running.size === 0);
      assert.equal(store.offlineBotShares[0]?.status, 'waiting_host');
      return;
    }
    securityLock.isLocked = true;
    securityLock.canProcessShares = false;
    store.setDesktopLocked(true);
    if (boundary === 'account change') {
      accountSession.state.reading.account.id = 'two';
      accountSession.sessionGeneration++;
      store.botShareQueue().accountChanged();
    }
    blocked.resolve();
    await ping;
    await until(() => !channel.flushing);
    assert.deepEqual(observed, before);
    securityLock.isLocked = false;
    securityLock.canProcessShares = true;
    store.setDesktopLocked(false);
    await until(() => store.botShareQueue().running.size === 0);
    assert.deepEqual(store.offlineBotShares, []);
    await store.flushOfflineBotShares('h1');
    assert.deepEqual(observed, boundary === 'account change' ? [] :
      file ? ['stream.open', 'bytes', 'stream.end', 'attachments.add', 'bots.sendMain'] : ['bots.sendMain']);
  });
}

function shareUploadGate() {
  const listeners = new Set();
  return {
    allowed: true, held: false,
    current() { return this.allowed; },
    paused() { return this.held; },
    watch(wake) {
      listeners.add(wake);
      return () => listeners.delete(wake);
    },
    resume() {
      this.held = false;
      for (const wake of [...listeners]) wake();
    },
    get waiting() { return listeners.size; },
  };
}

test('a shared upload waits at every boundary and continues the same stream', async t => {
  const { link, rounds } = await fixture(t, () => ({ features: ['bytes'] }));
  const peer = rounds[0];
  const gate = shareUploadGate();
  const client = new HostSessions('mac', 'Mac', (...args) => link.send(...args), () => {});
  t.after(() => client.close());
  link.callbacks.onReceive = raw => client.receive(JSON.parse(raw));
  const sent = [];
  peer.onMessage = frame => {
    const kind = frame.kind === 'bytes' ? 'bytes' : frame.value.type;
    sent.push(kind);
    if (kind === 'request') return peer.send({ type: 'response', id: frame.value.id,
      result: { id: 'file', type: 'file', name: 'shared.txt' } });
    gate.held = true;
  };
  const bytes = Uint8Array.from({ length: MAX_CHANNEL_BYTES + 7 }, (_, index) => index % 251);
  const result = client.call(client.wire.addAttachment('shared.txt', 'text/plain', null), bytes,
    () => gate.current(), 'noReplay', gate);
  const expected = ['stream.open', 'bytes', 'bytes', 'stream.end', 'request'];
  for (let count = 1; count < expected.length; count++) {
    await until(() => gate.waiting || sent.length > count);
    assert.deepEqual(sent, expected.slice(0, count));
    assert.equal(gate.waiting, 1);
    gate.resume();
  }
  await result;
  assert.deepEqual(sent, expected);
  const parts = peer.wireMessages.filter(m => m.kind === 'bytes');
  assert.deepEqual(parts.map(m => m.stream), [1, 1]);
  assert.deepEqual(Buffer.concat(parts.map(m => m.data)), Buffer.from(bytes));
  assert.equal(peer.requests[0].params.source.bytes.$stream, 1);
  assert.equal(gate.waiting, 0);
});

for (const stop of ['removed', 'disconnect', 'cancel', 'local cancel']) {
  test('a paused shared upload releases its stream on ' + stop, async t => {
    const { link, rounds } = await fixture(t, () => ({ features: ['bytes'] }));
    const peer = rounds[0];
    const gate = shareUploadGate();
    peer.onMessage = frame => {
      if (frame.kind === 'bytes') gate.held = true;
      if (frame.value?.type === 'request') return peer.send({ type: 'response', id: frame.value.id, result: {} });
    };
    const result = link.send(attachment(51), new Uint8Array(MAX_CHANNEL_BYTES + 1), undefined, () => true,
      'noReplay', gate).catch(error => error.message);
    await until(() => gate.waiting || peer.requests.length);
    assert.equal(gate.waiting, 1);
    if (stop === 'removed') {
      gate.allowed = false;
      gate.resume();
    } else if (stop === 'disconnect') peer.drop();
    else if (stop === 'local cancel') link.cancelRequest(51);
    else await peer.send({ type: 'stream.cancel', stream: 1 });
    await result;
    await until(() => gate.waiting === 0);
    assert.equal(peer.wireMessages.filter(m => m.kind === 'bytes').length, 1);
    assert.equal(peer.messages.some(m => m.type === 'stream.end'), false);
    assert.equal(peer.requests.length, 0);
    if (stop === 'removed' || stop === 'local cancel') {
      await until(() => peer.messages.some(m => m.type === 'stream.cancel'));
      assert.equal(peer.messages.filter(m => m.type === 'stream.cancel').length, 1);
      await link.send(JSON.stringify({ type: 'request', id: 52, method: 'sessions.list' }));
      assert.equal(peer.requests[0].method, 'sessions.list');
    }
  });
}

test('file.archive writes each ZIP chunk before the response ends and cancels only its own stream', async t => {
  const { link, rounds } = await fixture(t, () => ({ features: ['bytes'] }));
  const peer = rounds[0];
  const client = new HostSessions('mac', 'Mac', (...args) => link.send(...args), () => {}, id => link.cancelRequest(id));
  link.callbacks.onReceive = raw => client.receive(JSON.parse(raw));
  t.after(() => client.close());
  const seen = [];
  const start = async (stream, cancel) => {
    const req = client.wire.archiveFiles(['docs'], '/proj', 'docs.zip');
    const index = peer.requests.length;
    const finished = client.archive(req, () => true, async bytes => { seen.push([...bytes]); });
    const result = cancel ? assert.rejects(finished, /cancelled/) : finished;
    await until(() => peer.requests.length > index);
    const { id } = peer.requests[index];
    await peer.send({ type: 'response', id, result: { kind: 'granted', archiveName: 'docs.zip', bytes: { $stream: stream } } });
    await peer.sendBytes(stream, Uint8Array.of(stream, 42));
    await until(() => seen.some(bytes => bytes[0] === stream));
    if (cancel) {
      client.cancelRequest(req.id);
      await until(() => peer.messages.some(m => m.type === 'stream.cancel' && m.stream === stream));
    }
    await peer.send({ type: 'stream.end', stream });
    return result;
  };
  await start(2, true);
  const response = await start(4, false);
  assert.deepEqual(seen, [[2, 42], [4, 42]]);
  assert.deepEqual(response.result, { kind: 'granted', archiveName: 'docs.zip' });
});

async function cameraDraft(t) {
  const released = [];
  const uri = 'file:///camera/image.jpg';
  const f = await linkedApp(t, {
    pickAttachments: async () => [uri],
    isImageAttachment: () => true,
    prepareAttachment: async () => ({ mimeType: 'image/jpeg', bytes: new Uint8Array(MAX_CHANNEL_BYTES + 1) }),
    releaseCameraCapture: async value => { released.push(value); },
  });
  f.connection.carriesBytes = true;
  const draft = f.store.makeAttachmentDraft('h1', [], () => {});
  const add = () => f.store.pickDraftFiles(draft, 'camera', {}, 'en', () => true);
  const result = { id: 'taken', name: 'Image 1', type: 'image/jpeg' };
  return { ...f, draft, add, released, result };
}

for (const change of ['lock', 'background']) {
  test('an ordinary camera draft finishes its active upload on ' + change, async t => {
    const { store, peer, draft, add, securityLock, released, result } = await cameraDraft(t);
    const frames = [];
    peer.onMessage = frame => {
      const m = frame.value;
      frames.push(m?.method ?? m?.type ?? frame.kind);
      if (frame.kind === 'bytes' && !frames.slice(0, -1).includes('bytes')) {
        if (change === 'lock') {
          securityLock.isLocked = true;
          securityLock.lockCount++;
        } else store.foreground = false;
      }
      if (m?.method === 'attachments.add') return peer.send({ type: 'response', id: m.id, result });
    };
    await add();
    assert.deepEqual(frames.filter(s => s !== 'ack'), ['stream.open', 'bytes', 'bytes', 'stream.end', 'attachments.add']);
    assert.deepEqual(released, []);
    assert.equal(draft.ready, true);
    assert.equal(draft.records()[0].id, 'taken');
  });
}

test('a paired direct computer accepts session changes from a signed-out phone', async t => {
  const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
  const { store, peer, client, link, securityLock } = await linkedApp(t, { accountSession }, 'computer-account');
  assert.equal(peer.hello.account, undefined);
  assert.equal(store.savedHosts.get('h1').account, 'computer-account');
  peer.onMessage = ({ value }) => {
    if (value?.type === 'request') return peer.send({ type: 'response', id: value.id,
      result: value.method === 'sessions.list' ? [] : null });
  };
  await client.call(client.wire.listSessions());
  assert.equal(await store.pinSession('h1/work', true), true);
  assert.equal(await store.renameSession('h1/work', 'Build'), true);
  assert.deepEqual(peer.requests.map(r => r.method), ['sessions.list', 'sessions.pin', 'sessions.rename']);
  const held = Promise.withResolvers();
  t.after(held.resolve);
  peer.blockWrites = held.promise;
  link.connection.sendPing();
  const queued = store.renameSession('h1/work', 'Draft');
  await until(() => link.connection.channel.normalQueue.length === 1);
  accountSession.sessionGeneration++;
  held.resolve();
  assert.equal(await queued, false);
  securityLock.isLocked = true;
  assert.equal(await store.pinSession('h1/work', false), false);
  securityLock.isLocked = false;
  accountSession.state = { status: 'signedIn', reading: { account: { id: 'other' } } };
  assert.equal(await store.pinSession('h1/work', false), false);
  assert.equal(peer.requests.length, 3);
});

test('a queued camera cleanup follows an unlock that precedes the local refusal', async t => {
  const { store, peer, draft, add, securityLock, connection, result, link } = await cameraDraft(t);
  connection.setDesktopLocked = () => {};
  peer.onMessage = ({ value }) => {
    if (value?.type === 'request') return peer.send({ type: 'response', id: value.id,
      result: value.method === 'attachments.add' ? result : null });
  };
  await add();
  const held = Promise.withResolvers();
  t.after(held.resolve);
  peer.blockWrites = held.promise;
  link.connection.sendPing();
  draft.remove(draft.items[0].key);
  await until(() => link.connection.channel.normalQueue.length === 1);
  securityLock.isLocked = true;
  securityLock.lockCount++;
  store.setDesktopLocked(true);
  securityLock.isLocked = false;
  store.setDesktopLocked(false);
  held.resolve();
  await until(() => peer.requests.length === 2);
  assert.deepEqual(peer.requests.map(r => r.method), ['attachments.add', 'attachments.remove']);
  assert.equal(peer.requests[1].params.id, result.id);
});

for (const resume of ['unlock', 'foreground', 'different pairing', 'different account']) {
  test('a removed camera attachment is released on the original computer after ' + resume, async t => {
    const { store, peer, draft, add, securityLock, connection, result } = await cameraDraft(t);
    connection.setDesktopLocked = () => {};
    connection.setForeground = () => {};
    store.refreshDevices = async () => {};
    store.readChangingLists = () => {};
    store.loadHostList = async () => {};
    store.scheduleNotificationSync = () => {};
    store.pruneExpiredPairingRequests = () => {};
    const upload = add();
    await until(() => peer.requests.length === 1);
    assert.equal(peer.requests[0].method, 'attachments.add');
    draft.remove(draft.items[0].key);
    securityLock.isLocked = true;
    securityLock.lockCount++;
    store.setDesktopLocked(true);
    await peer.send({ type: 'response', id: peer.requests[0].id, result });
    await upload;
    await delay(0);
    assert.equal(draft.items.length, 0);
    assert.equal(peer.requests.length, 1);
    if (resume === 'different pairing') store.hostPairingKey = () => 'replacement';
    if (resume === 'different account') store.savedHosts.get('h1').account = 'other';
    if (resume === 'foreground') store.foreground = false;
    securityLock.isLocked = false;
    store.setDesktopLocked(false);
    if (resume === 'foreground') {
      await delay(0);
      assert.equal(peer.requests.length, 1);
      store.setForeground(true);
    }
    store.setDesktopLocked(false);
    if (!resume.startsWith('different')) {
      await until(() => peer.requests.length === 2);
      assert.equal(peer.requests[1].method, 'attachments.remove');
      assert.equal(peer.requests[1].params.id, result.id);
      await peer.send({ type: 'response', id: peer.requests[1].id, result: null });
    }
    await delay(0);
    assert.equal(peer.requests.length, resume.startsWith('different') ? 1 : 2);
  });
}

test('the terminal grid follows the latest layout on unlock with the same connection', async t => {
  const { store, peer, securityLock, connection } = await linkedApp(t, { buildTerminalsResizeParams });
  connection.setDesktopLocked = () => {};
  store.terminalAttach = async () => '';
  let timer;
  const { TerminalPage } = load('pages/TerminalPage.ets', {
    TerminalOutput, Vt100Emulator, setTimeout(fn) { timer = fn; return 1; }, clearTimeout() { timer = undefined; },
  });
  const page = Object.assign(new TerminalPage.struct(), {
    store, hostId: 'h1', terminalId: 'term', locked: false, canvasWidthVp: 312, canvasHeightVp: 342,
  });
  page.aboutToAppear();
  t.after(() => page.aboutToDisappear());
  await until(() => peer.requests.length === 1);
  await peer.send({ type: 'response', id: peer.requests[0].id, result: null });
  await until(() => page.sentCols === 40);
  page.canvasWidthVp = 608;
  page.scheduleResize(false);
  securityLock.isLocked = true;
  securityLock.lockCount++;
  store.setDesktopLocked(true);
  timer();
  await delay(0);
  assert.equal(peer.requests.length, 1);
  assert.equal(page.sentCols, 40);
  securityLock.isLocked = false;
  store.setDesktopLocked(false);
  await until(() => peer.requests.length === 2);
  assert.deepEqual(peer.requests.map(r => [r.method, r.params.id, r.params.cols, r.params.rows]),
    [['terminals.resize', 'term', 40, 20], ['terminals.resize', 'term', 80, 20]]);
  assert.equal(page.sentCols, 40);
  await peer.send({ type: 'response', id: peer.requests[1].id, result: null });
  await until(() => page.sentCols === 80);
  page.scheduleResize(true);
  await delay(0);
  assert.equal(peer.requests.length, 2);
});

async function uploadRoute(t, group, protocol = 4, features = ['bytes']) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const { RELAY_URL } = await import('../main/ets/index.ts');
  const peers = group === 'p2p-capable direct' ? peerSystem() : undefined;
  if (peers) features = features.concat(peerWelcome().features);
  let read = 0;
  const f = await fixture(t, round => ({
    protocol, features, ...(round > 1 ? { resumed: { request: read } } : {}),
  }), { uploadNow: Date.now.bind(Date), getRelayGroup: () => group === 'own' ? 'official' : group }, peers);
  if (!peers && group !== 'direct') {
    const target = f.link.makeConnection();
    const origin = group === 'main' ? RELAY_URL : 'https://relay.invalid';
    await target.prepare(f.host, f.key, [{
      key: 'relay ' + origin, kind: 'relay', origin, sendsToken: group !== 'own', delay: 0,
      dial: f.dialer.dialDirect,
    }]);
    assert.equal(await f.link.move(f.link.connection, target, false), true);
  }
  const peer = f.rounds.at(-1);
  if (protocol >= 3) await until(() => peer.began);
  return { ...f, peer, resumeAfter: id => { read = id; }, chunks: () => peer.wireMessages.filter(m => m.kind === 'bytes') };
}

for (const [group, protocol] of [
  ['direct', 4], ['p2p-capable direct', 4], ['main', 4], ['official', 4], ['community', 2],
]) {
  test('unpaced upload frames on ' + group + ' protocol ' + protocol, async t => {
    const { link, peer } = await uploadRoute(t, group, protocol);
    const bytes = new Uint8Array(MAX_CHANNEL_BYTES + 1).fill(9);
    const done = link.send(attachment(8), bytes);
    await until(() => peer.requests.length === 1);
    assert.deepEqual(peer.wireMessages.slice(1), [
      { kind: 'json', value: { type: 'stream.open', stream: 1, size: bytes.length } },
      { kind: 'bytes', stream: 1, data: bytes.slice(0, MAX_CHANNEL_BYTES) },
      { kind: 'bytes', stream: 1, data: bytes.slice(MAX_CHANNEL_BYTES) },
      { kind: 'json', value: { type: 'stream.end', stream: 1 } },
      { kind: 'json', value: JSON.parse(attachment(1, { name: 'image.png', mimeType: 'image/png', bytes: { $stream: 1 } })) },
    ]);
    await peer.send({ type: 'response', id: 1, result: {} });
    await done;
  });
}

for (const group of ['community', 'own', undefined]) {
  test('a short request passes a paced upload on ' + (group ?? 'an unknown relay'), async t => {
    const { link, peer, chunks } = await uploadRoute(t, group, 3);
    const bytes = new Uint8Array(9000).fill(7);
    const sending = link.send(attachment(10), bytes);
    sending.catch(() => {});
    await until(() => chunks().length > 0);
    assert.equal(chunks()[0].data.length, 8185);
    const short = link.send(JSON.stringify({ type: 'request', id: 11, method: 'sessions.list' }));
    await until(() => peer.requests.length === 1);
    assert.equal(peer.requests[0].method, 'sessions.list');
    assert.ok(!peer.messages.some(m => m.type === 'stream.end'));
    await peer.send({ type: 'response', id: peer.requests[0].id, result: [] });
    await short;
    t.mock.timers.tick(34);
    await until(() => peer.requests.length === 2);
    assert.deepEqual(Buffer.concat(chunks().map(m => m.data)), Buffer.from(bytes));
    assert.ok(peer.requests[1].id > peer.requests[0].id);
    await peer.send({ type: 'response', id: peer.requests[1].id, result: {} });
    await sending;
  });
}

test('two streams share one turn and cancellation wakes the other sender', async t => {
  const { link, peer, chunks } = await uploadRoute(t, 'community');
  const first = assert.rejects(link.send(attachment(20), new Uint8Array(30000)), /cancelled/);
  await until(() => chunks().length === 1);
  const second = link.send(attachment(21), Uint8Array.of(1, 2, 3));
  await until(() => peer.messages.some(m => m.type === 'stream.open' && m.stream === 3));
  assert.deepEqual(chunks().map(m => m.stream), [1]);
  link.cancelRequest(20);
  await first;
  await until(() => peer.messages.some(m => m.type === 'stream.cancel' && m.stream === 1));
  t.mock.timers.tick(34);
  await until(() => peer.requests.length === 1);
  assert.deepEqual(chunks().map(m => [m.stream, m.data.length]), [[1, 8185], [3, 3]]);
  assert.deepEqual(peer.messages.filter(m => m.type === 'stream.end').map(m => m.stream), [3]);
  await peer.send({ type: 'response', id: peer.requests[0].id, result: {} });
  await second;
});

test('a seventh upload waits for a reply and a slow reply only holds capacity for 30 seconds', async t => {
  const { link, peer } = await uploadRoute(t, 'own');
  link.setForeground(false);
  const pending = Array.from({ length: 8 }, (_, i) => link.send(attachment(i + 1), new Uint8Array()));
  await until(() => peer.requests.length >= 6 && !link.connection.uploads.sending);
  assert.equal(peer.requests.length, 6);
  const opens = () => peer.messages.filter(m => m.type === 'stream.open').map(m => m.stream);
  assert.deepEqual(opens(), [1, 3, 5, 7, 9, 11]);
  await peer.send({ type: 'response', id: peer.requests[0].id, result: {} });
  await until(() => peer.requests.length === 7);
  t.mock.timers.tick(29999);
  assert.equal(opens().length, 7);
  t.mock.timers.tick(1);
  await until(() => peer.requests.length === 8);
  assert.deepEqual(opens(), [1, 3, 5, 7, 9, 11, 13, 15]);
  for (const request of peer.requests.slice(1)) await peer.send({ type: 'response', id: request.id, result: {} });
  await Promise.all(pending);
});

for (const action of ['drop', 'move', 'standby']) {
  test('resume a paced upload overtaken by a read request after ' + action, async t => {
    const f = await uploadRoute(t, 'community');
    const { link, peer, chunks } = f;
    const from = link.connection;
    const bytes = Uint8Array.from({ length: MAX_CHANNEL_BYTES }, (_, i) => i % 251);
    const upload = link.send(attachment(21), bytes);
    await until(() => chunks().length === 1);
    const short = link.send(JSON.stringify({ type: 'request', id: 22, method: 'sessions.list' }));
    await until(() => peer.requests.length === 1);
    const read = peer.requests[0].id;
    f.resumeAfter(read);
    if (action === 'drop') peer.drop();
    else {
      const target = link.makeConnection();
      await target.prepare(f.host, f.key, from.routes(f.host, false).filter(r => r.kind === 'direct'));
      if (action === 'standby') {
        await target.connectPrepared({ resume: from.resumeCursor, standby: 'join' });
        assert.ok(target.isStandby);
        link.standby = target;
        peer.drop();
      } else {
        assert.equal(await link.move(from, target, false), true);
      }
    }
    await until(() => f.rounds[2]?.requests.length === 1);
    t.mock.timers.tick(100);
    const next = f.rounds[2];
    assert.equal(chunks().length, 1);
    assert.equal(peer.messages.some(m => m.type === 'stream.end'), false);
    assert.deepEqual(next.requests.map(m => m.params.source.bytes), [{ $stream: 3 }]);
    assert.deepEqual(next.wireMessages.filter(m => m.kind === 'bytes'), [{ kind: 'bytes', stream: 3, data: bytes }]);
    await next.send({ type: 'response', id: read, result: [] });
    await next.send({ type: 'response', id: next.requests[0].id, result: {} });
    await Promise.all([short, upload]);
    assert.deepEqual(f.received.map(m => m.id), [22, 21]);
  });
}

test('path, padded and upload pongs keep separate timing on the same connection', async t => {
  const { link, peer, chunks } = await uploadRoute(t, 'own');
  peer.manualPongs = true;
  const connection = link.connection;
  const path = t.mock.method(connection.pings, 'pong');
  const held = t.mock.method(connection.pings, 'hold');
  const upload = assert.rejects(link.send(attachment(31), new Uint8Array(100000)), /cancelled/);
  await until(() => chunks().length === 1);
  const pace = t.mock.method(connection.uploads.pace.current, 'answered');
  await peer.send({ type: 'pong', pad: 'late trial' });
  await peer.send({ type: 'pong' }); // The unanswered ping at welcome.
  await until(() => path.mock.callCount() === 1);
  assert.equal(pace.mock.callCount(), 0);
  await connection.ping(5000, null, false);
  await peer.send({ type: 'pong', behind: 3000 }); // Upload probe.
  await until(() => pace.mock.callCount() === 1);
  assert.equal(path.mock.callCount(), 1);
  assert.equal(held.mock.callCount(), 1);
  await peer.send({ type: 'pong' }); // Heartbeat.
  await until(() => pace.mock.callCount() === 2);
  assert.equal(path.mock.callCount(), 2);
  link.cancelRequest(31);
  await upload;
});

test('a paused share cannot open its stream after a later file', async t => {
  const { link, peer } = await uploadRoute(t, 'own');
  const gate = shareUploadGate();
  gate.held = true;
  const share = link.send(attachment(61), new Uint8Array(), undefined, () => true, 'noReplay', gate);
  await until(() => gate.waiting);
  const file = link.send(attachment(62), new Uint8Array());
  const short = link.send(JSON.stringify({ type: 'request', id: 63, method: 'sessions.list' }));
  await until(() => peer.requests.some(r => r.method === 'sessions.list'));
  gate.resume();
  await until(() => peer.requests.length === 3);
  assert.deepEqual(peer.messages.filter(m => m.type === 'stream.open').map(m => m.stream), [1, 3]);
  for (const request of peer.requests) await peer.send({ type: 'response', id: request.id, result: {} });
  await Promise.all([share, file, short]);
});

test('a failed move resumes the same upload without writing during the move', async t => {
  const { link, peer, chunks } = await uploadRoute(t, 'own');
  const bytes = new Uint8Array(9000).fill(11);
  const sending = link.send(attachment(70), bytes);
  await until(() => chunks().length === 1);
  const target = link.makeConnection();
  const wait = Promise.withResolvers();
  target.connectPrepared = () => wait.promise;
  const moved = link.move(link.connection, target, false);
  t.mock.timers.tick(100);
  await until(() => link.connection.uploads.streams.get(1)?.wake || chunks().length > 1);
  assert.equal(chunks().length, 1);
  wait.reject(new Error('Could not switch'));
  assert.equal(await moved, false);
  await until(() => peer.requests.length === 1);
  assert.deepEqual(chunks().map(m => m.stream), [1, 1]);
  assert.deepEqual(Buffer.concat(chunks().map(m => m.data)), Buffer.from(bytes));
  await peer.send({ type: 'response', id: peer.requests[0].id, result: {} });
  await sending;
});

test('old pongs cannot time a new upload when the same relay returns from standby', async t => {
  const f = await uploadRoute(t, 'community', 4, ['bytes', 'standby']);
  const { peer, link, chunks } = f;
  const relay = link.connection;
  peer.manualPongs = true;
  const first = assert.rejects(link.send(attachment(1), new Uint8Array(20000)), /cancelled/);
  await until(() => chunks().length === 1);
  link.cancelRequest(1);
  await first;
  const direct = link.makeConnection();
  await direct.prepare(f.host, f.key, relay.routes(f.host, false).filter(r => r.kind === 'direct'));
  assert.equal(await link.move(relay, direct, false), true);
  await peer.send({ type: 'standby' });
  await until(() => relay.isStandby);
  assert.equal(await link.move(direct, relay, true), true);
  const path = t.mock.method(relay.pings, 'pong');
  const second = assert.rejects(link.send(attachment(2), new Uint8Array(20000)), /cancelled/);
  await until(() => chunks().length === 2);
  const pace = t.mock.method(relay.uploads.pace.current, 'answered');
  // Two replies from before standby, then the new handshake check.
  for (let i = 0; i < 3; i++) await peer.send({ type: 'pong' });
  await until(() => path.mock.callCount() === 1);
  assert.equal(pace.mock.callCount(), 0);
  await peer.send({ type: 'pong' });
  await until(() => pace.mock.callCount() === 1);
  assert.equal(path.mock.callCount(), 1);
  link.cancelRequest(2);
  await second;
});

async function slowerUploadRoute(t) {
  const f = await uploadRoute(t, 'community');
  const current = f.link.connection;
  f.link.host.relay = { id: 'a'.repeat(26), urls: [current.origin] };
  assert.ok(f.link.isRelayOriginAllowed(current.origin, f.link.host.relay));
  await f.peer.send({ type: 'pong' });
  await current.pathChecked();
  for (let i = 0; i < 10; i++) f.link.times.sample(current.pathKey, 150);
  return f;
}

function projectFile(link, id) {
  return link.send(JSON.stringify({ type: 'request', id, method: 'files.upload',
    params: { projectPath: '/p', path: 'notes', source: { bytes: null } },
  }), new Uint8Array(9000), undefined, () => true, 'guarded');
}

for (const share of [false, true]) {
  test('automatic comparison preserves a ' + (share ? 'share' : 'project file') + ' upload', async t => {
    const { link, peer, chunks } = await slowerUploadRoute(t);
    const current = link.connection;
    const sent = share
      ? link.send(attachment(42), new Uint8Array(9000), undefined, () => true, 'noReplay', shareUploadGate())
      : projectFile(link, 42);
    sent.catch(() => {});
    await until(() => chunks().length === 1);
    await link.comparePaths(false);
    assert.equal(peer.closed, false);
    assert.equal(link.requests.has(42), true);
    t.mock.timers.tick(34);
    await until(() => peer.requests.length === 1);
    await peer.send({ type: 'response', id: peer.requests[0].id, result: {} });
    await sent;
    await until(() => {
      t.mock.timers.tick(0);
      return link.connection !== current;
    });
  });
}

test('an upload started during a path probe holds the move until cancellation', async t => {
  const { link, peer, chunks, dialer } = await slowerUploadRoute(t);
  const current = link.connection;
  const dial = dialer.dialDirect;
  const pause = Promise.withResolvers();
  t.after(pause.resolve);
  const probe = t.mock.method(dialer, 'dialDirect', async () => {
    await pause.promise;
    return dial();
  });
  const comparing = link.comparePaths(false);
  await until(() => probe.mock.callCount() === 1);
  const sent = assert.rejects(projectFile(link, 42), /offline|cancelled/);
  await until(() => chunks().length === 1);
  pause.resolve();
  await comparing;
  assert.equal(peer.closed, false);
  assert.ok(link.requests.has(42));
  link.cancelRequest(42);
  await sent;
  await until(() => {
    t.mock.timers.tick(0);
    return link.connection !== current;
  });
});

test('a clock correction does not expire a live stream', async t => {
  const { link, peer, chunks } = await uploadRoute(t, 'community');
  await peer.send({ type: 'pong' });
  await until(() => !link.connection.probes.pending.length);
  const done = link.send(attachment(1), new Uint8Array(9000));
  done.catch(() => {});
  await until(() => chunks().length === 1 && !link.connection.probes.pending.length);
  const now = Date.now.bind(Date);
  t.mock.method(Date, 'now', () => now() - 90000);
  t.mock.timers.tick(100);
  await until(() => peer.requests.length === 1);
  assert.deepEqual(chunks().map(m => m.data.length), [8185, 815]);
  await peer.send({ type: 'response', id: peer.requests[0].id, result: {} });
  await done;
});

test('a slow tail write cannot block the next upload', async t => {
  const { link, peer, chunks } = await uploadRoute(t, 'community');
  await peer.send({ type: 'pong' });
  await until(() => !link.connection.probes.pending.length);
  peer.onMessage = wire => {
    if (wire.kind === 'bytes' && wire.data.length === 1) t.mock.timers.tick(500);
  };
  const first = link.send(attachment(1), new Uint8Array(8186));
  await until(() => chunks().length && !link.connection.probes.pending.length);
  t.mock.timers.tick(34);
  await until(() => peer.requests.length === 1);
  await peer.send({ type: 'response', id: peer.requests[0].id, result: {} });
  await first;
  link.setForeground(false);
  const next = link.send(attachment(2), new Uint8Array(9000));
  next.catch(() => {});
  await until(() => chunks().length >= 3);
  t.mock.timers.tick(100);
  await until(() => peer.requests.length === 2);
  await peer.send({ type: 'response', id: peer.requests[1].id, result: {} });
  await next;
});

test('refusing a stream while sealing a byte frame leaves the other upload connected', async t => {
  const { link, peer, chunks } = await uploadRoute(t, 'community');
  const channel = link.connection.channel;
  const write = channel.writeFrame.bind(channel);
  const blocked = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(release.resolve);
  t.mock.method(channel, 'writeFrame', async (flags, payload, canSend) => {
    if ((flags & 3) === 2 && chunks().length === 1) {
      blocked.resolve();
      await release.promise;
    }
    return write(flags, payload, canSend);
  });
  const done = link.send(attachment(15), new Uint8Array(30000));
  await until(() => chunks().length === 1);
  const other = link.send(attachment(16), Uint8Array.of(7));
  other.catch(() => {});
  await until(() => peer.messages.some(m => m.type === 'stream.open' && m.stream === 3));
  t.mock.timers.tick(34);
  await blocked.promise;
  await peer.send({ type: 'stream.cancel', stream: 1, error: { code: 'busy', message: 'busy' } });
  await done;
  release.resolve();
  await until(() => peer.closed || chunks().length > 1);
  assert.equal(peer.closed, false);
  t.mock.timers.tick(100);
  await until(() => peer.requests.length === 1);
  assert.deepEqual(chunks().map(m => m.stream), [1, 1, 3]);
  assert.equal(peer.requests[0].params.source.bytes.$stream, 3);
  await peer.send({ type: 'response', id: peer.requests[0].id, result: {} });
  await other;
});

test('a queued file defers an automatic move until the host refuses it', async t => {
  const { link, peer } = await slowerUploadRoute(t);
  const current = link.connection;
  for (let id = 1; id <= 6; id++) {
    void link.send(attachment(id), new Uint8Array()).catch(() => {});
  }
  await until(() => peer.requests.length === 6);
  const file = projectFile(link, 42);
  file.catch(() => {});
  await link.comparePaths(false);
  assert.equal(peer.closed, false);
  assert.equal(link.requests.get(42).sentOn, null);
  await peer.send({ type: 'response', id: peer.requests[0].id, result: {} });
  await until(() => peer.messages.some(m => m.type === 'stream.open' && m.stream === 13));
  await peer.send({ type: 'stream.cancel', stream: 13, error: { code: 'busy', message: 'busy' } });
  await file;
  await until(() => {
    t.mock.timers.tick(0);
    return link.connection !== current;
  });
});

test('a replayable draft does not delay automatic path selection', async t => {
  const { link, peer, chunks, rounds } = await slowerUploadRoute(t);
  const sending = link.send(attachment(42), new Uint8Array(9000));
  await until(() => chunks().length === 1);
  await link.comparePaths(false);
  assert.ok(peer.closed);
  const next = rounds.at(-1);
  await until(() => next.requests.length === 1);
  assert.equal(next.requests[0].params.source.bytes.$stream, 3);
  await next.send({ type: 'response', id: next.requests[0].id, result: {} });
  await sending;
});

test('a project share import pauses between upload chunks on lock and resumes the same upload on the rebuilt sheet', async t => {
  const payload = kit.normalizeIncomingShareRecords('share-pdf', 1, [
    { uri: 'file:///staged/spec.pdf', title: 'spec.pdf', utd: 'com.adobe.pdf', mimeType: 'application/pdf' },
  ]);
  let record = { owner: 'first', payload, note: '', newSession: true, hostId: '', projectPath: '' };
  const routes = [];
  const pdfBytes = Uint8Array.from({ length: MAX_CHANNEL_BYTES + 17 }, (_, i) => i % 251);
  const { store, peer, connection, securityLock } = await linkedApp(t, {
    shareOwner: () => 'first',
    pendingShares: () => [record],
    savePendingShare: (next) => { record = next; return true; },
    prepareSharedFile: async () => ({ bytes: pdfBytes, mimeType: 'application/pdf', thumb: null }),
  });
  connection.carriesBytes = true;
  connection.setDesktopLocked = () => {};
  store.refreshDevices = async () => {};
  store.readChangingLists = () => {};
  store.loadHostList = async () => {};
  store.scheduleNotificationSync = () => {};
  store.pruneExpiredPairingRequests = () => {};
  store.hostAgentsByHost = { h1: [{ id: 'pi' }] };
  store.refreshHostAgents = async () => {};

  const { SystemShareSheet } = load('components/SystemShareSheet.ets', {
    ...kit, personalAgentCopy, scaledFont: size => size,
  });
  const mountSheet = () => open(SystemShareSheet, {
    store, palette: {}, lang: 'en', payload,
    saved: () => record, save: (next) => { record = next; return true; },
    onNewSession: (...args) => routes.push(args),
  });
  const firstSheet = mountSheet();
  let lockedAtChunk = false;
  let uploadsSeen = 0;
  peer.onMessage = frame => {
    if (frame.kind === 'bytes' && !lockedAtChunk) {
      lockedAtChunk = true;
      securityLock.isLocked = true;
      securityLock.lockCount++;
      store.setDesktopLocked(true);
      firstSheet.aboutToDisappear();
      return;
    }
    const req = frame.value;
    if (req?.type !== 'request') return;
    if (req.method === 'projects.list') {
      return peer.send({ type: 'response', id: req.id, result: [{ name: 'Repo', path: '/p' }] });
    }
    if (req.method === 'attachments.add') {
      uploadsSeen++;
      return peer.send({
        type: 'response', id: req.id,
        result: { id: 'up-pdf-1', type: 'file', name: 'spec.pdf', mimeType: 'application/pdf' },
      });
    }
  };

  await firstSheet.loadProjects('h1');
  firstSheet.pickProject('/p');
  const pending = firstSheet.submitSaveDraft();
  await until(() => lockedAtChunk);
  await delay(10);
  // While locked: stream stopped after chunk 1, no attachments.add sent, nothing written to draft.
  assert.equal(peer.wireMessages.filter(m => m.kind === 'bytes').length, 1);
  assert.equal(uploadsSeen, 0);
  assert.equal(store.hasSharedDraft('share-pdf'), false);
  assert.deepEqual(routes, []);

  // Rebuilt sheet mounts on unlock and takes over the in-flight submission without re-uploading.
  const rebuiltSheet = mountSheet();
  assert.equal(rebuiltSheet.submitting, true);
  securityLock.isLocked = false;
  store.setDesktopLocked(false);
  await pending;

  const chunks = peer.wireMessages.filter(m => m.kind === 'bytes');
  assert.deepEqual(chunks.map(m => m.stream), [1, 1]);
  assert.deepEqual(Buffer.concat(chunks.map(m => m.data)), Buffer.from(pdfBytes));
  assert.equal(uploadsSeen, 1);
  assert.equal(rebuiltSheet.submitting, false);
  assert.equal(store.hasSharedDraft('share-pdf'), true);
  assert.deepEqual(routes, [['h1', '/p', 'share-pdf']]);
  assert.equal(store.sharedDraftForDiscard('share-pdf').attachments[0].id, 'up-pdf-1');
});

async function groupProbe(t, overrides = {}) {
  const f = await linkedApp(t, overrides);
  const { store, link, connection, peer } = f;
  Object.defineProperties(connection, {
    connectionGeneration: { get: () => link.connectionGeneration },
    welcomeGeneration: { configurable: true, get: () => link.welcomeGeneration },
  });
  delete store.receiveUpdate;
  for (const name of ['refreshBotTargets', 'refreshBotGroups', 'refreshHostBotMeta', 'loadBotAvatar',
    'loadBotAvatars', 'flushOfflineBotShares']) store[name] = async () => {};
  const channel = { channelKey: 'tg', chatId: 'room' };
  const bot = { id: 'b1', name: 'Helper', handle: 'helper', agentId: 'codex', createdAt: 1, updatedAt: 1,
    chats: [{ id: 'active', kind: 'channel', sessionId: 's', channel },
      { id: 'empty', kind: 'channel', channel: { ...channel, chatId: 'new' } },
      { id: 'main', kind: 'main', sessionId: 'one' }] };
  store.findSession = id => ({ id, hostId: 'h1', origin: 'bot_main', bot: { botId: 'b1' } });
  store.getThread = () => ({ status: 'idle' });
  store.isLive = () => true;
  const wait = async method => {
    await until(() => peer.requests.some(req => req.method === method));
    return peer.requests.find(req => req.method === method);
  };
  const reply = (req, result) => peer.send({ type: 'response', id: req.id, result });
  const probe = async () => {
    const before = link.connectionGeneration;
    const welcome = link.welcomeGeneration;
    const start = peer.messages.length;
    link.networkChanged(false);
    await until(() => peer.messages.slice(start).some(m => m.type === 'ping'));
    await peer.send({ type: 'ping' });
    await until(() => peer.messages.slice(start).some(m => m.type === 'pong'));
    assert.ok(link.connectionGeneration > before);
    assert.equal(link.welcomeGeneration, welcome);
    assert.equal(f.connections.length, 1);
  };
  const read = async during => {
    const pending = store.refreshBots('h1');
    const req = await wait('bots.list');
    if (during) await probe();
    await reply(req, { bots: [bot], requests: [], channels: [] });
    await pending;
  };
  return { ...f, bot, wait, reply, probe, read };
}

test('successful network probe without a second welcome keeps group and direct sends available', async t => {
  const { store, bot, probe, read, wait, reply, peer } = await groupProbe(t);
  await read(false);
  assert.equal(store.hasCurrentBotList('h1'), true);
  assert.equal(store.canSend('h1/s'), true);
  await probe();
  assert.equal(store.canSend('h1/one'), true);
  assert.equal(store.canSend('h1/s'), true);
  assert.equal(store.hasCurrentBotList('h1'), true);
  const first = store.sendBotChat('h1', 'b1', 'empty', 'Go');
  const send = await wait('bots.sendChat');
  assert.equal(send.params.chatId, 'empty');
  await reply(send, { bot, sessionId: 'created' });
  assert.equal((await first).sessionId, 'created');
  assert.equal(peer.requests.filter(req => req.method === 'bots.list').length, 1);
  assert.equal(peer.requests.filter(req => req.method === 'bots.sendChat').length, 1);
});

test('a successful probe during a Bot list read keeps its result and ready state', async t => {
  const { store, read } = await groupProbe(t);
  await read(true);
  assert.equal(store.hasCurrentBotList('h1'), true);
  assert.equal(store.homeListReads['h1/bots'], 'ready');
});

test('a successful probe keeps a clock sample and accepts a pending calibration', async t => {
  const { store, client, wait, probe, reply } = await groupProbe(t);
  store.takeHostClock('h1', Date.now() + 7200000);
  const read = client.call(client.wire.readClock('s'));
  const req = await wait('sessions.snapshot');
  await probe();
  const live = store.hostClockNow('h1');
  await reply(req, { hostNow: Date.now() - 7200000 });
  await read;
  assert.ok(live > Date.now() + 7100000);
  assert.ok(store.hostClockNow('h1') < Date.now() - 7100000);
});

test('a late group send receipt after a new welcome cannot rewrite the current Bot', async t => {
  const { store, bot, read, wait, reply, connection, link } = await groupProbe(t);
  await read(false);
  const first = store.sendBotChat('h1', 'b1', 'empty', 'Go');
  const send = await wait('bots.sendChat');
  Object.defineProperty(connection, 'welcomeGeneration', { value: link.welcomeGeneration + 1 });
  store.bots = [parseBotView({ ...bot, name: 'new' }, 'h1')];
  await reply(send, { bot, sessionId: 'created' });
  assert.equal((await first).sessionId, 'created');
  assert.equal(store.bots[0].name, 'new');
  assert.equal(store.hasCurrentBotList('h1'), false);
});

test('a shared welcome number cannot carry Bot permissions or clock samples across accounts or clients', async t => {
  const { store, client, read } = await groupProbe(t);
  await read(false);
  store.takeHostClock('h1', Date.now() + 7200000);
  const check = () => {
    assert.equal(store.hasCurrentBotList('h1'), false);
    assert.equal(store.canSend('h1/s'), false);
    assert.equal(store.canSend('h1/one'), true);
    assert.ok(Math.abs(store.hostClockNow('h1') - Date.now()) < 1000);
  };
  store.clients.set('h1', new HostSessions('h1', 'Other', async () => {}, () => {}));
  check();
  store.clients.get('h1').close();
  store.clients.set('h1', client);
  store.accountConnectionEpoch++;
  check();
});

async function retainedGroup(t) {
  const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 0 };
  const f = await groupProbe(t, { accountSession, relayRegions: { accountChanged() {} } });
  const { store, peer, link, connection, bot, reply } = f;
  connection.accountChanged = () => link.accountChanged();
  store.botShareQueue = () => ({ accountChanged() {} });
  store.closePairingSheet = store.refreshDevices = () => {};
  const calls = method => peer.requests.filter(req => req.method === method);
  const change = id => {
    accountSession.sessionGeneration++;
    accountSession.state = id ? { status: 'signedIn', reading: { account: { id } } } : { status: 'signedOut' };
    store.accountChanged();
  };
  const finish = async (n, name) => {
    await until(() => calls('bots.list').length >= n);
    await reply(calls('bots.list')[n - 1], { bots: [{ ...bot, name }], requests: [], channels: [] });
    await until(() => store.homeListReads['h1/bots'] === 'ready');
    assert.equal(store.hasCurrentBotList('h1'), true);
    assert.equal(store.bots[0].name, name);
  };
  return { ...f, calls, change, finish };
}

test('retained direct groups reload once on sign-in, sign-out and a different account', async t => {
  const { store, read, change, finish, calls, reply, link, probe } = await retainedGroup(t);
  await read(false);
  const welcome = link.welcomeGeneration;
  let n = 1;
  for (const account of ['A', undefined, 'B']) {
    change(account);
    n++;
    assert.equal(store.homeListReads['h1/bots'], 'reading');
    assert.equal(store.canSend('h1/s'), false);
    store.accountChanged();
    await finish(n, account ?? 'signed out');
    assert.equal(store.canSend('h1/s'), true);
    const first = store.sendBotChat('h1', 'b1', 'empty', 'Check');
    await until(() => calls('bots.sendChat').length === n - 1);
    await reply(calls('bots.sendChat').at(-1), { sessionId: 'created', bot: store.bots[0] });
    assert.equal((await first).sessionId, 'created');
    assert.equal(link.welcomeGeneration, welcome);
    assert.equal(calls('bots.list').length, n);
  }
  await probe();
  assert.equal(calls('bots.list').length, 4);
  assert.equal(store.canSend('h1/s'), true);
});

test('retained direct groups replace an unfinished first list when signing in', async t => {
  const { store, calls, change, finish, reply, bot } = await retainedGroup(t);
  const original = store.refreshBots('h1');
  await until(() => calls('bots.list').length === 1);
  change('A');
  await until(() => calls('bots.list').length === 2);
  await reply(calls('bots.list')[0], { bots: [bot], requests: [], channels: [] });
  await original;
  assert.equal(store.hasCurrentBotList('h1'), false);
  assert.equal(store.homeListReads['h1/bots'], 'reading');
  assert.equal(calls('bots.list').length, 2);
  await finish(2, 'current');
  assert.equal(store.canSend('h1/s'), true);
});

test('retained direct groups expose a failed reload and skip another account’s computer', async t => {
  const { store, read, change, calls, peer, finish } = await retainedGroup(t);
  await read(false);
  change('A');
  assert.equal(store.homeListReads['h1/bots'], 'reading');
  await until(() => calls('bots.list').length === 2);
  await peer.send({ type: 'error', id: calls('bots.list')[1].id, error: { code: 'busy', message: 'Retry' } });
  await until(() => store.homeListReads['h1/bots'] === 'failed');
  assert.equal(store.canSend('h1/s'), false);
  const retry = store.refreshBots('h1');
  await finish(3, 'retry');
  await retry;
  assert.equal(store.canSend('h1/s'), true);
  store.savedHosts.get('h1').account = 'A';
  change('B');
  await delay(5);
  assert.equal(calls('bots.list').length, 3);
});
