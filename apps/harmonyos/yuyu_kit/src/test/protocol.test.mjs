// End-to-end protocol verification for @yuyu/kit against Kettu's 4 shared test vector suites.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';

import {
  keepDeviceLocalState,
  bytesEqual,
  connectSocketPath,
  currentCryptoPrimitives,
  decodeBase64Url,
  decodeHex,
  decodePairing,
  decodeSealedEnvelope,
  DUAL_RELAY_PAIRING_VERSION,
  encodeBase64Url,
  encodeHex,
  encodePairing,
  EncryptedChannel,
  HostConnection,
  groupInboxSessions,
  groupPairCode,
  isShortPairingCode,
  linkPairingCode,
  NoiseHandshake,
  normalizeShortPairingCode,
  openPush,
  pairCode,
  pairingLink,
  parseDeviceToRelay,
  parseHostToRelay,
  parsePairingLink,
  parseHostWelcome,
  parsePushRequest,
  parseRelayHosts,
  parseRelayInfo,
  parseRelayToHost,
  pushRequestText,
  pushTag,
  redeemShortPairingCode,
  relayHostId,
  relayList,
  relaySocketUrl,
  trustedRelay,
  relayRefusal,
  sealPushBytes,
  signInText,
  signRelayChallenge,
  codeLanguageFromFence,
  codeLanguageFromPath,
  tokenizeCodeLine,
  utf8Decode,
  utf8Encode,
  verifyRelaySignature,
} from '../main/ets/index.ts';

test('Harmony relay delivers the first binary frame and close after joining', async () => {
  const listeners = new Map();
  const ws = {
    on(event, handler) { listeners.set(event, handler); },
    async connect() { return true; },
  };
  const source = readFileSync(new URL('../main/ets/transport/HarmonyTransport.ets', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const createDialer = new Function('webSocket', 'relaySocketUrl', 'connectSocketPath',
    stripTypeScriptTypes(source) + '\nreturn new HarmonyTransportDialer();');
  const dialer = createDialer({ createWebSocket: () => ws }, relaySocketUrl, connectSocketPath);
  const joining = dialer.dialRelay('https://relay.example', 'test-host', null);
  listeners.get('message')(null, '{"type":"joined"}');
  listeners.get('message')(null, Uint8Array.of(42).buffer);
  const transport = await joining;
  const frames = [];
  const closures = [];
  transport.onFrame(frame => frames.push(...frame));
  transport.onClose(code => closures.push(code));
  listeners.get('message')(null, Uint8Array.of(43).buffer);
  listeners.get('close')(null, { code: 1001 });
  assert.deepEqual(frames, [42, 43]);
  assert.deepEqual(closures, [1001]);
});

async function liveHostFixture({
  pairing = true, route = 'direct', rejectHello = false, relayUrl = 'https://yuyu-code-relay.anzhiyu.com',
  welcomeFields = {}, onRequest,
} = {}) {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const secret = crypto.randomBytes(32);
  const handshake = await NoiseHandshake.create({
    role: 'responder', pattern: pairing ? 'IKpsk1' : 'IK', staticKey: hostKey,
    ...(pairing ? { psk: secret } : {}),
  });
  const messages = [];
  const received = [];
  const disconnected = [];
  const tokens = [];
  let frameHandler;
  let hostChannel;
  let verification;
  let tokenCalls = 0;
  let closed = false;
  let verifiedResolve;
  const verified = new Promise(resolve => { verifiedResolve = resolve; });
  let messageResolve;
  const messageReceived = new Promise(resolve => { messageResolve = resolve; });
  let acknowledgedResolve;
  const acknowledged = new Promise(resolve => { acknowledgedResolve = resolve; });
  const transport = {
    onFrame(handler) { frameHandler = handler; },
    onClose() {},
    close() { closed = true; },
    async send(frame) {
      if (!handshake.finished) {
        await handshake.readMessage(frame);
        const reply = await handshake.writeMessage();
        hostChannel = new EncryptedChannel(await handshake.split(), {
          write(bytes) { frameHandler(bytes); },
          message(message) {
            messages.push(message.value);
            if (message.value.type === 'request') onRequest?.(message.value);
            if (message.value.type === 'ack') acknowledgedResolve();
          },
          end(error) { throw error; },
        });
        frameHandler(reply);
      } else {
        await hostChannel.receive(frame);
        if (messages.at(-1)?.type === 'hello') {
          const welcome = rejectHello ? { type: 'closing', reason: 'rejected' } : {
            type: 'welcome', protocol: 4,
            host: { name: 'Test desktop', platform: 'linux', version: '1.0.0' },
            device: { id: 'device-1', name: 'Phone' }, role: 'owner', terminal: false,
            features: [], addresses: [], ...welcomeFields,
          };
          await hostChannel.send({ kind: 'json', value: welcome });
        }
      }
    },
  };
  const dialer = {
    async dialDirect() {
      if (route !== 'direct') throw new Error('LAN unavailable');
      return transport;
    },
    async dialRelay(url, id, token, onDrain, expectedPin) { tokens.push({ url, id, token, expectedPin }); return transport; },
  };
  const connection = new HostConnection(dialer, {
    appVersion: '1.0.0', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    async getRelayToken() { tokenCalls++; return 'account-token'; },
  }, {
    onReceive(json) { received.push(JSON.parse(json)); messageResolve(); },
    onDisconnect(error) { disconnected.push(error); },
    onVerificationCode(code) { verification = code; verifiedResolve(); },
  });
  const payload = {
    version: 2, hostKey: hostKey.publicKey, secret,
    addresses: [{ host: '127.0.0.1', port: 12345 }],
    relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [relayUrl] },
  };
  return {
    connection, payload, deviceKey, messages, received, disconnected, tokens, handshake, dialer,
    verified, messageReceived, acknowledged,
    verification: () => verification, tokenCalls: () => tokenCalls, closed: () => closed,
    send: (value) => hostChannel.send({ kind: 'json', value }),
  };
}

const daemonInfo = { name: 'Workshop', os: 'linux', arch: 'arm64', version: null, user: 'dev' };
const daemonWelcome = {
  features: ['account-attach'],
  daemon: { ownRelayOnly: false, clientInfo: { kind: 'daemon', ...daemonInfo } },
};
const grant = {
  familyId: 'family-1', account: { id: 'account-1', email: 'one@example.invalid' },
  subscription: 'none', refreshToken: 'test-only',
};
const signedOut = { state: 'on', service: true, account: null };

test('pairing daemon metadata requires an eligible authenticated welcome and a local comparison', async (t) => {
  const badInfo = [
    { kind: 'mobile' }, { name: '' }, { os: 'x'.repeat(65) }, { arch: 7 }, { version: undefined }, { user: null },
  ];
  for (const patch of [
    { features: [] }, { account: 'signed-in' }, { account: 0 }, { role: 'guest' },
    { daemon: undefined }, { daemon: { ...daemonWelcome.daemon, ownRelayOnly: true } },
    ...badInfo.map(fields => ({ daemon: { ownRelayOnly: false, clientInfo: { ...daemonWelcome.daemon.clientInfo, ...fields } } })),
  ]) {
    const f = await liveHostFixture({ welcomeFields: { ...daemonWelcome, ...patch } });
    t.after(() => f.connection.disconnect());
    const pending = f.connection.pair(f.payload, f.deviceKey);
    await f.verified;
    const unverified = f.connection.pairingDaemon;
    f.connection.confirmPairing(true);
    await pending;
    assert.equal(unverified, null);
    assert.equal(f.connection.pairingDaemon, null);
    f.connection.disconnect();
  }
  const regular = await liveHostFixture({ pairing: false, welcomeFields: daemonWelcome });
  t.after(() => regular.connection.disconnect());
  const key = encodeBase64Url(regular.payload.hostKey);
  await regular.connection.connect({ id: key, hostKey: key, addresses: regular.payload.addresses }, regular.deviceKey);
  assert.equal(regular.connection.pairingDaemon, null);
});

// Use the real pairing channel and RPC codec, with in-memory substitutes for native services.
async function pairedDaemon(t, discard) {
  let allowed = true;
  const sent = { 'remote.status': Promise.withResolvers(), 'account.attach': Promise.withResolvers() };
  const fixture = await liveHostFixture({
    route: discard?.switchAt ? 'relay' : 'direct',
    welcomeFields: discard ? { ...daemonWelcome, features: ['pairing-rollback-v2'] } : daemonWelcome,
    onRequest: request => {
      if (request.method === 'pairing.rollback') {
        discard.events.push(request.method);
        void fixture.send({ type: 'closing', reason: discard.reason });
      } else sent[request.method].resolve(request);
    },
  });
  const source = readFileSync(new URL('../../../entry/src/main/ets/state/LiveHost.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export \{.*$/gm, '').replace(/^export /gm, '');
  const timers = new Set();
  const deps = {
    currentCryptoPrimitives, encodeBase64Url, keepDeviceLocalState, parsePairingLink, HostConnection, HostSessions,
    HarmonyTransportDialer: function () { return fixture.dialer; },
    HarmonyChannelCompression: class {}, registerHarmonyCrypto() {},
    setTimeout(fn, ms) { assert.equal(ms, 15000); timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  const LiveHost = new Function(...Object.keys(deps), stripTypeScriptTypes(source) + '\nreturn LiveHost;')(...Object.values(deps));
  const saved = [];
  LiveHost.beginPairingReview = async () => {
    assert.equal(fixture.messages.length, 0);
    discard?.events.push('review');
    if (discard?.switchAt === 'review') allowed = false;
    return 'review';
  };
  LiveHost.clearPairingReview = async () => { discard?.events.push('clear'); };
  LiveHost.savePairedHost = async (target, key, guard) => {
    if (discard) {
      discard.events.push('save');
      if (discard.fail) throw new Error('write failed');
      void host.discardPairing();
      assert.equal(guard.current(), false);
      throw new Error('cancelled');
    }
    saved.push(target);
    guard.committed();
  };
  const current = { account: grant.account.id };
  const host = new LiveHost({
    appVersion: '1', osVersion: '1', device: { name: 'Phone', model: 'test' }, account: grant.account.id,
    getAccount: () => current.account,
    isOfficialRelayAllowed: () => allowed,
    getRelayToken: async () => 'account-token',
  }, {
    onVerificationCode() {
      if (discard?.switchAt === 'verification') allowed = false;
      host.confirmPairing(true);
    }, onDisconnect() {}, onReceive() {},
  });
  t.after(() => host.disconnect());
  const pending = host.pair(pairingLink(fixture.payload), undefined, () => true,
    (_id, uncertain) => discard.events.push(uncertain ? 'warn' : 'cleanup'));
  if (discard) {
    await assert.rejects(pending, /cancelled|write failed/);
    await host.discardPairing();
    assert.equal(fixture.closed(), true);
    return;
  }
  const paired = await pending;
  assert.deepEqual(saved, [paired]);
  assert.equal('daemon' in paired, false);
  const requests = () => fixture.messages.filter(message => message.type === 'request');
  async function reply(method, result, error = false) {
    const request = await sent[method].promise;
    await fixture.send(error ? { type: 'error', id: request.id, error: { code: 'failed', message: 'Failed' } }
      : { type: 'response', id: request.id, result });
  }
  return { host, current, requests, reply, timers, send: fixture.send, attached: sent['account.attach'].promise };
}

test('pairing account status must explicitly name a running signed-out service', async (t) => {
  for (const status of [{ ...signedOut, state: 'off' }, { ...signedOut, service: false },
    { ...signedOut, account: 'account-2', relay: { state: 'signed_out' } }, { state: 'on', service: true }, null]) {
    const f = await pairedDaemon(t);
    assert.deepEqual(f.host.pairingDaemon, daemonInfo);
    const pending = f.host.pairingSignedOut();
    await f.reply('remote.status', status);
    assert.equal(await pending, false);
    assert.equal(await f.host.attachPairedDaemon(grant), false);
    assert.deepEqual(f.requests().map(r => r.method), ['remote.status']);
    f.host.disconnect();
    assert.equal(f.host.pairingDaemon, null);
  }
});

test('daemon attachment stays with the account that paired until the receipt arrives', async (t) => {
  const f = await pairedDaemon(t);
  assert.equal(await f.host.attachPairedDaemon(grant), false);
  const checking = f.host.pairingSignedOut();
  await f.reply('remote.status', signedOut);
  assert.equal(await checking, true);
  assert.equal(await f.host.attachPairedDaemon({ ...grant, account: { ...grant.account, id: 'other' } }), false);
  assert.deepEqual(f.requests().map(r => r.method), ['remote.status']);
  const pending = f.host.attachPairedDaemon(grant);
  await f.attached;
  f.current.account = 'other';
  await f.reply('account.attach', { status: 'attached', accountId: grant.account.id, clientId: null });
  assert.equal(await pending, false);
});

test('daemon attachment is single-use and checks both account and client on the pairing connection', async (t) => {
  const ok = { status: 'attached', accountId: grant.account.id, clientId: null };
  for (const [result, accepted] of [
    [ok, true], [{ ...ok, status: 'already_signed_in', clientId: grant.familyId }, true],
    [{ ...ok, status: 'other_account' }, false], [{ ...ok, status: 'unsupported' }, false],
    [{ ...ok, clientId: 'different' }, false], [{ ...ok, clientId: undefined }, false],
    [{ ...ok, status: 'already_signed_in', accountId: 'different' }, false], [{ ...ok, accountId: null }, false],
  ]) {
    const f = await pairedDaemon(t);
    const target = f.host.pairingDaemon;
    const checking = f.host.pairingSignedOut();
    await f.reply('remote.status', signedOut);
    assert.equal(await checking, true);
    assert.equal(f.host.pairingDaemon, target);
    const pending = f.host.attachPairedDaemon(grant);
    await f.attached;
    assert.equal(await f.host.attachPairedDaemon(grant), false);
    await f.send({ type: 'response', id: 999, result: ok });
    await f.reply('account.attach', result);
    assert.equal(await pending, accepted);
    assert.equal(await f.host.attachPairedDaemon(grant), false);
    assert.deepEqual(f.requests().map(r => r.method), ['remote.status', 'account.attach']);
    assert.deepEqual(f.requests()[1].params, {
      account: { ...grant.account, name: null, avatarUrl: null }, refreshToken: grant.refreshToken,
      subscription: grant.subscription,
    });
    assert.equal(f.timers.size, 0);
    f.host.disconnect();
  }
});

test('daemon attachment fails closed on timeout, RPC error or disconnect and cannot replay', async (t) => {
  for (const failure of ['timeout', 'error', 'disconnect']) {
    const f = await pairedDaemon(t);
    const checking = f.host.pairingSignedOut();
    await f.reply('remote.status', signedOut);
    assert.equal(await checking, true);
    const pending = f.host.attachPairedDaemon(grant);
    await f.attached;
    if (failure === 'timeout') {
      assert.equal(f.timers.size, 1);
      for (const timer of f.timers) timer();
    } else if (failure === 'error') await f.reply('account.attach', null, true);
    else f.host.disconnect();
    assert.equal(await pending, false);
    assert.equal(await f.host.attachPairedDaemon(grant), false);
    assert.equal(f.timers.size, 0);
    assert.equal(f.requests().length, 2);
    f.host.disconnect();
  }
});

test('live pairing uses the handshake hash and waits for both local comparison and host welcome', { timeout: 5000 }, async (t) => {
  const fixture = await liveHostFixture();
  t.after(() => fixture.connection.disconnect());
  let paired = false;
  const result = fixture.connection.pair(fixture.payload, fixture.deviceKey).then(host => {
    paired = true;
    return host;
  });
  await fixture.verified;
  assert.equal(paired, false);
  assert.equal(fixture.verification(), await linkPairingCode(fixture.handshake.handshakeHash));
  assert.equal(fixture.messages[0].type, 'hello');
  assert.equal(fixture.messages[0].client.kind, 'harmonyos');
  // Rollback is advertised only on the pairing socket.
  assert.deepEqual(fixture.messages[0].features, [
    'image-refs',
    'tool-digests',
    'tool-output-append',
    'response-stream',
    'device-list-watch',
    'pairing-rollback-v2',
  ]);
  assert.equal(fixture.tokenCalls(), 0);
  fixture.connection.confirmPairing(true);
  const host = await result;
  assert.equal(host.route, 'direct');
  assert.equal(host.name, 'Test desktop');
  assert.equal('secret' in host, false);
  await fixture.connection.send('{"type":"request","id":1,"method":"sessions.list"}');
  assert.equal(fixture.messages.at(-1).method, 'sessions.list');
  await fixture.send({ type: 'response', id: 1, result: [] });
  await fixture.messageReceived;
  await fixture.acknowledged;
  assert.deepEqual(fixture.received, [{ type: 'response', id: 1, result: [] }]);
  assert.deepEqual(fixture.messages.at(-1), { type: 'ack', received: 1 });
  assert.equal(fixture.messages.some(message => message.type === 'pair-confirm'), false);
  fixture.connection.disconnect();
  await assert.rejects(fixture.connection.send('{}'), /Disconnected/);
  assert.equal(fixture.disconnected.length, 1);
});

test('live pairing rejects host refusal and a mismatched verification code', { timeout: 5000 }, async (t) => {
  const refused = await liveHostFixture({ rejectHello: true });
  await assert.rejects(refused.connection.pair(refused.payload, refused.deviceKey), /rejected/);
  assert.equal(refused.closed(), true);
  const mismatch = await liveHostFixture();
  t.after(() => mismatch.connection.disconnect());
  const result = mismatch.connection.pair(mismatch.payload, mismatch.deviceKey);
  const rejection = assert.rejects(result, /verification rejected/);
  await mismatch.verified;
  mismatch.connection.confirmPairing(false);
  await rejection;
  assert.equal(mismatch.closed(), true);
});

test('IK reconnect reports relay route and obtains account tokens only for trusted Yuyu Code origins', async () => {
  for (const url of ['https://yuyu-code-relay.anzhiyu.com', 'https://yuyu-code-relay-eu.anzhiyu.com', 'https://custom.example',
    'https://relay.kettu.sh', 'https://code.anzhiyu.com', 'https://other.anzhiyu.com',
    'https://yuyu-code-relay.anzhiyu.com.attacker.example', 'http://yuyu-code-relay.anzhiyu.com']) {
    const fixture = await liveHostFixture({ pairing: false, route: 'relay', relayUrl: url });
    const key = encodeBase64Url(fixture.payload.hostKey);
    const host = await fixture.connection.connect({
      id: key, hostKey: key, name: 'Saved', platform: 'linux', version: '1', route: 'direct',
      addresses: fixture.payload.addresses, relay: fixture.payload.relay,
    }, fixture.deviceKey);
    assert.equal(host.route, 'relay');
    const trusted = url === 'https://yuyu-code-relay.anzhiyu.com' || url === 'https://yuyu-code-relay-eu.anzhiyu.com';
    assert.equal(fixture.tokenCalls(), trusted ? 1 : 0);
    assert.equal(fixture.tokens[0].token, trusted ? 'account-token' : null);
    assert.equal(fixture.verification(), undefined);
    fixture.connection.disconnect();
  }
});

test('EncryptedChannel reports asynchronous transport write failure to the sender', async () => {
  const failure = new Error('socket write failed');
  const ends = [];
  const channel = new EncryptedChannel({ send: { async encrypt(data) { return data; } } }, {
    async write() { throw failure; }, message() {}, end(error) { ends.push(error); },
  });
  await assert.rejects(channel.send({ kind: 'json', value: { type: 'hello' } }), /socket write failed/);
  assert.deepEqual(ends, [failure]);
});

test('v3 pairing passes its explicit relay pin without requesting an account token', async t => {
  const fixture = await liveHostFixture({ route: 'relay' });
  t.after(() => fixture.connection.disconnect());
  fixture.payload.addresses = [];
  fixture.payload.version = 3;
  fixture.payload.relay.urls = ['https://192.0.2.10:7443'];
  fixture.payload.relay.pin = encodeBase64Url(new Uint8Array(32));
  const payload = parsePairingLink(pairingLink(fixture.payload));
  const pairing = fixture.connection.pair(payload, fixture.deviceKey);
  await fixture.verified;
  fixture.connection.confirmPairing(true);
  const host = await pairing;
  assert.equal(host.route, 'relay');
  assert.equal(fixture.tokens[0].expectedPin, payload.relay.pin);
  assert.equal(fixture.tokens[0].token, null);
  assert.equal(fixture.tokenCalls(), 0);
});

test('malformed welcomes cannot create a paired host', () => {
  for (const welcome of [null, {}, { type: 'welcome', protocol: 99 },
    { type: 'welcome', protocol: 4, host: { name: '', platform: 'linux', version: '1' } }]) {
    assert.throws(() => parseHostWelcome(welcome, {}), /Invalid host welcome/);
  }
});

test('cancelling during dial closes the late socket and cannot complete pairing', async () => {
  let resolveDial;
  let closed = false;
  const dialed = new Promise(resolve => { resolveDial = resolve; });
  const crypto = currentCryptoPrimitives();
  const connection = new HostConnection({ dialDirect: () => dialed }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
  }, { onReceive() {}, onVerificationCode() { assert.fail('Unexpected verification'); }, onDisconnect() {} });
  const result = connection.pair({
    version: 1, hostKey: new Uint8Array(32), secret: new Uint8Array(32),
    addresses: [{ host: '127.0.0.1', port: 1234 }],
  }, await crypto.generateX25519KeyPair());
  const rejected = assert.rejects(result, /Disconnected/);
  connection.disconnect();
  resolveDial({ close() { closed = true; } });
  await rejected;
  assert.equal(closed, true);
});

const testDir = dirname(fileURLToPath(import.meta.url));
const readVector = (name) => JSON.parse(readFileSync(resolve(testDir, 'vectors', name), 'utf8'));

test('Noise_IK and Noise_IKpsk1 match shared noise-vectors.json byte-for-byte', async () => {
  const { vectors } = readVector('noise-vectors.json');
  const crypto = currentCryptoPrimitives();

  for (const vec of vectors) {
    const pattern = vec.protocol_name.includes('IKpsk1') ? 'IKpsk1' : 'IK';
    const initStatic = await crypto.importX25519KeyPair(decodeHex(vec.init_static));
    const initEphemeral = await crypto.importX25519KeyPair(decodeHex(vec.init_ephemeral));
    const respStatic = await crypto.importX25519KeyPair(decodeHex(vec.resp_static));
    const respEphemeral = await crypto.importX25519KeyPair(decodeHex(vec.resp_ephemeral));

    assert.equal(encodeHex(respStatic.publicKey), vec.init_remote_static);

    const initiator = await NoiseHandshake.create({
      pattern,
      role: 'initiator',
      staticKey: initStatic,
      ephemeral: initEphemeral,
      remoteStaticKey: decodeHex(vec.init_remote_static),
      prologue: decodeHex(vec.init_prologue),
      psk: vec.init_psks ? decodeHex(vec.init_psks[0]) : undefined,
    });
    const responder = await NoiseHandshake.create({
      pattern,
      role: 'responder',
      staticKey: respStatic,
      ephemeral: respEphemeral,
      prologue: decodeHex(vec.resp_prologue),
      psk: vec.resp_psks ? decodeHex(vec.resp_psks[0]) : undefined,
      accept: (pub) => bytesEqual(pub, initStatic.publicKey),
    });

    // Handshake message 1: initiator -> responder
    const m1 = await initiator.writeMessage(decodeHex(vec.messages[0].payload));
    assert.equal(encodeHex(m1), vec.messages[0].ciphertext);
    const p1 = await responder.readMessage(m1);
    assert.equal(encodeHex(p1), vec.messages[0].payload);

    // Handshake message 2: responder -> initiator
    const m2 = await responder.writeMessage(decodeHex(vec.messages[1].payload));
    assert.equal(encodeHex(m2), vec.messages[1].ciphertext);
    const p2 = await initiator.readMessage(m2);
    assert.equal(encodeHex(p2), vec.messages[1].payload);

    assert.equal(encodeHex(initiator.handshakeHash), vec.handshake_hash);
    assert.equal(encodeHex(responder.handshakeHash), vec.handshake_hash);

    const initTransport = await initiator.split();
    const respTransport = await responder.split();

    // Transport messages alternate initiator -> responder and responder -> initiator
    for (let i = 2; i < vec.messages.length; i++) {
      const sender = i % 2 === 0 ? initTransport.send : respTransport.send;
      const receiver = i % 2 === 0 ? respTransport.receive : initTransport.receive;
      const ct = await sender.encrypt(decodeHex(vec.messages[i].payload));
      assert.equal(encodeHex(ct), vec.messages[i].ciphertext);
      const pt = await receiver.decrypt(ct);
      assert.equal(encodeHex(pt), vec.messages[i].payload);
    }
  }
});

test('Discovery single and group 6-digit codes match shared pair-code-vectors.json', async () => {
  const vectors = readVector('pair-code-vectors.json');

  for (const item of vectors.single) {
    const code = await pairCode(
      decodeBase64Url(item.hash),
      decodeBase64Url(item.hostNonce),
      decodeBase64Url(item.deviceNonce)
    );
    assert.equal(code, item.code);
  }

  for (const item of vectors.group) {
    const parts = item.hosts.map((h) => ({
      relayId: h.relayId,
      hash: decodeBase64Url(h.hash),
      hostNonce: decodeBase64Url(h.hostNonce),
      deviceNonce: decodeBase64Url(h.deviceNonce),
    }));
    const code = await groupPairCode(parts);
    assert.equal(code, item.code);
  }
});

test('Relay host IDs, sign-in signatures, close codes, and parsers match relay-vectors.json', async () => {
  const vectors = readVector('relay-vectors.json');
  const crypto = currentCryptoPrimitives();

  const seed = decodeBase64Url(vectors.key.seed);
  const keyPair = await crypto.importEd25519KeyPair(seed);
  assert.equal(encodeBase64Url(keyPair.publicKey), vectors.key.publicKey);
  assert.equal(await relayHostId(keyPair.publicKey), vectors.key.id);

  assert.equal(
    utf8Decode(signInText(vectors.signIn.origin, vectors.key.id, vectors.signIn.nonce)),
    vectors.signIn.text
  );
  const sig = await signRelayChallenge(
    seed,
    vectors.signIn.origin,
    vectors.key.id,
    vectors.signIn.nonce
  );
  assert.equal(sig, vectors.signIn.signature);
  assert.equal(
    await verifyRelaySignature(
      keyPair.publicKey,
      decodeBase64Url(sig),
      utf8Encode(vectors.signIn.text)
    ),
    true
  );

  for (const [code, expected] of Object.entries(vectors.closes)) {
    assert.equal(relayRefusal(Number(code)), expected);
  }

  for (const msg of vectors.hostMessages.valid) {
    assert.notEqual(parseHostToRelay(msg), null, `Expected valid host message: ${msg}`);
  }
  for (const msg of vectors.hostMessages.invalid) {
    assert.equal(parseHostToRelay(msg), null, `Expected invalid host message: ${msg}`);
  }

  for (const msg of vectors.relayMessages.valid) {
    assert.notEqual(parseRelayToHost(msg), null, `Expected valid relay message: ${msg}`);
  }
  for (const msg of vectors.relayMessages.invalid) {
    assert.equal(parseRelayToHost(msg), null, `Expected invalid relay message: ${msg}`);
  }

  for (const msg of vectors.deviceMessages.valid) {
    assert.notEqual(parseDeviceToRelay(msg), null, `Expected valid device message: ${msg}`);
  }
  for (const msg of vectors.deviceMessages.invalid) {
    assert.equal(parseDeviceToRelay(msg), null, `Expected invalid device message: ${msg}`);
  }

  const info = parseRelayInfo(vectors.info.answer);
  assert.equal(parseRelayInfo({ ...vectors.info.answer, relay: 'yuyu' })?.relay, 'yuyu');
  assert.equal(parseRelayInfo({ ...vectors.info.answer, relay: 'other' }), null);
  assert.notEqual(info, null);
  assert.deepEqual(relayList('https://relay.kettu.sh', info.regions), vectors.info.list);

  assert.notEqual(parseRelayHosts(vectors.hosts.valid), null);
  for (const bad of vectors.hosts.invalid) {
    assert.equal(parseRelayHosts(bad), null);
  }
});

test('End-to-end encrypted push envelopes, tags, and requests match push-vectors.json', async () => {
  const vectors = readVector('push-vectors.json');
  const crypto = currentCryptoPrimitives();

  const hostSeed = decodeBase64Url(vectors.keys.hostSeed);
  const hostPub = decodeBase64Url(vectors.keys.hostPublicKey);
  const devicePair = await crypto.importX25519KeyPair(decodeBase64Url(vectors.keys.devicePrivateKey));
  const ephPair = await crypto.importX25519KeyPair(decodeBase64Url(vectors.keys.ephemeralPrivateKey));

  assert.equal(encodeBase64Url(devicePair.publicKey), vectors.keys.devicePublicKey);
  assert.equal(encodeBase64Url(ephPair.publicKey), vectors.keys.ephemeralPublicKey);

  for (const [subject, expectedTag] of Object.entries(vectors.tags)) {
    assert.equal(await pushTag(devicePair.publicKey, vectors.keys.hostId, subject), expectedTag);
  }

  for (const item of vectors.sealed) {
    const sealed = await sealPushBytes(
      utf8Encode(item.body),
      devicePair.publicKey,
      hostSeed,
      ephPair
    );
    assert.equal(encodeBase64Url(sealed), item.envelope);

    const opened = await openPush(decodeSealedEnvelope(item.envelope), devicePair);
    assert.notEqual(opened, null);
    assert.equal(utf8Decode(opened.body), item.body);
    assert.equal(encodeBase64Url(opened.signature), item.signature);
    assert.equal(encodeBase64Url(opened.signed), item.signed);
    assert.equal(await verifyRelaySignature(hostPub, opened.signature, opened.signed), true);
  }

  assert.equal(
    utf8Decode(pushRequestText(vectors.request.origin, vectors.request.id, vectors.request.body)),
    vectors.request.text
  );
  const reqSig = await crypto.ed25519Sign(hostSeed, utf8Encode(vectors.request.text));
  assert.equal(encodeBase64Url(reqSig), vectors.request.signature);

  for (const valid of vectors.requests.valid) {
    assert.notEqual(parsePushRequest(valid), null);
  }
  for (const invalid of vectors.requests.invalid) {
    assert.equal(parsePushRequest(invalid), null);
  }
});

test('Pairing v1/v2/v3 roundtrip, link parsing, and 6-digit link verification code', async () => {
  const crypto = currentCryptoPrimitives();
  const hostKey = crypto.randomBytes(32);
  const secret = crypto.randomBytes(32);
  const pin = encodeBase64Url(crypto.randomBytes(32));

  const payload = {
    version: 3,
    hostKey,
    secret,
    addresses: [{ host: '192.168.1.24', port: 4831 }],
    relay: {
      id: 'eh7ddx5bksrgcytl7bkai36se4',
      urls: ['https://relay.kettu.sh'],
      pin,
    },
  };

  const encoded = encodePairing(payload);
  const decoded = decodePairing(encoded);
  assert.notEqual(decoded, null);
  assert.equal(decoded.version, 3);
  assert.equal(bytesEqual(decoded.hostKey, hostKey), true);
  assert.equal(bytesEqual(decoded.secret, secret), true);
  assert.equal(decoded.relay?.pin, pin);
  assert.deepEqual(decoded.addresses, payload.addresses);

  const link = pairingLink(payload);
  const parsed = parsePairingLink(link);
  assert.notEqual(parsed, null);
  assert.equal(parsed.relay?.id, payload.relay.id);

  const hash = new Uint8Array(32).fill(7);
  const code = await linkPairingCode(hash);
  assert.match(code, /^\d{6}$/);
  assert.equal(await linkPairingCode(hash), code);
});

test('Short pairing code normalization and redemption', async () => {
  assert.equal(normalizeShortPairingCode('K7M9-P4X2'), 'K7M9-P4X2');
  assert.equal(normalizeShortPairingCode('k7m9p4x2'), 'K7M9-P4X2');
  assert.equal(normalizeShortPairingCode('  k7m9  p4x2 '), 'K7M9-P4X2');
  assert.equal(normalizeShortPairingCode('K7M9—P4X2'), 'K7M9-P4X2');
  assert.equal(isShortPairingCode('K7M9-P4X2'), true);

  assert.equal(normalizeShortPairingCode('07M9-P4X2'), null);
  assert.equal(normalizeShortPairingCode('O7M9-P4X2'), null);
  assert.equal(normalizeShortPairingCode('17M9-P4X2'), null);
  assert.equal(normalizeShortPairingCode('I7M9-P4X2'), null);
  assert.equal(normalizeShortPairingCode('L7M9-P4X2'), null);
  assert.equal(normalizeShortPairingCode('K7M9-P4X'), null);
  assert.equal(isShortPairingCode('https://kettu.sh/pair#abc'), false);

  const expectedLink = pairingLink({
    version: 1,
    hostKey: new Uint8Array(32).fill(5),
    secret: new Uint8Array(32).fill(6),
    addresses: [{ host: '192.168.1.9', port: 4567 }],
  });

  const ok = await redeemShortPairingCode('k7m9 p4x2', {
    async request(path, method, _headers, body) {
      assert.equal(path, '/api/v1/pairing-codes/redeem');
      assert.equal(method, 'POST');
      assert.deepEqual(JSON.parse(body), { code: 'K7M9-P4X2' });
      return { status: 200, body: JSON.stringify({ link: expectedLink, expiresAt: 999000 }) };
    },
  });
  assert.deepEqual(ok, { ok: true, link: expectedLink, expiresAt: 999000, reason: '' });

  const notFound = await redeemShortPairingCode('K7M9-P4X2', {
    async request() {
      return { status: 404, body: '{}' };
    },
  });
  assert.deepEqual(notFound, { ok: false, link: '', expiresAt: 0, reason: 'not_found' });

  const limited = await redeemShortPairingCode('K7M9-P4X2', {
    async request() {
      return { status: 429, body: '{}' };
    },
  });
  assert.deepEqual(limited, { ok: false, link: '', expiresAt: 0, reason: 'rate_limited' });

  const invalid = await redeemShortPairingCode('BAD', {
    async request() {
      throw new Error('Must not call network for invalid short code');
    },
  });
  assert.deepEqual(invalid, { ok: false, link: '', expiresAt: 0, reason: 'invalid' });
});

test('Pairing v4 dual-relay exact byte layout, roundtrip, and validation rules', () => {
  const crypto = currentCryptoPrimitives();
  const hostKey = crypto.randomBytes(32);
  const secret = crypto.randomBytes(32);
  const pinBytes = crypto.randomBytes(32);
  const pin = encodeBase64Url(pinBytes);
  const relayId = 'eh7ddx5bksrgcytl7bkai36se4';

  // v4 with official URLs + pinned own URL + LAN address.
  const payload = {
    version: DUAL_RELAY_PAIRING_VERSION,
    hostKey,
    secret,
    addresses: [{ host: '192.168.1.24', port: 4831 }],
    relay: {
      id: relayId,
      urls: ['https://relay.kettu.sh', 'https://hk.relay.kettu.sh'],
      own: { url: 'https://203.0.113.9:7443', pin },
    },
  };
  const encoded = encodePairing(payload);
  const raw = decodeBase64Url(encoded);
  assert.notEqual(raw, null);
  assert.equal(raw[0], 4);
  assert.equal(bytesEqual(raw.subarray(1, 33), hostKey), true);
  assert.equal(bytesEqual(raw.subarray(33, 65), secret), true);
  assert.equal(raw[81], 2); // urlCount = 2

  const decoded = decodePairing(encoded);
  assert.notEqual(decoded, null);
  assert.equal(decoded.version, 4);
  assert.equal(bytesEqual(decoded.hostKey, hostKey), true);
  assert.equal(bytesEqual(decoded.secret, secret), true);
  assert.equal(decoded.relay?.id, relayId);
  assert.deepEqual(decoded.relay?.urls, ['https://relay.kettu.sh', 'https://hk.relay.kettu.sh']);
  assert.deepEqual(decoded.relay?.own, { url: 'https://203.0.113.9:7443', pin });
  assert.equal(decoded.relay?.pin, undefined);
  assert.deepEqual(decoded.addresses, payload.addresses);
  assert.deepEqual(parsePairingLink(pairingLink(payload))?.relay, decoded.relay);

  // v4 with urlCount = 0 and unpinned http own URL (hasOwnPin = 0).
  const unpinnedOwn = {
    version: 4,
    hostKey,
    secret,
    addresses: [],
    relay: { id: relayId, urls: [], own: { url: 'http://own.local:8080' } },
  };
  const decUnpinned = decodePairing(encodePairing(unpinnedOwn));
  assert.notEqual(decUnpinned, null);
  assert.equal(decUnpinned.version, 4);
  assert.deepEqual(decUnpinned.relay?.urls, []);
  assert.deepEqual(decUnpinned.relay?.own, { url: 'http://own.local:8080' });

  // Reject invalid v4 encodings: bad hasOwnPin flag, pin on http ownUrl, truncated pin, empty ownUrlLen.
  const badFlag = raw.slice();
  const urlSectionEnd = 82 + (1 + 'https://relay.kettu.sh'.length) + (1 + 'https://hk.relay.kettu.sh'.length);
  const hasPinOffset = urlSectionEnd + 1 + 'https://203.0.113.9:7443'.length;
  badFlag[hasPinOffset] = 2;
  assert.equal(decodePairing(encodeBase64Url(badFlag)), null);

  const truncatedPin = raw.slice(0, hasPinOffset + 1 + 16);
  assert.equal(decodePairing(encodeBase64Url(truncatedPin)), null);

  const httpOwnWithPin = decodeBase64Url(encodePairing({
    version: 4, hostKey, secret, addresses: [],
    relay: { id: relayId, urls: [], own: { url: 'http://own.local:8080' } },
  }));
  const httpWithPinBytes = new Uint8Array(httpOwnWithPin.length + 32);
  httpWithPinBytes.set(httpOwnWithPin, 0);
  httpWithPinBytes[httpOwnWithPin.length - 1] = 1; // flip hasOwnPin to 1 for http://
  httpWithPinBytes.set(pinBytes, httpOwnWithPin.length);
  assert.equal(decodePairing(encodeBase64Url(httpWithPinBytes)), null);

  assert.throws(() => encodePairing({
    version: 4, hostKey, secret, addresses: [],
    relay: { id: relayId, urls: [], own: { url: 'http://own.local:8080', pin } },
  }), RangeError);
  assert.throws(() => encodePairing({
    version: 4, hostKey, secret, addresses: [],
    relay: { id: relayId, urls: ['https://relay.kettu.sh'], pin, own: { url: 'https://own.example' } },
  }), RangeError);
});

test('v4 pairing dials own relay without token while signed out, and races fast official regions when signed in', async (t) => {
  const crypto = currentCryptoPrimitives();
  const ownPin = encodeBase64Url(crypto.randomBytes(32));
  const cnPin = encodeBase64Url(crypto.randomBytes(32));
  const ownUrl = 'https://own.example:7443';
  const cnOrigin = 'https://203.0.113.42:34945';

  // 1) Signed out / local mode: only relay.own is dialed, with token: null and expectedPin: ownPin.
  const signedOut = await liveHostFixture({ route: 'relay' });
  t.after(() => signedOut.connection.disconnect());
  const signedOutDials = [];
  let signedOutTokenCalls = 0;
  const hostKey1 = await crypto.generateX25519KeyPair();
  const secret1 = crypto.randomBytes(32);
  const hs1 = await NoiseHandshake.create({ role: 'responder', pattern: 'IKpsk1', staticKey: hostKey1, psk: secret1 });
  let fh1;
  let ch1;
  const connOut = new HostConnection({
    async dialDirect() { throw new Error('no lan'); },
    async dialRelay(url, id, token, _onDrain, expectedPin) {
      signedOutDials.push({ url, id, token, expectedPin });
      return {
        onFrame(h) { fh1 = h; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!hs1.finished) {
            await hs1.readMessage(frame);
            const reply = await hs1.writeMessage();
            ch1 = new EncryptedChannel(await hs1.split(), {
              write(b) { fh1(b); },
              message(m) {
                if (m.kind === 'json' && m.value.type === 'hello') {
                  void ch1.send({
                    kind: 'json',
                    value: {
                      type: 'welcome', protocol: 4, features: [], addresses: [],
                      host: { name: 'OwnDesktop', platform: 'linux', version: '1.0.0' },
                      device: { id: 'dev-1', name: 'Phone' }, role: 'owner', terminal: false,
                    },
                  });
                }
              },
              end() {},
            });
            fh1(reply);
          } else {
            await ch1.receive(frame);
          }
        },
      };
    },
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    isOfficialRelayAllowed: () => false,
    prepareRelayToken: async () => { signedOutTokenCalls++; return 'should-not-be-called'; },
    resolveRelayTargets: (relay, opts) => opts.includeOfficial
      ? [{ origin: 'https://yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true }, { origin: ownUrl, pin: ownPin, sendsToken: false }]
      : [{ origin: ownUrl, pin: ownPin, sendsToken: false }],
  }, {
    onReceive() {},
    onDisconnect() {},
    onVerificationCode() { connOut.confirmPairing(true); },
  });
  t.after(() => connOut.disconnect());
  const v4Payload = parsePairingLink(pairingLink({
    version: 4,
    hostKey: hostKey1.publicKey,
    secret: secret1,
    addresses: [],
    relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: ['https://yuyu-code-relay.anzhiyu.com'], own: { url: ownUrl, pin: ownPin } },
  }));
  const pairedOut = await connOut.pair(v4Payload, signedOut.deviceKey);
  assert.equal(pairedOut.route, 'relay');
  assert.equal(pairedOut.lastRelay, ownUrl);
  assert.equal(signedOutTokenCalls, 0);
  assert.deepEqual(signedOutDials, [{
    url: ownUrl, id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', token: null, expectedPin: ownPin,
  }]);

  // 2) Signed in with cached verified regions: races fastest official regions (including pinned IP) + relay.urls + own.
  const signedInDials = [];
  const hostKey2 = await crypto.generateX25519KeyPair();
  const secret2 = crypto.randomBytes(32);
  const hs2 = await NoiseHandshake.create({ role: 'responder', pattern: 'IKpsk1', staticKey: hostKey2, psk: secret2 });
  let fh2;
  let ch2;
  const connIn = new HostConnection({
    async dialDirect() { throw new Error('no lan'); },
    async dialRelay(url, id, token, _onDrain, expectedPin, opts) {
      signedInDials.push({ url, token, expectedPin, officialPin: opts?.officialPin });
      if (url !== cnOrigin) {
        throw new Error('slow');
      }
      return {
        onFrame(h) { fh2 = h; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!hs2.finished) {
            await hs2.readMessage(frame);
            const reply = await hs2.writeMessage();
            ch2 = new EncryptedChannel(await hs2.split(), {
              write(b) { fh2(b); },
              message(m) {
                if (m.kind === 'json' && m.value.type === 'hello') {
                  void ch2.send({
                    kind: 'json',
                    value: {
                      type: 'welcome', protocol: 4, features: [], addresses: [],
                      host: { name: 'DualDesktop', platform: 'linux', version: '1.0.0' },
                      device: { id: 'dev-2', name: 'Phone' }, role: 'owner', terminal: false,
                    },
                  });
                }
              },
              end() {},
            });
            fh2(reply);
          } else {
            await ch2.receive(frame);
          }
        },
      };
    },
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    isOfficialRelayAllowed: () => true,
    getRelayPin: origin => origin === cnOrigin ? cnPin : null,
    prepareRelayToken: async () => 'scoped-relay-token',
    resolveRelayTargets: () => [
      { origin: cnOrigin, pin: cnPin, sendsToken: true },
      { origin: 'https://yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true },
      { origin: ownUrl, pin: ownPin, sendsToken: false },
    ],
  }, {
    onReceive() {},
    onDisconnect() {},
    onVerificationCode() { connIn.confirmPairing(true); },
  });
  t.after(() => connIn.disconnect());
  const v4SignedIn = parsePairingLink(pairingLink({
    version: 4,
    hostKey: hostKey2.publicKey,
    secret: secret2,
    addresses: [],
    relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: ['https://yuyu-code-relay.anzhiyu.com'], own: { url: ownUrl, pin: ownPin } },
  }));
  const pairedIn = await connIn.pair(v4SignedIn, signedOut.deviceKey);
  assert.equal(pairedIn.route, 'relay');
  assert.equal(pairedIn.lastRelay, cnOrigin);
  assert.deepEqual(signedInDials, [{
    url: cnOrigin, token: 'scoped-relay-token', expectedPin: undefined, officialPin: cnPin,
  }]);
});

test('EncryptedChannel roundtrips JSON, fragmented binary streams, and automatic rekey', async () => {
  const crypto = currentCryptoPrimitives();
  const clientKey = await crypto.generateX25519KeyPair();
  const hostKey = await crypto.generateX25519KeyPair();

  const initiator = await NoiseHandshake.create({
    pattern: 'IK',
    role: 'initiator',
    staticKey: clientKey,
    remoteStaticKey: hostKey.publicKey,
  });
  const responder = await NoiseHandshake.create({
    pattern: 'IK',
    role: 'responder',
    staticKey: hostKey,
    accept: (pub) => bytesEqual(pub, clientKey.publicKey),
  });

  const m1 = await initiator.writeMessage();
  await responder.readMessage(m1);
  const m2 = await responder.writeMessage();
  await initiator.readMessage(m2);

  const initCiphers = await initiator.split();
  const respCiphers = await responder.split();

  const received = [];
  let clientEndError = null;
  let hostEndError = null;

  const hostChannel = new EncryptedChannel(respCiphers, {
    write: (frame) => {
      void clientChannel.receive(frame);
    },
    message: (msg) => received.push(msg),
    end: (err) => {
      hostEndError = err;
    },
  });

  const clientChannel = new EncryptedChannel(
    initCiphers,
    {
      write: (frame) => {
        void hostChannel.receive(frame);
      },
      message: () => {},
      end: (err) => {
        clientEndError = err;
      },
    },
    { rekeyBytes: 512 }
  );

  await clientChannel.send({ kind: 'json', value: { type: 'hello', client: 'harmonyos' } });
  const bigChunk = new Uint8Array(90_000);
  for (let i = 0; i < bigChunk.length; i++) {
    bigChunk[i] = i & 0xff;
  }
  await clientChannel.send({ kind: 'bytes', stream: 42, data: bigChunk });
  await clientChannel.send({ kind: 'json', value: { type: 'ping' } }, { priority: 'high' });

  // Wait for queued receive promises to settle
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(clientEndError, null);
  assert.equal(hostEndError, null);
  assert.equal(received.length, 3);
  assert.deepEqual(received[0], { kind: 'json', value: { type: 'hello', client: 'harmonyos' } });
  assert.equal(received[1].kind, 'bytes');
  assert.equal(received[1].stream, 42);
  assert.equal(bytesEqual(received[1].data, bigChunk), true);
  assert.deepEqual(received[2], { kind: 'json', value: { type: 'ping' } });
});

test('Inbox prioritization and syntax highlighter', () => {
  const session = (id, hostId, phase, title) => ({
    id, hostId, hostName: hostId, title, projectName: 'kettu', projectPath: '/srv/kettu',
    agentId: 'codex', agentName: 'Codex', model: 'GPT', effort: 'low', permissionMode: 'default',
    phase, pendingRequestCount: phase === 'needs_you' ? 1 : 0, contextPercent: 10, updatedAt: 1, unread: false,
  });
  const sessions = [
    session('n1', 'host-a', 'needs_you', 'Approve a plan'),
    session('n2', 'host-a', 'needs_you', 'Answer a question'),
    session('r1', 'host-linux', 'running', 'Profile scroll performance'),
    session('r2', 'host-a', 'running', 'Build relay'),
    session('i1', 'host-linux', 'idle', 'Refresh docs'),
    session('i2', 'host-a', 'idle', 'Translate strings'),
  ];
  const grouped = groupInboxSessions(sessions, null, '');
  assert.equal(grouped.needsYou.length, 2);
  assert.equal(grouped.running.length, 2);
  assert.equal(grouped.recent.length, 2);

  const filtered = groupInboxSessions(sessions, 'host-linux', 'scroll');
  assert.equal(filtered.running.length, 1);
  assert.equal(filtered.needsYou.length, 0);

  const tokens = tokenizeCodeLine('export async function connect(port: number) { return 4831; } // ok');
  assert.equal(tokens.some((t) => t.kind === 'keyword' && t.text === 'async'), true);
  assert.equal(tokens.some((t) => t.kind === 'number' && t.text === '4831'), true);
  assert.equal(tokens.some((t) => t.kind === 'comment'), true);

  // ArkTS (.ets, .d.ets) and arkts code-fence detection & decorator tokenization
  assert.equal(codeLanguageFromPath('entry/src/main/ets/pages/Index.ets'), 'typescript');
  assert.equal(codeLanguageFromPath('entry/src/main/ets/types/api.d.ets'), 'typescript');
  assert.equal(codeLanguageFromPath('entry\\src\\main\\ets\\pages\\INDEX.ETS'), 'typescript');
  assert.equal(codeLanguageFromPath('.ets'), null);
  assert.equal(codeLanguageFromPath('ets'), null);
  assert.equal(codeLanguageFromPath('Index.ets.bak'), null);
  assert.equal(codeLanguageFromPath('Index.arkts'), null);
  assert.equal(codeLanguageFromPath('.bashrc'), 'bash');

  assert.equal(codeLanguageFromFence('ets'), 'typescript');
  assert.equal(codeLanguageFromFence('ETS'), 'typescript');
  assert.equal(codeLanguageFromFence('.ets'), 'typescript');
  assert.equal(codeLanguageFromFence('arkts'), 'typescript');
  assert.equal(codeLanguageFromFence('ArkTS'), 'typescript');
  assert.equal(codeLanguageFromFence('  arkts  '), 'typescript');
  assert.equal(codeLanguageFromFence('.arkts'), null);

  const arkTokens = tokenizeCodeLine('@Component struct Index implements Page { @State private count: number = 1; }');
  assert.equal(arkTokens.some((t) => t.kind === 'type' && t.text === '@Component'), true);
  assert.equal(arkTokens.some((t) => t.kind === 'type' && t.text === '@State'), true);
  assert.equal(arkTokens.some((t) => t.kind === 'keyword' && t.text === 'struct'), true);
  assert.equal(arkTokens.some((t) => t.kind === 'keyword' && t.text === 'implements'), true);
  assert.equal(arkTokens.some((t) => t.kind === 'keyword' && t.text === 'private'), true);
});

test('account relay trust requires an unambiguous authority', () => {
  const main = 'https://relay.kettu.sh';
  assert.equal(trustedRelay('https://region.kettu.sh', main), true);
  for (const host of ['other.example', 'relay%2fregion.kettu.sh', 'relay\\region.kettu.sh', 'name@region.kettu.sh']) {
    assert.equal(trustedRelay('https://' + host, main), false);
  }
});

test('rollback belongs only to the original uncommitted pairing socket', async t => {
  for (const mode of ['regular', 'legacy', 'committed', 'resumed', 'closed', 'attached', 'standby']) {
    const f = await liveHostFixture({ pairing: mode !== 'regular', welcomeFields: {
      features: mode === 'legacy' ? [] : ['pairing-rollback-v2'], resumed: mode === 'resumed' ? true : undefined,
    } });
    t.after(() => f.connection.disconnect());
    if (mode === 'regular') {
      const key = encodeBase64Url(f.payload.hostKey);
      await f.connection.connect({ id: key, hostKey: key, addresses: f.payload.addresses }, f.deviceKey);
      assert.equal(f.messages[0].features.includes('pairing-rollback-v2'), false);
    } else {
      const pending = f.connection.pair(f.payload, f.deviceKey);
      await f.verified;
      f.connection.confirmPairing(true);
      await pending;
    }
    if (mode === 'committed') f.connection.commitPairing();
    if (mode === 'closed') f.connection.disconnect();
    if (mode === 'standby') f.connection.keepAsStandby();
    await f.connection.abandonPairing(mode === 'attached');
    assert.equal(f.messages.some(m => m.method === 'pairing.rollback'), false, mode);
    if (['regular', 'standby', 'resumed', 'committed'].includes(mode)) assert.equal(f.closed(), false, mode);
    f.connection.disconnect();
  }
});

test('rollback sends one empty request and only trusts removed or preserved', async t => {
  for (const mode of ['removed', 'preserved', 'unknown', 'denied', 'lost', 'timeout']) {
    const sent = Promise.withResolvers();
    const f = await liveHostFixture({ welcomeFields: { features: ['pairing-rollback-v2'] },
      onRequest: request => sent.resolve(request) });
    t.after(() => f.connection.disconnect());
    const pending = f.connection.pair(f.payload, f.deviceKey);
    await f.verified;
    f.connection.confirmPairing(true);
    await pending;
    if (mode === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
    const abandoned = f.connection.abandonPairing(false);
    const twice = f.connection.abandonPairing(false);
    const request = await sent.promise;
    assert.equal(request.method, 'pairing.rollback');
    assert.deepEqual(request.params, {});
    if (mode === 'removed') await f.send({ type: 'closing', reason: 'removed' });
    else if (mode === 'denied') await f.send({ type: 'error', id: request.id, error: { code: 'forbidden' } });
    else if (mode === 'lost') f.connection.disconnect();
    else if (mode === 'timeout') t.mock.timers.tick(2000);
    else await f.send({ type: 'response', id: request.id, result: mode });
    assert.equal(await abandoned, ['removed', 'preserved'].includes(mode) ? mode : 'unknown', mode);
    await twice;
    assert.equal(f.messages.filter(m => m.method === 'pairing.rollback').length, 1);
    assert.equal(f.closed(), true);
  }
});

test('a failed or cancelled review write prevents the pairing hello', async t => {
  for (const cancel of [true, false]) {
    const f = await liveHostFixture({ rejectHello: true });
    t.after(() => f.connection.disconnect());
    await assert.rejects(f.connection.pair(f.payload, f.deviceKey, async () => {
      if (cancel) f.connection.disconnect();
      else throw new Error('Storage unavailable');
    }), /Disconnected|Storage unavailable/);
    assert.deepEqual(f.messages, []);
    assert.equal(await f.connection.abandonPairing(false), 'clear');
  }
});

test('rollback can discard a welcome before comparison but never credits an earlier removal', async t => {
  for (const early of [true, false]) {
    const sent = Promise.withResolvers();
    const f = await liveHostFixture({ welcomeFields: { features: ['pairing-rollback-v2'] },
      onRequest: request => sent.resolve(request) });
    t.after(() => f.connection.disconnect());
    const ended = assert.rejects(f.connection.pair(f.payload, f.deviceKey));
    await f.verified;
    while (!f.connection.welcome) await new Promise(resolve => setImmediate(resolve));
    if (early) {
      await f.send({ type: 'closing', reason: 'removed' });
      await ended;
      assert.equal(await f.connection.abandonPairing(false), 'unknown');
      assert.equal(f.messages.some(m => m.method === 'pairing.rollback'), false);
    } else {
      const pending = f.connection.abandonPairing(false);
      await sent.promise;
      await f.send({ type: 'closing', reason: 'removed' });
      assert.equal(await pending, 'removed');
      await ended;
    }
  }
});

test('the pending link rolls back before disconnect on cancellation or a failed write', async t => {
  for (const fail of [true, false]) {
    for (const reason of ['removed', 'stopping']) {
      const events = [];
      await pairedDaemon(t, { fail, reason, events });
      assert.deepEqual(events, ['review', 'save', 'pairing.rollback', reason === 'removed' ? 'clear' : 'warn']);
    }
  }
});

test('official pairing checks permission at review and again before saving', async t => {
  for (const switchAt of ['review', 'verification']) {
    const events = [];
    await pairedDaemon(t, { events, switchAt, reason: 'removed' });
    assert.deepEqual(events, switchAt === 'review' ? ['review', 'clear'] : ['review', 'pairing.rollback', 'clear']);
  }
});
