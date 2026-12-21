// Comprehensive unit tests for Three-Tier Relay Combinations, Pairing v5 exact binary layout,
// kr1. relay group scopes, MAX_LISTED_REGIONS=48, priority tiered staggered dial, 60s anti-flap
// auto-failback, QoS Remote Desktop routing policy, multi-own discovery, and UI view models.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

import {
  AccountService,
  AccountSession,
  buildHostRelayChain,
  buildRelayChainEntries,
  buildRoutePreview,
  CancelController,
  classifyHostActiveRoute,
  collectMultipleOwnRelayHosts,
  currentCryptoPrimitives,
  decodeBase64Url,
  decodePairing,
  dialRelays,
  effectiveRelayGroups,
  encodeBase64Url,
  encodePairing,
  EncryptedChannel,
  evaluateMultiRelayDisableWarning,
  FAILBACK_COOLDOWN_MS,
  filterRemoteDesktopRelays,
  groupClientCloudRelays,
  HostClosedError,
  HostConnection,
  HostLink,
  hostOwnRelays,
  hostRelayRouteFromSlot,
  hostRemoteDesktopPath,
  isRemoteDesktopRelayAllowed,
  isDualRelayHost,
  MAX_LISTED_REGIONS,
  moveRelaySlotByDelta,
  MULTI_RELAY_PAIRING_VERSION,
  NoiseHandshake,
  parseHostRelay,
  parseHostRemoteSettings,
  parseRegionListPayload,
  parseRelayOwnMessage,
  parseRemoteStatus,
  parseHostRelayRouteUi,
  PRIORITY_TIER_STAGGER_MS,
  fastestRegions,
  rankedEndpoints,
  regionGroupOf,
  RELAY_URL,
  relayTokenGroups,
  resolveEffectiveRelayPolicy,
  utf8Encode,
} from '../main/ets/index.ts';

const TEST_HOST_KEY = new Uint8Array(32).fill(5);
const TEST_SECRET_BYTES = new Uint8Array(32).fill(9);
const TEST_PUB = encodeBase64Url(TEST_HOST_KEY);
const TEST_RELAY_ID = 'eh7ddx5bksrgcytl7bkai36se4';
const PIN_A = encodeBase64Url(new Uint8Array(32).fill(11));
const PIN_B = encodeBase64Url(new Uint8Array(32).fill(12));

function makeKr1Token(payload) {
  const encoded = encodeBase64Url(utf8Encode(JSON.stringify(payload)));
  return `kr1.${encoded}.sigbytes`;
}

// ---------------------------------------------------------------------------
// 1. Compact Pairing v5 exact binary layout & v1-v4 compatibility
// ---------------------------------------------------------------------------

test('Pairing v5 encodes and decodes official + community + multi-own (with/without pins) + policy order + direct addresses', () => {
  const payload = {
    hostKey: TEST_HOST_KEY,
    secret: TEST_SECRET_BYTES,
    addresses: [{ host: '192.168.1.42', port: 41990 }],
    relay: {
      id: TEST_RELAY_ID,
      urls: [RELAY_URL, 'https://hk.yuyu-code-relay.anzhiyu.com'],
      groups: ['official', 'community'],
      owns: [
        { url: 'https://home.example:7443' },
        { url: 'https://198.51.100.20:8443', pin: PIN_A },
        { url: 'https://office.example', pin: PIN_B },
      ],
      policy: {
        mode: 'priority',
        order: [
          'own:https://home.example:7443',
          'official',
          'own:https://198.51.100.20:8443',
          'community',
          'own:https://office.example',
        ],
      },
    },
  };

  const encoded = encodePairing(payload);
  const bytes = decodeBase64Url(encoded);
  assert.ok(bytes !== null);
  // Byte 0 is version 0x05; bytes 1..32 hostKey; bytes 33..64 secret; bytes 65..80 relayId (16B);
  // byte 81 is v5 flags: bit0=priority(0x01), bit1=official(0x02), bit2=community(0x04) -> 0x07
  assert.equal(bytes[0], MULTI_RELAY_PAIRING_VERSION);
  assert.equal(bytes[81], 0x07);
  assert.equal(bytes[82], 2); // officialCount = 2

  const decoded = decodePairing(encoded);
  assert.ok(decoded !== null);
  assert.deepEqual(decoded.hostKey, TEST_HOST_KEY);
  assert.deepEqual(decoded.secret, TEST_SECRET_BYTES);
  assert.deepEqual(decoded.addresses, [{ host: '192.168.1.42', port: 41990 }]);
  assert.equal(decoded.relay?.id, TEST_RELAY_ID);
  assert.deepEqual(decoded.relay?.urls, [RELAY_URL, 'https://hk.yuyu-code-relay.anzhiyu.com']);
  assert.deepEqual(decoded.relay?.groups, ['official', 'community']);
  assert.deepEqual(decoded.relay?.owns, [
    { url: 'https://home.example:7443' },
    { url: 'https://198.51.100.20:8443', pin: PIN_A },
    { url: 'https://office.example', pin: PIN_B },
  ]);
  assert.deepEqual(decoded.relay?.own, { url: 'https://home.example:7443' });
  assert.deepEqual(decoded.relay?.policy, {
    mode: 'priority',
    order: [
      'own:https://home.example:7443',
      'official',
      'own:https://198.51.100.20:8443',
      'community',
      'own:https://office.example',
    ],
  });
});

test('Pairing v5 supports auto mode, clamps >4 owns, rejects bad flags/slots/pins, and preserves v4 compatibility', () => {
  // Auto mode with 5 owns (clamped to MAX_PAIRING_OWN_RELAYS = 4) and no direct addresses
  const payload = {
    hostKey: TEST_HOST_KEY,
    secret: TEST_SECRET_BYTES,
    addresses: [],
    relay: {
      id: TEST_RELAY_ID,
      urls: [],
      groups: [],
      owns: [
        { url: 'https://o1.example' },
        { url: 'https://o2.example' },
        { url: 'https://o3.example' },
        { url: 'https://o4.example' },
        { url: 'https://o5.example' },
      ],
      policy: { mode: 'auto', order: ['own:https://o1.example', 'own:https://o5.example'] },
    },
  };
  const encoded = encodePairing(payload);
  const bytes = decodeBase64Url(encoded);
  assert.equal(bytes[0], 5);
  // mode=auto (0), official=0, community=0 -> flags byte 81 is 0x00
  assert.equal(bytes[81], 0x00);
  const decoded = decodePairing(encoded);
  assert.equal(decoded.relay.owns.length, 4);
  assert.equal(decoded.relay.policy.mode, 'auto');
  assert.deepEqual(decoded.relay.policy.order, ['own:https://o1.example']);

  // Malformed v5 payloads rejected: reserved flag bit 0x08
  const badFlags = bytes.slice();
  badFlags[81] |= 0x08;
  assert.equal(decodePairing(encodeBase64Url(badFlags)), null);

  // Out-of-range own slot token (0x14 when only 4 owns exist; order is at the end since addresses=[])
  const badSlot = bytes.slice();
  badSlot[badSlot.length - 1] = 0x14;
  assert.equal(decodePairing(encodeBase64Url(badSlot)), null);

  // Truncated buffer rejected
  assert.equal(decodePairing(encodeBase64Url(bytes.slice(0, bytes.length - 1))), null);

  // Legacy v4 dual-relay round-trip still encodes as version 4 and decodes cleanly
  const v4Encoded = encodePairing({
    hostKey: TEST_HOST_KEY,
    secret: TEST_SECRET_BYTES,
    addresses: [{ host: '10.0.0.5', port: 9000 }],
    relay: { id: TEST_RELAY_ID, urls: [RELAY_URL], own: { url: 'https://nas.example:7443', pin: PIN_A } },
  });
  const v4Bytes = decodeBase64Url(v4Encoded);
  assert.equal(v4Bytes[0], 4);
  const v4Decoded = decodePairing(v4Encoded);
  assert.deepEqual(v4Decoded.relay.own, { url: 'https://nas.example:7443', pin: PIN_A });
});

// ---------------------------------------------------------------------------
// 2. ListedRegion.group & MAX_LISTED_REGIONS = 48
// ---------------------------------------------------------------------------

test('ListedRegion supports group field and MAX_LISTED_REGIONS=48', () => {
  assert.equal(MAX_LISTED_REGIONS, 48);
  const regions = [];
  for (let i = 0; i < 48; i++) {
    regions.push({
      id: `r-${i + 1}`,
      name: `Region ${i + 1}`,
      url: `https://r${i + 1}.yuyu-code-relay.anzhiyu.com`,
      state: 'active',
      group: i % 2 === 0 ? 'official' : 'community',
    });
  }
  const parsed = parseRegionListPayload({ v: 1, serial: 99, issuedAt: 1000, regions }, RELAY_URL);
  assert.ok(parsed !== null);
  assert.equal(parsed.regions.length, 48);
  assert.equal(regionGroupOf(parsed.regions[0]), 'official');
  assert.equal(regionGroupOf(parsed.regions[1]), 'community');

  // Omitted group on non-main defaults to 'community'; main defaults to 'main'
  const mixed = parseRegionListPayload({
    v: 1,
    serial: 100,
    issuedAt: 1000,
    regions: [
      { id: 'main', name: 'Main', url: RELAY_URL, state: 'active' },
      { id: 'sg', name: 'Singapore', url: 'https://sg.yuyu-code-relay.anzhiyu.com', state: 'active' },
      { id: 'tyo', name: 'Tokyo Pro', url: 'https://tyo.yuyu-code-relay.anzhiyu.com', state: 'active', group: 'official' },
    ],
  }, RELAY_URL);
  assert.equal(regionGroupOf(mixed.regions[0]), 'main');
  assert.equal(regionGroupOf(mixed.regions[1]), 'community');
  assert.equal(regionGroupOf(mixed.regions[2]), 'official');

  // > 48 regions capped cleanly at MAX_LISTED_REGIONS (48)
  const tooMany = regions.concat([{ id: 'r-49', name: 'Extra', url: 'https://r49.yuyu-code-relay.anzhiyu.com', state: 'active' }]);
  const capped = parseRegionListPayload({ v: 1, serial: 101, issuedAt: 1000, regions: tooMany }, RELAY_URL);
  assert.ok(capped !== null);
  assert.equal(capped.regions.length, 48);
});

// ---------------------------------------------------------------------------
// 3. kr1. relay token group scopes & AccountService / AccountSession.relayGroups
// ---------------------------------------------------------------------------

test('kr1. relay token g scope and AccountSession.relayGroups parse official/community with safe default', async () => {
  const proToken = makeKr1Token({ sub: 'u1', fid: 'f1', exp: 9999999999, g: ['official', 'community'] });
  const freeToken = makeKr1Token({ sub: 'u2', fid: 'f2', exp: 9999999999, g: ['community'] });
  const legacyToken = makeKr1Token({ sub: 'u3', fid: 'f3', exp: 9999999999 });

  assert.deepEqual(relayTokenGroups(proToken), ['official', 'community']);
  assert.deepEqual(relayTokenGroups(freeToken), ['community']);
  assert.equal(relayTokenGroups(legacyToken), null);
  assert.deepEqual(effectiveRelayGroups(relayTokenGroups(legacyToken)), ['community']);

  const now = 100000;
  let stored = null;
  const vault = { read: () => stored, write: (v) => { stored = v; } };
  const crypto = {
    randomToken: (n) => randomBytes(n).toString('base64url'),
    challenge: async (v) => createHash('sha256').update(v).digest('base64url'),
  };
  let mePayload = {
    account: { id: 'acc1', email: 'pro@example.invalid', name: 'Pro' },
    subscription: { status: 'active' },
    relayGroups: ['official', 'community'],
  };
  let tokenPayload = { token: proToken, expiresAt: now + 3600_000 };
  const transport = {
    async request(path) {
      if (path === '/api/oauth/token') {
        return { status: 200, body: JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 }) };
      }
      if (path === '/api/v1/me') {
        return { status: 200, body: JSON.stringify(mePayload) };
      }
      if (path === '/api/v1/relay/token') {
        return { status: 200, body: JSON.stringify(tokenPayload) };
      }
      return { status: 200, body: '{}' };
    },
  };
  const service = new AccountService(transport, () => now);
  const states = [];
  const session = new AccountSession(service, vault, crypto, (s) => states.push(s), () => now);
  assert.deepEqual(session.relayGroups, []);

  await session.signIn({ kind: 'harmonyos', name: 'Phone', os: 'HarmonyOS', arch: 'arm64', version: '1' }, async () => {});
  const pending = JSON.parse(stored).pending;
  await session.completeSignIn(`com.anzhiyu.yuyucode.harmonyos:/signin/callback?state=${pending.state}&code=abc`);
  assert.deepEqual(session.relayGroups, ['official', 'community']);
  assert.deepEqual(session.state.relayGroups, ['official', 'community']);

  const rt = await session.relayToken();
  assert.deepEqual(rt.relayGroups, ['official', 'community']);

  await session.signOut();
  assert.deepEqual(session.relayGroups, []);

  // Account without relayGroups defaults to ['community']
  mePayload = {
    account: { id: 'acc2', email: 'free@example.invalid', name: 'Free' },
    subscription: { status: 'none' },
  };
  tokenPayload = { token: legacyToken, expiresAt: now + 3600_000 };
  await session.signIn({ kind: 'harmonyos', name: 'Phone', os: 'HarmonyOS', arch: 'arm64', version: '1' }, async () => {});
  const pending2 = JSON.parse(stored).pending;
  await session.completeSignIn(`com.anzhiyu.yuyucode.harmonyos:/signin/callback?state=${pending2.state}&code=def`);
  assert.deepEqual(session.relayGroups, ['community']);
});

// ---------------------------------------------------------------------------
// 4. Multi-entry parseHostRelay, parseRelayOwnMessage & Priority tiered dial
// ---------------------------------------------------------------------------

test('parseHostRelay & parseRelayOwnMessage preserve owns[], groups[], policy, and backward compat', () => {
  const relay = parseHostRelay({
    id: TEST_RELAY_ID,
    urls: [RELAY_URL, 'https://hk.yuyu-code-relay.anzhiyu.com'],
    groups: ['official', 'community'],
    owns: [
      { id: 'home', name: 'Home NAS', url: 'https://nas.example:7443', pin: PIN_A },
      { id: 'lab', name: 'Lab', url: 'https://lab.example' },
    ],
    policy: { mode: 'priority', order: ['own:https://nas.example:7443', 'official', 'community'] },
  });
  assert.ok(relay !== null);
  assert.equal(relay.owns.length, 2);
  assert.equal(relay.own.url, 'https://nas.example:7443');
  assert.deepEqual(relay.groups, ['official', 'community']);
  assert.equal(relay.policy.mode, 'priority');
  assert.equal(hostOwnRelays(relay, RELAY_URL).length, 2);

  const ownMsg = parseRelayOwnMessage({
    type: 'relay.own',
    owns: [
      { id: 'home', name: 'Home NAS', url: 'https://nas.example:7443', pin: PIN_A, rtt: 12, connected: true },
      { id: 'lab', name: 'Lab', url: 'https://lab.example', pin: null, rtt: null, connected: false },
    ],
    groups: ['official'],
    policy: { mode: 'priority', order: ['own:https://nas.example:7443', 'official', 'own:https://lab.example'] },
  }, RELAY_URL);
  assert.ok(ownMsg !== null);
  assert.equal(ownMsg.owns.length, 2);
  assert.equal(ownMsg.owns[0].connected, true);
  assert.equal(ownMsg.owns[1].connected, false);
  assert.deepEqual(ownMsg.groups, ['official']);
  assert.equal(ownMsg.policy.mode, 'priority');
});

test('dialRelays priority mode advances immediately on refusal, staggers silent tiers at 1800ms, and defers cooling tiers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const events = [];
  const cancel = new CancelController();

  // Case A: Tier 0 fails immediately with 4404 -> Tier 1 starts immediately (0ms), not after 1800ms
  const resImmediate = await dialRelays({
    endpoints: [
      { origin: 'https://own.example', pin: null, sendsToken: false, own: true, tier: 0 },
      { origin: 'https://pro.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true, tier: 1 },
    ],
    mode: 'priority',
    tierStaggerMs: PRIORITY_TIER_STAGGER_MS,
    timeoutMs: 5000,
    signal: cancel.signal,
    open: async (ep) => {
      events.push({ origin: ep.origin, at: Date.now(), sendsToken: ep.sendsToken });
      if (ep.origin === 'https://own.example') {
        throw new HostClosedError('offline');
      }
      return { send() {}, close() {}, onFrame() {}, onClose() {} };
    },
  });
  assert.equal(resImmediate.kind, 'joined');
  assert.equal(resImmediate.relay, 'https://pro.yuyu-code-relay.anzhiyu.com');
  assert.equal(events[0].at, 10000);
  assert.equal(events[1].at, 10000);
  assert.equal(events[0].sendsToken, false);

  // Case B: Tier 0 hangs silently -> Tier 1 does NOT start until 1800ms stagger elapses
  const silentEvents = [];
  const pendingPromise = dialRelays({
    endpoints: [
      { origin: 'https://own-hang.example', pin: null, sendsToken: false, own: true, tier: 0 },
      { origin: 'https://pro-fast.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true, tier: 1 },
    ],
    mode: 'priority',
    tierStaggerMs: PRIORITY_TIER_STAGGER_MS,
    timeoutMs: 5000,
    signal: cancel.signal,
    open: (ep, sig) => new Promise((resolve, reject) => {
      silentEvents.push({ origin: ep.origin, at: Date.now() });
      if (ep.origin === 'https://own-hang.example') {
        sig.onCancel(() => reject(new Error('cancelled')));
        return;
      }
      resolve({ send() {}, close() {}, onFrame() {}, onClose() {} });
    }),
  });
  t.mock.timers.tick(1799);
  assert.equal(silentEvents.length, 1);
  t.mock.timers.tick(1);
  const resSilent = await pendingPromise;
  assert.equal(resSilent.kind, 'joined');
  assert.equal(resSilent.relay, 'https://pro-fast.yuyu-code-relay.anzhiyu.com');
  assert.equal(silentEvents.length, 2);
  assert.equal(silentEvents[1].at - silentEvents[0].at, PRIORITY_TIER_STAGGER_MS);

  // Case C: Cooling-down Tier 0 is deferred behind healthy Tier 1
  const coolOrder = [];
  const resCool = await dialRelays({
    endpoints: [
      { origin: 'https://own-cool.example', pin: null, sendsToken: false, own: true, tier: 0, coolingDown: true },
      { origin: 'https://pro-healthy.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true, tier: 1 },
    ],
    mode: 'priority',
    tierStaggerMs: PRIORITY_TIER_STAGGER_MS,
    timeoutMs: 5000,
    signal: cancel.signal,
    open: async (ep) => {
      coolOrder.push(ep.origin);
      return { send() {}, close() {}, onFrame() {}, onClose() {} };
    },
  });
  assert.equal(resCool.kind, 'joined');
  assert.equal(resCool.relay, 'https://pro-healthy.yuyu-code-relay.anzhiyu.com');
  assert.deepEqual(coolOrder, ['https://pro-healthy.yuyu-code-relay.anzhiyu.com']);
});

// ---------------------------------------------------------------------------
// 5. 60s Anti-Flap Auto-Failback in HostLink
// ---------------------------------------------------------------------------

test('HostLink stays on fallback tier during 60s anti-flap cooldown and auto-fails back after recovery', async (t) => {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const hostId = encodeBase64Url(hostKey.publicKey);
  const ownUrl = 'https://nas.example:7443';
  const proUrl = 'https://hk.yuyu-code-relay.anzhiyu.com';
  let nowMs = 1_000_000;
  let ownHealthy = false;
  let resumeCounter = 0;

  const relayMeta = {
    id: TEST_RELAY_ID,
    urls: [proUrl],
    groups: ['official'],
    owns: [{ url: ownUrl }],
    own: { url: ownUrl },
    policy: { mode: 'priority', order: [`own:${ownUrl}`, 'official'] },
  };
  const connectedPaths = [];
  const { promise: firstConnection, resolve: firstConnected } = Promise.withResolvers();
  const { promise: secondConnection, resolve: secondConnected } = Promise.withResolvers();

  const dialer = {
    async dialDirect() { throw new Error('no lan'); },
    async dialRelay(origin) {
      if (origin === ownUrl && !ownHealthy) {
        throw new HostClosedError('offline');
      }
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      let onFrameHandler = null;
      let onCloseHandler = null;
      let channel = null;
      return {
        onFrame(h) { onFrameHandler = h; },
        onClose(h) { onCloseHandler = h; },
        close() { onCloseHandler?.(new Error('closed')); },
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { onFrameHandler?.(bytes); },
              message(msg) {
                if (msg.kind === 'json' && msg.value.type === 'hello') {
                  void channel.send({
                    kind: 'json',
                    value: {
                      type: 'welcome',
                      protocol: 4,
                      features: ['standby'],
                      resume: `tok-${++resumeCounter}`,
                      host: { name: 'Studio', platform: 'darwin', version: '0.1.73' },
                      device: { id: 'dev-1' },
                      addresses: [],
                      relay: relayMeta,
                    },
                  });
                }
              },
              end() {},
            });
            onFrameHandler?.(reply);
          } else {
            channel.receive(frame);
          }
        },
      };
    },
  };

  const link = new HostLink(dialer, {
    appVersion: '1',
    osVersion: 'HarmonyOS',
    device: { name: 'Phone', model: 'test' },
    getRelayToken: async () => 'pro-token',
    getRelayGroup: (origin) => (origin === proUrl ? 'official' : 'community'),
    resolveRelayEndpoints: () => [ownUrl, proUrl],
    failbackCooldownMs: FAILBACK_COOLDOWN_MS,
    now: () => nowMs,
  }, {
    onReceive() {},
    onState() {},
    onConnected(h) {
      connectedPaths.push(h.lastRelay);
      if (connectedPaths.length === 1) firstConnected();
      if (connectedPaths.length === 2) secondConnected();
    },
  });

  t.after(() => link.close());
  link.start({
    id: hostId,
    hostKey: hostId,
    name: 'Studio',
    platform: 'darwin',
    version: '0.1.73',
    route: 'relay',
    addresses: [],
    relay: relayMeta,
  }, deviceKey);

  // Wait until initially connected on fallback Tier 1 (proUrl) because Tier 0 (ownUrl) is offline
  await firstConnection;
  assert.equal(connectedPaths[0], proUrl);

  // Tier 0 recovers, but only 20s have passed (< 60s anti-flap cooldown): trigger compare -> must NOT flap yet
  ownHealthy = true;
  nowMs += 20_000;
  link.relayRegionsChanged();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(connectedPaths.length, 1);

  // Advance past 60s cooldown (+ clear path failure cooldown on ownUrl by advancing 100s) and trigger compare -> auto-fails back to Tier 0!
  nowMs += 100_000;
  link.relayChanged();
  await secondConnection;
  assert.equal(connectedPaths[1], ownUrl);
});

// ---------------------------------------------------------------------------
// 6. Ordinary relay filtering for desktop traffic
// ---------------------------------------------------------------------------

test('RD node policy blocks every ordinary cloud endpoint and requires an explicit owner', () => {
  assert.equal(isRemoteDesktopRelayAllowed(true, 'community'), true);
  assert.equal(isRemoteDesktopRelayAllowed(false, 'official'), false);
  assert.equal(isRemoteDesktopRelayAllowed(false, 'community'), false);
  assert.equal(isRemoteDesktopRelayAllowed(false, 'main'), false);
  const own = { origin: 'https://nas.example:7443', sendsToken: false, own: true };
  const filtered = filterRemoteDesktopRelays([
    own, { origin: 'https://unknown.invalid', sendsToken: false },
    { origin: 'https://sponsor.invalid', sendsToken: true },
    { origin: 'https://official.invalid', sendsToken: true },
    { origin: RELAY_URL, sendsToken: true },
  ], origin => origin === RELAY_URL ? 'main' : origin === 'https://official.invalid' ? 'official' : 'community');
  assert.deepEqual(filtered, [own]);
});

// ---------------------------------------------------------------------------
// 7. Multi-Own Discovery Isolation & Deduplication
// ---------------------------------------------------------------------------

test('collectMultipleOwnRelayHosts enforces per-relay key isolation, blocks official domains, and deduplicates by relayId', async () => {
  const key1 = `krk_${encodeBase64Url(new Uint8Array(32).fill(31))}`;
  const key2 = `krk_${encodeBase64Url(new Uint8Array(32).fill(32))}`;
  const pubA = encodeBase64Url(new Uint8Array(32).fill(51));
  const pubB = encodeBase64Url(new Uint8Array(32).fill(52));
  const seenCalls = [];

  const result = await collectMultipleOwnRelayHosts(
    [
      { id: 'r1', url: 'https://one.example:7443', accessKey: key1 },
      { id: 'r2', url: 'https://two.example:8443', accessKey: key2, pin: PIN_A },
      { id: 'evil', url: 'https://yuyu-code-relay.anzhiyu.com', accessKey: key1 },
      { id: 'legacy', url: 'https://relay.kettu.sh', accessKey: key1 },
    ],
    [],
    async (origin, token) => {
      seenCalls.push({ origin, token });
      if (origin === 'https://one.example:7443') {
        return {
          status: 200,
          body: JSON.stringify({ hosts: [{ id: TEST_RELAY_ID, key: pubA, name: 'Studio', platform: 'darwin' }] }),
        };
      }
      if (origin === 'https://two.example:8443') {
        return {
          status: 200,
          body: JSON.stringify({
            hosts: [
              { id: TEST_RELAY_ID, key: pubA, name: 'Studio', platform: 'darwin' },
              { id: 'fh7ddx5bksrgcytl7bkai36se5', key: pubB, name: 'Workstation', platform: 'linux' },
            ],
          }),
        };
      }
      return null;
    },
  );

  // The official relay was strictly blocked before fetch
  assert.deepEqual(seenCalls, [
    { origin: 'https://one.example:7443', token: key1 },
    { origin: 'https://two.example:8443', token: key2 },
  ]);
  assert.equal(result.kind, 'listed');
  assert.equal(result.hosts.length, 2);
  assert.deepEqual(result.hosts[0].relays, ['https://one.example:7443', 'https://two.example:8443']);
  assert.equal(result.hosts[0].relayEndpoints[1].pin, PIN_A);
});

// ---------------------------------------------------------------------------
// 8. ConnectionUiModel multi-relay view models & parsers
// ---------------------------------------------------------------------------

test('ConnectionUiModel builds relay chain, route previews, failover classification, RD paths, and grouped cloud pools', () => {
  const status = parseRemoteStatus({
    state: 'on',
    hostName: 'Mac Studio',
    devices: [
      { id: 'd1', name: 'Mate 70', platform: 'harmonyos', kind: 'harmonyos' },
      { id: 'd2', name: 'Work iPad', platform: 'ios', kind: 'ios' },
    ],
    online: ['d1'],
    relay: {
      state: 'on',
      mode: 'priority',
      order: ['own:nas', 'official', 'community'],
      officialEnabled: true,
      communityEnabled: true,
      officialRelays: [{ id: 'hk', name: 'Hong Kong', url: 'https://hk.yuyu-code-relay.anzhiyu.com', group: 'official', rtt: 18, connection: { state: 'connected' } }],
      communityRelays: [{ id: 'sg', name: 'Singapore', url: 'https://sg.yuyu-code-relay.anzhiyu.com', group: 'community', rtt: 35, connection: { state: 'connected' } }],
      ownRelays: [{ id: 'nas', name: 'Home NAS', url: 'https://nas.example:7443', enabled: true, pinned: true, rtt: 9, keyEnd: '1234', connection: { state: 'connected' } }],
    },
  }, 'd1', 'en', 'Main', 'Official');

  assert.equal(status.multiRelay, true);
  assert.equal(status.mode, 'priority');
  assert.equal(status.ownRelays.length, 1);

  const settings = parseHostRemoteSettings({
    remote: {
      enabled: true,
      relay: true,
      relayMode: 'priority',
      officialRelay: true,
      communityRelay: true,
      ownRelays: [{ id: 'nas', name: 'Home NAS', url: 'https://nas.example:7443', pin: PIN_A, enabled: true }],
      relayOrder: ['own:nas', 'official', 'community'],
    },
  });
  assert.equal(settings.multiRelay, true);
  assert.equal(settings.officialRelayPool, true);
  assert.equal(settings.communityRelayPool, true);

  // Pro account: all 3 tiers enabled & ranked #1, #2, #3
  const proEntries = buildRelayChainEntries({
    relayOrder: settings.relayOrder,
    relayMode: 'priority',
    officialRelay: true,
    communityRelay: true,
    ownRelays: settings.ownRelays,
    status,
    cloudOff: false,
    signedIn: true,
    accountRelayGroups: ['official', 'community'],
  }, true);
  assert.deepEqual(proEntries.map((e) => [e.slot, e.rank, e.supportsRemoteDesktop]), [
    ['own:nas', 1, true],
    ['official', 2, false],
    ['community', 3, false],
  ]);

  // Free account (only ['community']): official slot locked with pro_required
  const freeEntries = buildRelayChainEntries({
    relayOrder: ['official', 'community'],
    relayMode: 'priority',
    officialRelay: true,
    communityRelay: true,
    ownRelays: [],
    status: { ...status, officialRelays: [], officialRegions: status.communityRelays },
    cloudOff: false,
    signedIn: true,
    accountRelayGroups: ['community'],
  }, true);
  assert.equal(freeEntries[0].lockedReason, 'pro_required');
  assert.equal(freeEntries[0].enabled, false);
  assert.equal(freeEntries[1].rank, 1);

  // Dedicated nodes are not ordinary cloud slots, even for paid accounts.
  const preview = buildRoutePreview(proEntries, 'priority');
  assert.deepEqual(preview.normal.map((s) => s.slot), ['own:nas', 'official', 'community']);
  assert.deepEqual(preview.remoteDesktop.map((s) => s.slot), ['own:nas']);
  assert.equal(preview.skippedCommunityForRd, true);

  // Reorder & offline warning
  assert.deepEqual(moveRelaySlotByDelta(['own:nas', 'official', 'community'], 'official', -1, true), ['official', 'own:nas', 'community']);
  const warn = evaluateMultiRelayDisableWarning({
    targetSlot: 'own:nas',
    action: 'disable',
    enabledSlots: ['own:nas', 'official'],
    devices: status.devices,
    onlineIds: status.onlineIds,
  });
  assert.ok(warn !== null);
  assert.equal(warn.leavesNone, false);
  assert.deepEqual(warn.offlineNames, ['Work iPad']);

  // Host Detail failover classification & RD path
  const cloudRows = [
    { id: 'hk', origin: 'https://hk.yuyu-code-relay.anzhiyu.com', name: 'Hong Kong', names: {}, state: 'active', pinned: false, rtt: 18, measured: true, group: 'official' },
    { id: 'sg', origin: 'https://sg.yuyu-code-relay.anzhiyu.com', name: 'Singapore', names: {}, state: 'active', pinned: false, rtt: 35, measured: true, group: 'community' },
  ];
  const ownRows = [
    { id: 'https://nas.example:7443', origin: 'https://nas.example:7443', name: 'Home NAS', names: {}, state: 'own', pinned: true, rtt: 9, measured: true },
  ];
  const hostSummary = {
    id: TEST_PUB,
    name: 'Mac Studio',
    version: '0.1.73',
    platform: 'darwin',
    connection: 'relay',
    signal: 'connected',
    latencyMs: 35,
    addresses: [],
    activeSessions: 0,
    needsYouCount: 0,
    pairedAt: 1,
    relayOrigin: 'https://sg.yuyu-code-relay.anzhiyu.com',
    relayIsOwn: false,
    relayPreference: 'follow',
  };
  const hostRelay = {
    id: TEST_RELAY_ID,
    urls: ['https://hk.yuyu-code-relay.anzhiyu.com', 'https://sg.yuyu-code-relay.anzhiyu.com'],
    groups: ['official', 'community'],
    owns: [{ url: 'https://nas.example:7443', name: 'Home NAS', pin: PIN_A }],
    policy: { mode: 'priority', order: ['own:https://nas.example:7443', 'official', 'community'] },
  };
  const chain = buildHostRelayChain(hostSummary, hostRelay, cloudRows, ownRows);
  assert.deepEqual(chain.map((i) => [i.slot, i.rank, i.active]), [
    ['own:https://nas.example:7443', 1, false],
    ['community', 2, true],
  ]);
  const activeRoute = classifyHostActiveRoute(hostSummary, hostRelay, cloudRows, ownRows);
  assert.equal(activeRoute.kind, 'community');
  assert.equal(activeRoute.isFailover, true);
  assert.equal(activeRoute.activeRank, 2);
  assert.equal(activeRoute.primarySlot.slot, 'own:https://nas.example:7443');

  const rdPath = hostRemoteDesktopPath(hostSummary, hostRelay, cloudRows, ownRows);
  assert.deepEqual(rdPath.relayFallbacks.map((r) => r.slot), ['own:https://nas.example:7443']);
  assert.equal(rdPath.skipsCommunity, true);
  assert.equal(rdPath.directOrP2pOnly, false);

  // Route override UI mapping (including legacy 'own' / 'official')
  assert.deepEqual(parseHostRelayRouteUi('follow', chain), { mode: 'follow', preferredSlot: null });
  assert.deepEqual(parseHostRelayRouteUi('auto', chain), { mode: 'auto', preferredSlot: null });
  assert.deepEqual(parseHostRelayRouteUi('own', chain), { mode: 'prefer', preferredSlot: 'own:https://nas.example:7443' });
  assert.equal(hostRelayRouteFromSlot('own:https://nas.example:7443'), 'prefer:own:https://nas.example:7443');

  // Cloud pool grouping
  const grouped = groupClientCloudRelays(cloudRows);
  assert.equal(grouped.official.length, 1);
  assert.equal(grouped.community.length, 1);
});

test('relay choices keep the free slot and own relays without a paid tier', () => {
  const own = { id: 'nas', url: 'https://nas.example:7443', enabled: true };
  const order = ['own:nas', 'official', 'community'];
  const entries = buildRelayChainEntries({
    relayOrder: order, relayMode: 'priority', officialRelay: true, communityRelay: true,
    ownRelays: [own], status: null, cloudOff: false, signedIn: true,
    accountRelayGroups: ['official', 'community'],
  });
  assert.deepEqual(entries.map(e => [e.slot, e.rank]), [['own:nas', 1], ['community', 2]]);
  const locked = buildRelayChainEntries({
    relayOrder: order, relayMode: 'priority', officialRelay: false, communityRelay: true,
    ownRelays: [], status: null, cloudOff: false, signedIn: true, accountRelayGroups: ['community'],
  });
  assert.deepEqual(locked.map(e => [e.slot, e.lockedReason]), [['community', null]]);
  assert.equal(isDualRelayHost({ groups: ['official', 'community'], hasOfficial: true, hasOwn: false }), false);
  assert.equal(isDualRelayHost({ groups: ['community'], hasOfficial: true, hasOwn: true }), true);
  const preview = buildRoutePreview(entries, 'priority');
  assert.deepEqual(preview.normal.map(s => s.slot), ['own:nas', 'community']);
  assert.deepEqual(preview.remoteDesktop.map(s => s.slot), ['own:nas']);
  const host = { connection: 'relay', relayOrigin: RELAY_URL, relayIsOwn: false };
  const relay = {
    urls: [RELAY_URL], groups: ['official', 'community'], owns: [own],
    policy: { mode: 'priority', order: ['official', 'community', 'own:' + own.url] },
  };
  const chain = buildHostRelayChain(host, relay, [], []);
  assert.deepEqual(chain.map(i => [i.slot, i.rank]), [['community', 1], ['own:' + own.url, 2]]);
  assert.equal(classifyHostActiveRoute(host, relay, [], []).isFailover, false);
  assert.deepEqual(parseHostRelayRouteUi('prefer:official', chain), { mode: 'follow', preferredSlot: null });
});

test('moving a visible relay skips the hidden slot and preserves it in the host order', () => {
  const order = ['own:nas', 'official', 'community'];
  assert.deepEqual(moveRelaySlotByDelta(order, 'community', -1), ['community', 'official', 'own:nas']);
  assert.deepEqual(moveRelaySlotByDelta(order, 'own:nas', 1), ['community', 'official', 'own:nas']);
  assert.equal(moveRelaySlotByDelta(['official', 'community'], 'community', -1), null);
});

test('a hidden paid host override follows the host policy in both routing and settings', () => {
  const relay = { urls: [RELAY_URL], policy: { mode: 'priority', order: ['community', 'official'] } };
  const selected = parseHostRelayRouteUi('prefer:official', []);
  assert.equal(selected.mode, 'follow');
  assert.deepEqual(resolveEffectiveRelayPolicy(relay, 'prefer:official'), resolveEffectiveRelayPolicy(relay, selected.mode));
  assert.equal(resolveEffectiveRelayPolicy(undefined, 'prefer:official').mode, 'auto');
});

test('resolveEffectiveRelayPolicy honors per-host overrides and rankedEndpoints respects priority slot ordering', () => {
  const relay = {
    id: TEST_RELAY_ID,
    urls: ['https://hk.yuyu-code-relay.anzhiyu.com', 'https://sg.yuyu-code-relay.anzhiyu.com'],
    groups: ['official', 'community'],
    owns: [{ url: 'https://nas.example:7443' }],
    policy: { mode: 'priority', order: ['own:https://nas.example:7443', 'official', 'community'] },
  };
  assert.equal(resolveEffectiveRelayPolicy(relay, 'follow').mode, 'priority');
  assert.equal(resolveEffectiveRelayPolicy(relay, 'auto').mode, 'auto');
  assert.deepEqual(resolveEffectiveRelayPolicy(relay, 'prefer:official'), resolveEffectiveRelayPolicy(relay, 'follow'));
  assert.equal(resolveEffectiveRelayPolicy(relay, 'prefer:community').order[0], 'community');

  // Even when community node is faster than official node, priority mode puts own -> official -> community
  const ordered = rankedEndpoints({
    hostRegions: [
      { region: { id: 'sg', name: 'SG', names: {}, origin: 'https://sg.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active', penaltyMs: 0, group: 'community' }, hostRtt: 5 },
      { region: { id: 'hk', name: 'HK', names: {}, origin: 'https://hk.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active', penaltyMs: 0, group: 'official' }, hostRtt: 40 },
    ],
    deviceRtt: (o) => (o.includes('sg') ? 5 : 40),
    hostUrls: ['https://hk.yuyu-code-relay.anzhiyu.com', 'https://sg.yuyu-code-relay.anzhiyu.com'],
    main: RELAY_URL,
    hasRelayToken: true,
    relayTokensFeature: true,
    isDrained: () => false,
    includeOfficial: true,
    owns: [{ url: 'https://nas.example:7443' }],
    ownDeviceRttOf: () => 80,
    ownHostRttOf: () => 80,
    hostGroups: ['official', 'community'],
    hostPolicy: relay.policy,
    routePreference: 'follow',
    preference: { kind: 'auto' },
    officialOrigin: () => null,
    proRelay: true,
  });
  assert.equal(ordered[0], 'https://nas.example:7443');
  assert.equal(ordered[1], 'https://hk.yuyu-code-relay.anzhiyu.com');
  assert.equal(ordered[2], 'https://sg.yuyu-code-relay.anzhiyu.com');
});

test('automatic candidates and fastestRegions exclude legacy paid group even when paid is 1ms and free is 90ms', () => {
  const paid = {
    id: 'hk-pro',
    name: 'Hong Kong',
    names: {},
    origin: 'https://hk-pro.yuyu-code-relay.anzhiyu.com',
    pin: null,
    state: 'active',
    penaltyMs: 0,
    group: 'official',
  };
  const free = {
    id: 'sg-free',
    name: 'Singapore',
    names: {},
    origin: 'https://sg-free.yuyu-code-relay.anzhiyu.com',
    pin: null,
    state: 'active',
    penaltyMs: 0,
    group: 'community',
  };
  const rttOf = (origin) => (origin === paid.origin ? 1 : origin === free.origin ? 90 : null);

  assert.deepEqual(
    fastestRegions({ serial: 1, regions: [paid, free] }, (r) => rttOf(r.origin)),
    [free.id],
  );

  for (const hostPolicy of [
    { mode: 'priority', order: ['official', 'community'] },
    { mode: 'auto', order: ['official', 'community'] },
  ]) {
    const live = rankedEndpoints({
      hostRegions: [
        { region: paid, hostRtt: 1 },
        { region: free, hostRtt: 90 },
      ],
      deviceRtt: rttOf,
      hostUrls: [paid.origin, free.origin, RELAY_URL],
      main: RELAY_URL,
      hasRelayToken: true,
      relayTokensFeature: true,
      isDrained: () => false,
      includeOfficial: true,
      hostGroups: ['official', 'community'],
      hostPolicy,
      routePreference: 'follow',
      preference: { kind: 'auto' },
      officialOrigin: () => null,
    });
    assert.equal(live.includes(paid.origin), false);
    assert.equal(live[0], free.origin);

    const coldStart = rankedEndpoints({
      hostRegions: null,
      deviceRtt: rttOf,
      hostUrls: [paid.origin, free.origin, RELAY_URL],
      main: RELAY_URL,
      hasRelayToken: true,
      relayTokensFeature: true,
      isDrained: () => false,
      includeOfficial: true,
      hostGroups: ['official', 'community'],
      hostPolicy,
      lastRelay: paid.origin,
      lastRelayRegion: paid,
      coldStartRegions: [paid, free],
      routePreference: 'follow',
      preference: { kind: 'auto' },
      officialOrigin: () => null,
    });
    assert.equal(coldStart.includes(paid.origin), false);
    assert.equal(coldStart[0], free.origin);
  }
});

test('paid-only signed list and paid-only hostGroups return empty, own-only, or fall back to main', () => {
  const paid = {
    id: 'hk-pro',
    name: 'Hong Kong',
    names: {},
    origin: 'https://hk-pro.yuyu-code-relay.anzhiyu.com',
    pin: null,
    state: 'active',
    penaltyMs: 0,
    group: 'official',
  };
  const own = { url: 'https://nas.example:7443' };

  // Signed list with only legacy paid regions must recommend nothing.
  assert.deepEqual(
    fastestRegions({ serial: 1, regions: [paid] }, () => 1),
    [],
  );

  // Host declaring hostGroups: ['official'] without an own relay returns [] (never paid or main).
  for (const hostRegions of [[{ region: paid, hostRtt: 1 }], null]) {
    const noOwn = rankedEndpoints({
      hostRegions,
      deviceRtt: (origin) => (origin === paid.origin ? 1 : 20),
      hostUrls: [paid.origin, RELAY_URL],
      main: RELAY_URL,
      hasRelayToken: true,
      relayTokensFeature: true,
      isDrained: () => false,
      includeOfficial: true,
      hostGroups: ['official'],
      lastRelay: paid.origin,
      lastRelayRegion: paid,
      coldStartRegions: [paid],
      routePreference: 'follow',
      preference: { kind: 'auto' },
      officialOrigin: () => null,
    });
    assert.deepEqual(noOwn, []);

    // With an own relay, only [own] is returned (never paid or main).
    const withOwn = rankedEndpoints({
      hostRegions,
      deviceRtt: (origin) => (origin === paid.origin ? 1 : 20),
      hostUrls: [paid.origin, RELAY_URL],
      main: RELAY_URL,
      hasRelayToken: true,
      relayTokensFeature: true,
      isDrained: () => false,
      includeOfficial: true,
      owns: [own],
      ownDeviceRttOf: () => 40,
      ownHostRttOf: () => 40,
      hostGroups: ['official'],
      lastRelay: paid.origin,
      lastRelayRegion: paid,
      coldStartRegions: [paid],
      routePreference: 'follow',
      preference: { kind: 'auto' },
      officialOrigin: () => null,
    });
    assert.deepEqual(withOwn, [own.url]);

    // Legacy host without hostGroups whose only regional node is paid falls back to [main].
    const implicitGroups = rankedEndpoints({
      hostRegions,
      deviceRtt: (origin) => (origin === paid.origin ? 1 : 20),
      hostUrls: [paid.origin, RELAY_URL],
      main: RELAY_URL,
      hasRelayToken: true,
      relayTokensFeature: true,
      isDrained: () => false,
      includeOfficial: true,
      hostGroups: undefined,
      lastRelay: paid.origin,
      lastRelayRegion: paid,
      coldStartRegions: [paid],
      routePreference: 'follow',
      preference: { kind: 'auto' },
      officialOrigin: () => null,
    });
    assert.deepEqual(implicitGroups, [RELAY_URL]);
  }
});

test('manual paid preference and prefer:official never pick a 1ms paid node and preserve manual slow free choice', () => {
  const paid = {
    id: 'hk-pro',
    name: 'Hong Kong',
    names: {},
    origin: 'https://hk-pro.yuyu-code-relay.anzhiyu.com',
    pin: null,
    state: 'active',
    penaltyMs: 0,
    group: 'official',
  };
  const freeFast = {
    id: 'jp-free',
    name: 'Tokyo',
    names: {},
    origin: 'https://jp-free.yuyu-code-relay.anzhiyu.com',
    pin: null,
    state: 'active',
    penaltyMs: 0,
    group: 'community',
  };
  const freeSlow = {
    id: 'sg-free',
    name: 'Singapore',
    names: {},
    origin: 'https://sg-free.yuyu-code-relay.anzhiyu.com',
    pin: null,
    state: 'active',
    penaltyMs: 0,
    group: 'community',
  };
  const rttOf = (origin) => (
    origin === paid.origin ? 1
      : origin === freeFast.origin ? 20
        : origin === freeSlow.origin ? 90
          : 120
  );
  const officialOrigin = (id) => (
    id === paid.id ? paid.origin
      : id === freeFast.id ? freeFast.origin
        : id === freeSlow.id ? freeSlow.origin
          : null
  );

  for (const hostPolicy of [
    { mode: 'auto', order: ['official', 'community'] },
    { mode: 'priority', order: ['official', 'community'] },
  ]) {
    for (const hostRegions of [
      [
        { region: paid, hostRtt: 1 },
        { region: freeFast, hostRtt: 20 },
        { region: freeSlow, hostRtt: 90 },
      ],
      null,
    ]) {
      // Explicit preference for legacy paid node still excludes paid and picks fastest free node.
      const manualPaid = rankedEndpoints({
        hostRegions,
        deviceRtt: rttOf,
        hostUrls: [paid.origin, freeFast.origin, freeSlow.origin, RELAY_URL],
        main: RELAY_URL,
        hasRelayToken: true,
        relayTokensFeature: true,
        isDrained: () => false,
        includeOfficial: true,
        hostGroups: ['official', 'community'],
        hostPolicy,
        lastRelay: paid.origin,
        lastRelayRegion: paid,
        coldStartRegions: [paid, freeFast, freeSlow],
        routePreference: 'follow',
        preference: { kind: 'official', id: paid.id },
        officialOrigin,
      });
      assert.equal(manualPaid.includes(paid.origin), false);
      assert.equal(manualPaid[0], freeFast.origin);

      // Per-host routePreference 'prefer:official' never picks the 1ms paid node.
      for (const preference of [{ kind: 'auto' }, { kind: 'official', id: paid.id }]) {
        const preferPaidRoute = rankedEndpoints({
          hostRegions,
          deviceRtt: rttOf,
          hostUrls: [paid.origin, freeFast.origin, freeSlow.origin, RELAY_URL],
          main: RELAY_URL,
          hasRelayToken: true,
          relayTokensFeature: true,
          isDrained: () => false,
          includeOfficial: true,
          hostGroups: ['official', 'community'],
          hostPolicy,
          lastRelay: paid.origin,
          lastRelayRegion: paid,
          coldStartRegions: [paid, freeFast, freeSlow],
          routePreference: 'prefer:official',
          preference,
          officialOrigin,
        });
        assert.equal(preferPaidRoute.includes(paid.origin), false);
        assert.equal(preferPaidRoute[0], freeFast.origin);
      }

      // User's manual selection of a slower free node is not displaced by 1ms paid or 20ms free.
      const manualSlowFree = rankedEndpoints({
        hostRegions,
        deviceRtt: rttOf,
        hostUrls: [paid.origin, freeFast.origin, freeSlow.origin, RELAY_URL],
        main: RELAY_URL,
        hasRelayToken: true,
        relayTokensFeature: true,
        isDrained: () => false,
        includeOfficial: true,
        hostGroups: ['official', 'community'],
        hostPolicy,
        lastRelay: paid.origin,
        lastRelayRegion: paid,
        coldStartRegions: [paid, freeFast, freeSlow],
        routePreference: 'follow',
        preference: { kind: 'official', id: freeSlow.id },
        officialOrigin,
      });
      assert.equal(manualSlowFree.includes(paid.origin), false);
      assert.equal(manualSlowFree[0], freeSlow.origin);
    }
  }
});

test('HostConnection.prepareRelay does not fetch token or throw Signed out for paid-only hostGroups without own relay', async () => {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const hostId = encodeBase64Url(hostKey.publicKey);
  let tokenCalls = 0;

  const conn = new HostConnection(
    {
      async dialDirect() { throw new Error('no lan'); },
      async dialRelay() { throw new Error('should not dial'); },
    },
    {
      appVersion: '1',
      osVersion: 'HarmonyOS',
      device: { name: 'Phone', model: 'test' },
      isOfficialRelayAllowed: () => true,
      prepareRelayToken: async () => {
        tokenCalls += 1;
        return null;
      },
      resolveRelayTargets: () => [],
    },
    {
      onReceive() {},
      onDisconnect() {},
    },
  );

  const prepared = await conn.prepareRelay(
    {
      id: hostId,
      hostKey: hostId,
      name: 'Legacy Paid Host',
      platform: 'linux',
      version: '1',
      route: 'relay',
      addresses: [],
      relay: {
        id: TEST_RELAY_ID,
        urls: ['https://hk-pro.yuyu-code-relay.anzhiyu.com', RELAY_URL],
        groups: ['official'],
      },
    },
    deviceKey,
    { timeoutMs: 2000 },
  );
  assert.equal(prepared, false);
  assert.equal(tokenCalls, 0);
});
