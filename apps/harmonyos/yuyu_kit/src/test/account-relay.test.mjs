// Verification of the account device list, signed relay regions, region ranking and
// speed measurement, and the account discovery pairing state machine.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

import {
  ACCOUNT_CLIENT_ID,
  accountClosingFailure,
  AccountError,
  AccountPairing,
  AccountPairingUnreached,
  OwnRelayAccess,
  AccountService,
  AccountSession,
  buildPreferMessage,
  CancelController,
  clearRegionListPoolPreference,
  collectAccountHosts,
  collectOwnRelayHosts,
  currentCryptoPrimitives,
  decodeBase64Url,
  deviceLegs,
  dialAccountHost,
  dialOwnRelayHost,
  dialRelays,
  DISCOVER_PROLOGUE,
  encodeBase64Url,
  EncryptedChannel,
  fastestRegions,
  healPairedHostRelay,
  HostClosedError,
  isOwnRelay,
  isOwnRelayDiscoveredHost,
  isRelayDrainMessage,
  isSponsorRegion,
  localizedRegionName,
  mapOwnRelayHostsToComputers,
  MAX_FORWARDED_SIGNED_LISTS,
  measureRoundTrips,
  mergeAccountComputers,
  NoiseHandshake,
  pairCode,
  parseListedClient,
  parseRegionCache,
  parseRegionListPayload,
  parseRelayOwnMessage,
  parseRelayPreference,
  parseRelayRegionsMessage,
  parseRelaySponsorsMessage,
  parseSignedRegionList,
  rankedEndpoints,
  rankRegions,
  REGIONS_CONTEXT,
  RELAY_REGIONS_FEATURE,
  RelayDialCancelledError,
  relayPreferenceRaw,
  relayRoundTrip,
  serializeRegionCache,
  SPONSOR_HANDICAP_MS,
  SPONSOR_LIST_CONTEXT,
  SPONSOR_START_DELAY_MS,
  SPONSORS_CHANNEL_FEATURE,
  utf8Encode,
  verifySignedRegionList,
} from '../main/ets/index.ts';

const vectors = JSON.parse(readFileSync(new URL('./vectors/relay-vectors.json', import.meta.url), 'utf8'));
// Signed vectors retain the exact upstream origin. Live scenarios use the app's main relay.
const MAIN = 'https://yuyu-code-relay.anzhiyu.com';
const TEST_KEYS = { [vectors.regions.key.id]: vectors.regions.key.publicKey };

// --- Signed region lists ---

test('the shared signed region list verifies, parses and keeps pin and probe rules', async () => {
  const signed = parseSignedRegionList(vectors.regions.signed);
  assert.ok(signed !== null);
  const list = await verifySignedRegionList(signed, vectors.regions.main, TEST_KEYS);
  assert.ok(list !== null);
  assert.equal(list.serial, vectors.regions.list.serial);
  assert.deepEqual(
    list.regions.map((region) => [region.id, region.origin, region.pin ?? null, region.state, region.penaltyMs]),
    vectors.regions.list.regions.map((region) => [region.id, region.url, region.pin, region.state, 0]));
  // The test key is not a production key: the built-in set refuses the same list.
  assert.equal(await verifySignedRegionList(signed, vectors.regions.main), null);
});

test('only a verified list supplies bounded, bare STUN hosts and never TURN, URLs or credentials', async () => {
  const crypto = currentCryptoPrimitives();
  const pair = await crypto.generateEd25519KeyPair();
  const keys = { test: encodeBase64Url(pair.publicKey) };
  const stun = ['a.invalid:17001', 'a.invalid:17001', '[2001:db8::2]:17002', 'turn:b.invalid:17003',
    'stun:c.invalid:17004', 'user@d.invalid:17005', 'e.invalid:0', 'f.invalid:65536', 'past-limit.invalid:17006'];
  const list = { v: 1, serial: 1, issuedAt: 1, regions: [], stun };
  const encode = value => encodeBase64Url(utf8Encode(JSON.stringify(value)));
  const payload = encode(list);
  const signature = encodeBase64Url(await crypto.ed25519Sign(pair.seed, utf8Encode(REGIONS_CONTEXT + payload)));
  const signed = { key: 'test', payload, signature };
  const main = 'https://main.invalid';
  assert.deepEqual((await verifySignedRegionList(signed, main, keys)).stun, [stun[0], stun[2]]);
  assert.equal(parseRegionListPayload(list, main).stun, undefined);
  const changed = encode({ ...list, stun: ['new.invalid:17001'] });
  assert.equal(await verifySignedRegionList({ ...signed, payload: changed }, main, keys), null);
});

test('parseRegionListPayload parses optional penaltyMs (0..60000), defaults omitted to 0, and rejects invalid values', () => {
  const parsed = parseRegionListPayload({
    v: 1,
    serial: 10,
    issuedAt: 1000,
    regions: [
      { id: 'default-zero', name: 'Default', url: 'https://a.yuyu-code-relay.anzhiyu.com', state: 'active' },
      { id: 'zero', name: 'Zero', url: 'https://b.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: 0 },
      { id: 'loaded', name: 'Loaded', url: 'https://c.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: 250 },
      { id: 'max', name: 'Max', url: 'https://d.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: 60000 },
      { id: 'neg', name: 'Neg', url: 'https://e.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: -1 },
      { id: 'too-big', name: 'TooBig', url: 'https://f.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: 60001 },
      { id: 'float', name: 'Float', url: 'https://g.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: 12.5 },
      { id: 'str', name: 'Str', url: 'https://h.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: '100' },
      { id: 'null-pen', name: 'Null', url: 'https://i.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: null },
      { id: 'bool-pen', name: 'Bool', url: 'https://j.yuyu-code-relay.anzhiyu.com', state: 'active', penaltyMs: true },
    ],
  }, MAIN);
  assert.ok(parsed !== null);
  assert.deepEqual(
    parsed.regions.map((region) => [region.id, region.penaltyMs]),
    [
      ['default-zero', 0],
      ['zero', 0],
      ['loaded', 250],
      ['max', 60000],
    ]);
});

test('lower serials still verify; adoption order is the caller rule, refused vectors never verify', async () => {
  const lower = parseSignedRegionList(vectors.regions.lowerSerial);
  const lowerList = await verifySignedRegionList(lower, vectors.regions.main, TEST_KEYS);
  assert.ok(lowerList !== null);
  assert.equal(lowerList.serial, 41);
  for (const name of Object.keys(vectors.regions.refused)) {
    const bad = parseSignedRegionList(vectors.regions.refused[name]);
    if (bad === null) continue;
    assert.equal(await verifySignedRegionList(bad, vectors.regions.main, TEST_KEYS), null, name);
  }
  const tampered = parseSignedRegionList(vectors.regions.refused.tampered);
  assert.equal(await verifySignedRegionList(tampered, vectors.regions.main, TEST_KEYS), null);
});

test('parseSignedRegionList accepts payloads up to 64 KiB and rejects larger ones', () => {
  const within64k = 'A'.repeat(32 * 1024);
  const atLimit = 'A'.repeat(64 * 1024);
  const overLimit = 'A'.repeat(64 * 1024 + 1);
  assert.notEqual(parseSignedRegionList({ key: 'r1', payload: within64k, signature: 'AA' }), null);
  assert.notEqual(parseSignedRegionList({ key: 'r1', payload: atLimit, signature: 'AA' }), null);
  assert.equal(parseSignedRegionList({ key: 'r1', payload: overLimit, signature: 'AA' }), null);
});

test('region origin rules drop untrusted, unpinned, unported, plaintext and mistyped entries', async () => {
  const signed = parseSignedRegionList(vectors.regions.regionRules.signed);
  assert.ok(signed !== null);
  const list = await verifySignedRegionList(signed, vectors.regions.main, TEST_KEYS);
  assert.ok(list !== null);
  assert.deepEqual(list.regions.map((region) => region.id), vectors.regions.regionRules.kept);
  const ipv6 = list.regions.find((region) => region.id === 'sh-2');
  assert.equal(ipv6.origin, 'https://[2001:db8::7]:7443');
  assert.ok(ipv6.pin !== null);
});

test('channel relay.regions vectors parse exactly as shared, invalid ones never do', () => {
  for (const valid of vectors.channel.regions.valid) {
    const message = parseRelayRegionsMessage(valid);
    assert.ok(message !== null, JSON.stringify(valid.regions));
    assert.equal(message.list.payload, valid.list.payload);
    assert.deepEqual(message.regions, valid.regions.map((entry) => ({ id: entry.id, rtt: entry.rtt ?? null })));
  }
  for (const invalid of vectors.channel.regions.invalid) {
    assert.equal(parseRelayRegionsMessage(invalid), null);
  }
  assert.equal(RELAY_REGIONS_FEATURE, vectors.channel.feature);
});

test('relay.prefer is built as the shared vectors carry it, at most two valid ids', () => {
  for (const valid of vectors.channel.prefer.valid) {
    const built = buildPreferMessage(valid.regions, valid.list);
    assert.equal(built.type, 'relay.prefer');
    assert.deepEqual(built.regions, valid.regions.slice(0, 2));
    assert.deepEqual(built.list, { key: valid.list.key, payload: valid.list.payload, signature: valid.list.signature });
  }
  const built = buildPreferMessage(['hk-1', 'sh-1', 'main', 'BAD_ID'], vectors.channel.prefer.valid[0].list);
  assert.deepEqual(built.regions, ['hk-1', 'sh-1']);
  assert.equal(isRelayDrainMessage('{"type":"drain"}'), true);
  assert.equal(isRelayDrainMessage('{"type":"pong"}'), false);
  assert.equal(isRelayDrainMessage('pong'), false);
});

test('relay.own validates the endpoint pin and preserves the host timing', () => {
  assert.deepEqual(parseRelayOwnMessage({ type: 'relay.own', own: null }), { own: null });
  const own = parseRelayOwnMessage({
    type: 'relay.own', own: { url: 'https://relay.example.com', rtt: 22, pin: encodeBase64Url(new Uint8Array(32)) },
  });
  assert.equal(own.own.url, 'https://relay.example.com');
  assert.equal(own.own.rtt, 22);
  assert.equal(own.own.pin, encodeBase64Url(new Uint8Array(32)));
  assert.equal(parseRelayOwnMessage({ type: 'relay.own', own: { url: 'https://relay.example.com', pin: 'AAAA' } }), null);
  assert.equal(parseRelayOwnMessage({ type: 'relay.own', own: { url: 'not an origin' } }), null);
  assert.equal(parseRelayOwnMessage({ type: 'relay.regions' }), null);
});

test('localized names follow the Chinese fallback chain and plain language tags', () => {
  const names = { 'zh-CN': '上海', 'zh-Hant': '上海（繁）', en: 'Shanghai' };
  assert.equal(localizedRegionName('Shanghai', names, 'zh-CN'), '上海');
  assert.equal(localizedRegionName('Shanghai', names, 'zh-TW'), '上海（繁）');
  assert.equal(localizedRegionName('Shanghai', names, 'zh-HK'), '上海（繁）');
  assert.equal(localizedRegionName('Shanghai', names, 'zh'), '上海');
  assert.equal(localizedRegionName('Shanghai', names, 'en-US'), 'Shanghai');
  assert.equal(localizedRegionName('Shanghai', names, 'en'), 'Shanghai');
  assert.equal(localizedRegionName('Shanghai', {}, 'zh-CN'), 'Shanghai');
  assert.equal(localizedRegionName('Shanghai', names, 'fr'), 'Shanghai');
});

test('relay preference parses auto, official, bare ids and owner origins', () => {
  assert.deepEqual(parseRelayPreference(null), { kind: 'auto' });
  assert.deepEqual(parseRelayPreference('auto'), { kind: 'auto' });
  assert.deepEqual(parseRelayPreference(''), { kind: 'auto' });
  assert.deepEqual(parseRelayPreference('official:hk-1'), { kind: 'official', id: 'hk-1' });
  assert.deepEqual(parseRelayPreference('hk-1'), { kind: 'official', id: 'hk-1' });
  assert.deepEqual(parseRelayPreference('own:https://relay.example.com'), { kind: 'own', origin: 'https://relay.example.com' });
  assert.equal(relayPreferenceRaw({ kind: 'own', origin: 'https://relay.example.com' }), 'own:https://relay.example.com');
  assert.equal(relayPreferenceRaw({ kind: 'official', id: 'hk-1' }), 'official:hk-1');
  assert.equal(relayPreferenceRaw({ kind: 'auto' }), 'auto');
});

test('region cache roundtrips and rejects corrupt persistence', () => {
  const cache = {
    version: 1, signed: parseSignedRegionList(vectors.regions.signed), etag: '"abc"', serial: 42,
  };
  const parsed = parseRegionCache(serializeRegionCache(cache));
  assert.deepEqual(parsed, cache);
  assert.equal(parseRegionCache('not json'), null);
  assert.equal(parseRegionCache('{"version":2}'), null);
  assert.equal(parseRegionCache(JSON.stringify({ version: 1, signed: { key: 'BAD KEY' }, serial: 1 })), null);
  assert.deepEqual(parseRegionCache(JSON.stringify({ version: 1, signed: null, etag: null, serial: -1 })),
    { version: 1, signed: null, etag: null, serial: -1 });
});

// --- Ranking and measurement ---

function fixtureRegions() {
  return {
    hk: { id: 'hk-1', name: 'Hong Kong', names: {}, origin: 'https://hk.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active', penaltyMs: 0 },
    sh: { id: 'sh-1', name: 'Shanghai', names: {}, origin: 'https://sh.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active', penaltyMs: 0 },
    tyo: { id: 'tyo-2', name: 'Tokyo', names: {}, origin: 'https://tyo.yuyu-code-relay.anzhiyu.com', pin: null, state: 'probe', penaltyMs: 0 },
    main: { id: 'main', name: 'Global', names: {}, origin: MAIN, pin: null, state: 'active', penaltyMs: 0 },
  };
}

test('rankRegions sorts by the whole path, both legs known before either missing', () => {
  const { hk, sh, main } = fixtureRegions();
  const device = { [hk.origin]: 40, [sh.origin]: 100, [main.origin]: 200 };
  const legs = [
    { region: hk, hostRtt: 100 },
    { region: sh, hostRtt: 10 },
    { region: main, hostRtt: null },
  ];
  const ranked = rankRegions(legs, (region) => device[region.origin] ?? null);
  assert.deepEqual(ranked.map((region) => region.id), ['sh-1', 'hk-1', 'main']);
  const unknown = rankRegions(legs, () => null);
  assert.deepEqual(unknown.map((region) => region.id), ['hk-1', 'sh-1', 'main']);
});

test('fastestRegions takes the two fastest active regions only', () => {
  const { hk, sh, tyo, main } = fixtureRegions();
  const list = { serial: 1, regions: [main, sh, hk, tyo] };
  const times = { [hk.origin]: 30, [sh.origin]: 20, [main.origin]: 10, [tyo.origin]: 1 };
  assert.deepEqual(fastestRegions(list, (region) => times[region.origin] ?? null), ['main', 'sh-1']);
  assert.deepEqual(fastestRegions(list, () => null), []);
});

test('rankRegions and fastestRegions apply effectiveRtt, penaltyMs, failurePenalty, and repeated cooldown exclusion', () => {
  const sh = { id: 'sh-1', name: 'Shanghai', names: {}, origin: 'https://sh.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active', penaltyMs: 150 };
  const hk = { id: 'hk-1', name: 'Hong Kong', names: {}, origin: 'https://hk.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active', penaltyMs: 0 };
  const main = { id: 'main', name: 'Global', names: {}, origin: MAIN, pin: null, state: 'active', penaltyMs: 0 };
  const list = { serial: 1, regions: [sh, hk, main] };
  const device = { [sh.origin]: 20, [hk.origin]: 40, [main.origin]: 140 };

  // sh-1: effectiveRtt(20)+150 = 157.0 > hk-1 (14.0) and main (49.0).
  assert.deepEqual(fastestRegions(list, (region) => device[region.origin] ?? null), ['hk-1', 'main']);

  // Excluding hk-1 in repeated-failure cooldown selects ['main', 'sh-1'].
  assert.deepEqual(
    fastestRegions(list, (region) => device[region.origin] ?? null, 2, (region) => region.id === 'hk-1'),
    ['main', 'sh-1']);

  // Falling back when all measured active regions are cooling down still orders by composite score.
  assert.deepEqual(
    fastestRegions(list, (region) => device[region.origin] ?? null, 2, () => true),
    ['hk-1', 'main']);

  // rankRegions scores whole path by effectiveRtt + penaltyMs + failurePenalty.
  const legs = [
    { region: sh, hostRtt: 10 }, // total 30 -> 10.5 + 150 = 160.5
    { region: hk, hostRtt: 10 }, // total 50 -> 17.5 (+240 if 2 fails = 257.5)
    { region: main, hostRtt: 20 }, // total 160 -> 52.5 + 10 = 62.5
  ];
  assert.deepEqual(
    rankRegions(legs, (region) => device[region.origin] ?? null).map((r) => r.id),
    ['hk-1', 'main', 'sh-1']);
  assert.deepEqual(
    rankRegions(legs, (region) => device[region.origin] ?? null, (region) => (region.id === 'hk-1' ? 2 : 0)).map((r) => r.id),
    ['main', 'sh-1', 'hk-1']);
});

function rankedInput(overrides = {}) {
  const { hk, sh, main } = fixtureRegions();
  return {
    hostRegions: [
      { region: hk, hostRtt: 20 },
      { region: sh, hostRtt: 30 },
      { region: main, hostRtt: 5 },
    ],
    deviceRtt: () => null,
    hostUrls: [MAIN],
    main: MAIN,
    hasRelayToken: true,
    relayTokensFeature: true,
    isDrained: () => false,
    includeOfficial: true,
    preference: { kind: 'auto' },
    officialOrigin: (id) => (id === 'main' ? MAIN : { 'hk-1': hk.origin, 'sh-1': sh.origin }[id] ?? null),
    ...overrides,
  };
}

test('rankedEndpoints orders by whole path, pushes drained last and hoists the selection', () => {
  const { hk, sh } = fixtureRegions();
  const times = { [hk.origin]: 50, [sh.origin]: 40, [MAIN]: 60 };
  const input = rankedInput({ deviceRtt: (origin) => times[origin] ?? null });
  // full paths: hk 70, sh 70, main 65 → main first, the device leg breaks the tie.
  assert.deepEqual(rankedEndpoints(input), [MAIN, sh.origin, hk.origin]);
  const drained = rankedInput({
    deviceRtt: (origin) => times[origin] ?? null,
    isDrained: (origin) => origin === MAIN,
  });
  assert.deepEqual(rankedEndpoints(drained), [sh.origin, hk.origin, MAIN]);
  const chosen = rankedInput({
    deviceRtt: (origin) => times[origin] ?? null,
    preference: { kind: 'official', id: 'sh-1' },
  });
  assert.equal(rankedEndpoints(chosen)[0], sh.origin);
  const chosenMain = rankedInput({
    deviceRtt: (origin) => times[origin] ?? null,
    preference: { kind: 'official', id: 'main' },
  });
  assert.equal(rankedEndpoints(chosenMain)[0], MAIN);
});

test('rankedEndpoints orders healthy -> cooling-down -> draining by composite score and gates manual preference on health', () => {
  const { hk, sh } = fixtureRegions();
  const times = { [hk.origin]: 10, [sh.origin]: 40, [MAIN]: 110 };
  const base = rankedInput({
    deviceRtt: (origin) => times[origin] ?? null,
    hostRegions: [
      { region: { ...hk, penaltyMs: 0 }, hostRtt: 10 }, // total 20 -> 7.0
      { region: { ...sh, penaltyMs: 150 }, hostRtt: 10 }, // total 50 -> 17.5 + 150 = 167.5
      { region: { id: 'main', name: 'Global', names: {}, origin: MAIN, pin: null, state: 'active', penaltyMs: 0 }, hostRtt: 20 }, // total 130 -> 45.5
    ],
  });
  // Loaded sh-1 (167.5) ranks behind higher-RTT healthy main (45.5).
  assert.deepEqual(rankedEndpoints(base), [hk.origin, MAIN, sh.origin]);

  // Cooling down hk-1 puts it behind healthy nodes (tier 1), ahead of draining main (tier 2),
  // and suspends manual preference for cooling-down hk-1.
  const tiers = rankedInput({
    ...base,
    preference: { kind: 'official', id: 'hk-1' },
    isCoolingDown: (origin) => origin === hk.origin,
    isDrained: (origin) => origin === MAIN,
  });
  assert.deepEqual(rankedEndpoints(tiers), [sh.origin, hk.origin, MAIN]);

  // Per-host own preference is also suspended while own is cooling down.
  const ownUrl = 'https://own.example';
  const ownCooling = rankedInput({
    ...base,
    own: { url: ownUrl },
    ownDeviceRtt: 5,
    ownHostRtt: 5,
    routePreference: 'own',
    isCoolingDown: (origin) => origin === ownUrl,
  });
  assert.deepEqual(rankedEndpoints(ownCooling), [hk.origin, MAIN, sh.origin, ownUrl]);
});

test('rankedEndpoints falls back to host urls, gates tokens and keeps pinned regions', () => {
  const { hk, sh } = fixtureRegions();
  const noHostRegions = rankedInput({ hostRegions: null, hostUrls: ['https://yuyu-code-relay-eu.anzhiyu.com'] });
  assert.deepEqual(rankedEndpoints(noHostRegions), ['https://yuyu-code-relay-eu.anzhiyu.com', MAIN]);
  const untrusted = rankedInput({ hostRegions: null, hostUrls: ['https://evil.example.com'] });
  assert.deepEqual(rankedEndpoints(untrusted), [MAIN]);
  const noToken = rankedInput({ hostRegions: null, hasRelayToken: false, relayTokensFeature: true });
  assert.deepEqual(rankedEndpoints(noToken), [MAIN]);
  const legacyRelay = rankedInput({ hostRegions: null, hasRelayToken: false, relayTokensFeature: false });
  assert.deepEqual(rankedEndpoints(legacyRelay), [MAIN]);
  const off = rankedInput({ includeOfficial: false });
  assert.deepEqual(rankedEndpoints(off), []);
  const pinned = { id: 'pin-1', name: 'Pinned', names: {}, origin: 'https://203.0.113.7:7443', pin: 'AAAA', state: 'active' };
  const withPinned = rankedInput({
    hostRegions: [{ region: pinned, hostRtt: 1 }, { region: hk, hostRtt: 20 }, { region: sh, hostRtt: 30 }],
    deviceRtt: () => null,
  });
  // Certificate-pinned regions are dialed with SPKI pinning, not dropped.
  assert.equal(rankedEndpoints(withPinned).includes(pinned.origin), true);
});

test('measureRoundTrips measures every region with bounded concurrency', async () => {
  let running = 0;
  let peak = 0;
  const times = await measureRoundTrips(['a', 'b', 'c', 'd', 'e', 'f'], async (origin) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return origin === 'c' ? null : 10;
  }, 2);
  assert.equal(peak, 2);
  assert.equal(times.size, 6);
  assert.equal(times.get('c'), null);
  assert.equal(times.get('a'), 10);
});

// --- Device list merge ---

function listedHost(overrides = {}) {
  return {
    relayId: 'eh7ddx5bksrgcytl7bkai36se4',
    publicKey: encodeBase64Url(randomBytes(32)),
    name: 'Studio',
    platform: 'darwin',
    relays: [MAIN],
    ...overrides,
  };
}

function clientRow(overrides = {}) {
  return {
    id: 'client-1', kind: 'desktop', name: 'Studio', os: 'macOS', version: '1.0',
    lastUsedAt: 900, current: false, ...overrides,
  };
}

test('collectAccountHosts merges relays, drops paired keys and reports refusal kinds', async () => {
  const host = listedHost();
  const body = JSON.stringify({ hosts: [{ id: host.relayId, key: host.publicKey, name: host.name, platform: host.platform }] });
  const fetch = async (origin) => ({ status: 200, body: origin.includes('eu') ? JSON.stringify({ hosts: [] }) : body });
  const result = await collectAccountHosts([MAIN, 'https://yuyu-code-relay-eu.anzhiyu.com'], 'token', [], fetch);
  assert.equal(result.kind, 'listed');
  assert.equal(result.hosts.length, 1);
  assert.deepEqual(result.hosts[0].relays, [MAIN]);
  const everywhere = await collectAccountHosts([MAIN, 'https://yuyu-code-relay-eu.anzhiyu.com'], 'token', [],
    async () => ({ status: 200, body }));
  assert.deepEqual(everywhere.hosts[0].relays, [MAIN, 'https://yuyu-code-relay-eu.anzhiyu.com']);
  const paired = await collectAccountHosts([MAIN], 'token', [host.publicKey], fetch);
  assert.deepEqual(paired.hosts, []);
  const refused = await collectAccountHosts([MAIN], 'token', [], async () => ({ status: 401, body: '{}' }));
  assert.equal(refused.kind, 'signedOut');
  const down = await collectAccountHosts([MAIN], 'token', [], async () => null);
  assert.equal(down.kind, 'unavailable');
  const garbage = await collectAccountHosts([MAIN], 'token', [], async () => ({ status: 200, body: 'not json' }));
  assert.equal(garbage.kind, 'unavailable');
});

test('mergeAccountComputers matches by key and name, ranks connect first, offline last', () => {
  const now = 1000;
  const host = listedHost();
  const known = { id: 'known-1', publicKey: host.publicKey, name: 'Studio', platform: 'darwin' };
  const added = mergeAccountComputers([host], [clientRow()], [known], null, now);
  assert.equal(added.length, 1);
  assert.equal(added[0].state.kind, 'added');
  assert.equal(added[0].state.hostId, 'known-1');
  assert.equal(added[0].client.id, 'client-1');

  const connect = mergeAccountComputers([host], [clientRow()], [], null, now);
  assert.equal(connect[0].state.kind, 'connect');
  assert.equal(connect[0].state.host.relayId, host.relayId);

  const remoteOff = mergeAccountComputers([], [clientRow({ lastUsedAt: now - 1000 * 60 })], [], null, now);
  assert.equal(remoteOff[0].state.kind, 'remoteOff');
  const listedDown = mergeAccountComputers(null, [clientRow({ lastUsedAt: now - 1000 * 60 })], [], null, now);
  assert.equal(listedDown[0].state.kind, 'offline');
  const offline = mergeAccountComputers([], [clientRow({ lastUsedAt: now - 1000 * 600 })], [], null, now);
  assert.equal(offline[0].state.kind, 'offline');
  assert.equal(offline[0].state.lastSeen, now - 600000);

  // Phones, this device and unknown kinds never become rows.
  const phones = mergeAccountComputers([], [
    clientRow({ id: 'phone', kind: 'ios', name: 'Phone' }),
    clientRow({ id: 'me', current: true }),
    clientRow({ id: 'unknown', kind: undefined, name: 'Mystery' }),
  ], [], null, now);
  assert.equal(phones.length, 0);

  // A client known by name only is added, and one name never makes two rows.
  const byName = mergeAccountComputers([], [clientRow({ name: 'studio' }), clientRow({ id: 'client-2', name: 'Studio' })],
    [{ id: 'known-2', publicKey: encodeBase64Url(randomBytes(32)), name: 'STUDIO', platform: 'darwin' }], null, now);
  assert.equal(byName.length, 1);
  assert.equal(byName[0].state.kind, 'added');
  assert.equal(byName[0].state.hostId, 'known-2');

  // Rank order: connect, added, remoteOff, offline — stable inside a rank.
  const second = listedHost({ relayId: 'aeiscmkbkfqxdamrugy4dupb6e', name: 'Workshop' });
  const rows = mergeAccountComputers(
    [second, host],
    [clientRow(), clientRow({ id: 'idle', name: 'Idle', lastUsedAt: now - 1000 * 60 })],
    [], null, now);
  assert.deepEqual(rows.map((row) => row.state.kind), ['connect', 'connect', 'remoteOff']);
  assert.equal(rows[0].name, 'Workshop');

  // A paired host whose welcome named this account is added even when nothing lists it.
  const silent = mergeAccountComputers([], [], [
    { id: 'known-3', publicKey: encodeBase64Url(randomBytes(32)), name: 'Quiet', platform: 'linux', account: 'acc-1' },
    { id: 'known-4', publicKey: encodeBase64Url(randomBytes(32)), name: 'Other', platform: 'linux', account: 'acc-2' },
  ], 'acc-1', now);
  assert.deepEqual(silent.map((row) => row.name), ['Quiet']);
  assert.equal(silent[0].state.kind, 'added');
});

// --- Account service device endpoints ---

function serviceFixture() {
  const fixture = { requests: [], now: 100000, respond: null };
  const transport = {
    async request(path, method, headers, body) {
      const request = { path, method, headers, body };
      fixture.requests.push(request);
      if (fixture.respond) return fixture.respond(request);
      return { status: 200, body: '{}' };
    },
  };
  fixture.service = new AccountService(transport, () => fixture.now);
  return fixture;
}

const prepare = '/api/v1/me/clients/daemon/prepare';
const handoff = '/api/v1/me/clients/daemon/handoff';
const daemon = { name: 'Workshop', os: 'linux', arch: 'arm64', version: '1.2.3' };
const requestId = 'd1_' + 'a'.repeat(43);
const reservation = {
  familyId: '7a14f754-70c0-4ddd-9846-4458eb243f73', ticket: 't'.repeat(43),
  account: { id: 'account-id', email: 'test@example.invalid' }, subscription: { status: 'active' },
};
const delivery = { refresh_token: 'ycr_' + 'r'.repeat(43) };
const reply = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const approved = () => true;
const ready = async () => true;

async function daemonFixture() {
  const f = sessionFixture();
  await f.login();
  f.requests.length = 0;
  f.respond = async (path) => reply(path === prepare ? reservation : delivery);
  f.grant = (current = approved, canDeliver = ready) =>
    f.session.grantDaemon(daemon, 'new', requestId, current, canDeliver);
  return f;
}

test('daemon grant prepares metadata, rechecks the host, then delivers only the reservation', async () => {
  const f = await daemonFixture();
  const before = f.vault.value;
  let checked = 0;
  const grant = await f.grant(approved, async () => {
    checked++;
    return f.requests.length === 1;
  });
  assert.equal(checked, 1);
  assert.deepEqual(grant, {
    familyId: reservation.familyId, refreshToken: delivery.refresh_token,
    account: { ...reservation.account, name: null, avatarUrl: null }, subscription: 'active',
  });
  assert.equal(f.vault.value, before);
  assert.deepEqual(f.requests.map((r) => r.path), [prepare, handoff]);
  for (const r of f.requests) {
    assert.equal(r.method, 'POST');
    assert.equal(r.headers['Content-Type'], 'application/json');
    assert.equal(r.headers.Authorization, 'Bearer access-1');
  }
  assert.deepEqual(JSON.parse(f.requests[0].body), {
    mode: 'new', client_info: { ...daemon, kind: 'daemon', device_id: requestId },
  });
  assert.deepEqual(JSON.parse(f.requests[1].body), {
    familyId: reservation.familyId, ticket: reservation.ticket, action: 'deliver',
  });
});

test('daemon prepare uses a pending id and the existing mode, never an installation id', async () => {
  const f = serviceFixture();
  f.respond = async () => reply(reservation);
  const info = { ...daemon, name: ' Workshop ', version: null, user: ' test ', deviceId: 'ignored' };
  await f.service.prepareDaemon('access', info, 'existing', requestId);
  assert.deepEqual(JSON.parse(f.requests[0].body), {
    mode: 'existing', client_info: { ...daemon, version: null, user: 'test', kind: 'daemon', device_id: requestId },
  });
  for (const [mode, id] of [['reissue', requestId], ['new', 'installation-id'], ['new', requestId + 'x']]) {
    await assert.rejects(f.service.prepareDaemon('access', info, mode, id), { code: 'invalid_request' });
  }
  assert.equal(f.requests.length, 1);
});

test('daemon endpoints enforce exact status and separate preparation, delivery and discard replies', async () => {
  const f = serviceFixture();
  for (const response of [
    reply(reservation, 201), reply(null), { status: 200, body: '{' },
    reply({ ...reservation, ...delivery }), reply({ ...reservation, familyId: 'family' }),
    reply({ ...reservation, ticket: 'short' }), reply({ ...reservation, subscription: 'active' }),
    reply({ ...reservation, account: { ...reservation.account, name: 3 } }),
    reply({ ...reservation, account: { ...reservation.account, email: 'a'.repeat(321) } }),
  ]) {
    f.respond = async () => response;
    await assert.rejects(f.service.prepareDaemon('access', daemon, 'new', requestId), { code: 'service' });
  }
  for (const response of [reply(delivery, 201), reply({ ...delivery, ticket: reservation.ticket }),
    reply({ refresh_token: reservation.ticket }), reply({ refresh_token: 'ycr_bad' }), reply(null)]) {
    f.respond = async () => response;
    await assert.rejects(f.service.deliverDaemon('access', reservation), { code: 'service' });
  }
  f.respond = async () => reply({});
  await assert.rejects(f.service.discardDaemon('access', reservation), { code: 'service' });
});

test('daemon grant recognizes a revoked request only in a current prepare refusal', async () => {
  const revoked = { error: 'device_conflict', reason: 'request_revoked' };
  for (const [status, body, code, reason] of [
    [409, revoked, 'device_conflict', 'request_revoked'],
    [409, { error: 'device_conflict', detail: revoked }, 'device_conflict', ''],
    [409, { ...revoked, error: 'other' }, 'device_conflict', ''],
    [409, { ...revoked, error: 'device_limit', devices: 4, maxDevices: 4 }, 'device_limit', ''],
    [400, { error: 'invalid_request' }, 'invalid_request', ''],
    [500, revoked, 'service', ''], [403, { error: 'invalid_token' }, 'service', ''],
  ]) {
    const f = await daemonFixture();
    f.respond = async () => reply(body, status);
    await assert.rejects(f.grant(), (error) => {
      assert.ok(error instanceof AccountError);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.equal(error.reason, reason);
      if (code === 'device_limit') assert.deepEqual([error.devices, error.maxDevices], [4, 4]);
      return true;
    });
    assert.deepEqual(f.requests.map((r) => r.path), [prepare]);
    assert.equal(f.session.state.status, 'signedIn');
  }
});

test('daemon grant uses only the issuer to discard a reservation the host no longer needs', async () => {
  const f = await daemonFixture();
  f.respond = async (path) => path === prepare ? reply(reservation) : { status: 204, body: '' };
  await assert.rejects(f.grant(approved, async () => false), { code: 'cancelled' });
  assert.deepEqual(f.requests.map((r) => r.path), [prepare, handoff]);
  assert.equal(f.requests[1].headers.Authorization, f.requests[0].headers.Authorization);
  assert.deepEqual(JSON.parse(f.requests[1].body), {
    familyId: reservation.familyId, ticket: reservation.ticket, action: 'discard',
  });
});

test('daemon grant stops on a changed target, a mismatched owner or a replacement phone login', async () => {
  const f = await daemonFixture();
  await assert.rejects(f.grant(() => false), { code: 'cancelled' });
  assert.equal(f.requests.length, 0);
  f.respond = async () => reply({ ...reservation, account: { ...reservation.account, id: 'different' } });
  await assert.rejects(f.grant(), { code: 'cancelled' });
  assert.deepEqual(f.requests.map((r) => r.path), [prepare]);
  f.respond = async () => reply(reservation);
  let current = true;
  await assert.rejects(f.grant(() => current, async () => {
    current = false;
    return true;
  }), { code: 'cancelled' });
  assert.deepEqual(f.requests.map((r) => r.path), [prepare, prepare]);
  await assert.rejects(f.grant(approved, async () => {
    f.respond = null;
    await f.session.signOut();
    await f.login();
    return true;
  }), { code: 'cancelled' });
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(f.requests.some((r) => r.path === handoff), false);
});

test('daemon grant retries only the rejected step once on 401 invalid_token', async () => {
  for (const target of [prepare, handoff]) {
    const f = await daemonFixture();
    let rejected = false;
    f.respond = async (path) => {
      if (path === target && !rejected) {
        rejected = true;
        return reply({ error: 'invalid_token' }, 401);
      }
      if (path === '/api/oauth/token') return reply({ access_token: 'new', refresh_token: 'next', expires_in: 3600 });
      return reply(path === prepare ? reservation : delivery);
    };
    assert.equal((await f.grant()).refreshToken, delivery.refresh_token);
    assert.deepEqual(f.requests.map((r) => r.path), target === prepare
      ? [prepare, '/api/oauth/token', prepare, handoff]
      : [prepare, handoff, '/api/oauth/token', handoff]);
    const attempts = f.requests.filter((r) => r.path === target);
    assert.equal(attempts[0].body, attempts[1].body);
    assert.equal(attempts[1].headers.Authorization, 'Bearer new');
  }
});

test('daemon grant stops after one bearer refresh, even for a second 401 on the same step', async () => {
  for (const target of [prepare, handoff]) {
    const f = await daemonFixture();
    f.respond = async (path) => {
      if (path === target) return reply({ error: 'invalid_token' }, 401);
      if (path === '/api/oauth/token') return reply({ access_token: 'new', refresh_token: 'next', expires_in: 3600 });
      return reply(reservation);
    };
    await assert.rejects(f.grant(), { code: target === prepare ? 'invalid_token' : 'unconfirmed' });
    assert.deepEqual(f.requests.map((r) => r.path), target === prepare
      ? [prepare, '/api/oauth/token', prepare]
      : [prepare, handoff, '/api/oauth/token', handoff]);
    assert.equal(f.session.state.status, 'signedIn');
  }
});

test('daemon grant stops on lost prepare, late refusal or late delivery', async () => {
  for (const target of ['lost', 'stale', 'delivered']) {
    const f = await daemonFixture();
    let current = true;
    f.respond = async (path) => {
      if (target === 'lost') throw new Error('lost reply');
      if (target === 'delivered' && path === prepare) return reply(reservation);
      current = false;
      return path === handoff ? reply(delivery) : reply({ error: 'device_conflict', reason: 'request_revoked' }, 409);
    };
    const code = target === 'lost' ? 'network' : target === 'stale' ? 'cancelled' : 'unconfirmed';
    await assert.rejects(f.grant(() => current), { code, reason: '' });
    assert.deepEqual(f.requests.map((r) => r.path), target === 'delivered' ? [prepare, handoff] : [prepare]);
  }
});

test('daemon grant never treats a host check or failed discard as a revoked prepare', async () => {
  const f = await daemonFixture();
  f.respond = async (path) => path === prepare
    ? reply(reservation) : reply({ error: 'device_conflict', reason: 'request_revoked' }, 409);
  await assert.rejects(f.grant(approved, async () => {
    throw new AccountError('device_conflict', 'request_revoked', 409);
  }), { code: 'cancelled', reason: '' });
  assert.deepEqual(f.requests.map((r) => r.path), [prepare, handoff]);
  assert.equal(JSON.parse(f.requests[1].body).action, 'discard');
});

test('daemon grant never replays, discards or revokes an uncertain delivery', async () => {
  for (const response of [
    null, reply({ error: 'invalid_grant' }, 400), reply(delivery, 201),
    reply({ error: 'invalid_token' }, 500), reply({ error: 'device_conflict', reason: 'request_revoked' }, 409),
  ]) {
    const f = await daemonFixture();
    f.respond = async (path) => {
      if (path === prepare) return reply(reservation);
      if (!response) throw new Error('reply lost');
      return response;
    };
    await assert.rejects(f.grant(), { code: response?.status === 409 ? 'device_conflict' : 'unconfirmed', reason: '' });
    assert.deepEqual(f.requests.map((r) => r.path), [prepare, handoff]);
    assert.equal(f.session.state.status, 'signedIn');
  }
});

test('clients parse keeps unknown kinds, drops invalid rows, signOutClient deletes by id', async () => {
  const f = serviceFixture();
  f.respond = async () => ({
    status: 200,
    body: JSON.stringify({
      clients: [
        { id: 'a', kind: 'desktop', name: 'Studio', os: 'macOS', version: '1.0', lastUsedAt: '2026-11-30T10:00:00.000Z', current: false },
        { id: 'b', kind: 'quantum', name: 'Future', os: '', version: null, lastUsedAt: null, current: false },
        { id: 'c', kind: 'harmonyos', name: 'Phone', os: 'HarmonyOS', version: null, lastUsedAt: 'bad date', current: true },
        { name: 'no id' },
        'garbage',
      ],
    }),
  });
  const clients = await f.service.clients('access-token');
  assert.equal(clients.length, 3);
  assert.equal(clients[0].lastUsedAt, Date.parse('2026-11-30T10:00:00.000Z'));
  assert.equal(clients[1].kind, undefined);
  assert.equal(clients[2].lastUsedAt, null);
  assert.equal(clients[2].current, true);
  assert.equal(f.requests[0].method, 'GET');
  assert.equal(f.requests[0].headers.Authorization, 'Bearer access-token');

  f.respond = async () => ({ status: 204, body: '' });
  await f.service.signOutClient('access-token', 'client/x');
  assert.equal(f.requests.at(-1).method, 'DELETE');
  assert.equal(f.requests.at(-1).path, '/api/v1/me/clients/client%2Fx');

  const row = parseListedClient({ id: 'x', name: 'n', kind: 'daemon', lastUsedAt: '2026-11-30T10:00:00Z' });
  assert.equal(row.kind, 'daemon');
  assert.equal(parseListedClient({ id: '', name: 'n' }), null);
});

function sessionFixture() {
  const vault = {
    value: null,
    read() { return this.value; },
    write(value) { this.value = value; },
  };
  const crypto = {
    randomToken: (bytes) => randomBytes(bytes).toString('base64url'),
    challenge: async (verifier) => createHash('sha256').update(verifier).digest('base64url'),
  };
  const fixture = { vault, requests: [], now: 100000, states: [], respond: null };
  const reading = {
    account: { id: 'account-id', email: 'test@example.invalid', name: 'Test' },
    subscription: { status: 'active' },
  };
  const transport = {
    async request(path, method, headers, body) {
      fixture.requests.push({ path, method, headers, body });
      if (fixture.respond) return fixture.respond(path);
      const result = path === '/api/v1/me' ? reading :
        path === '/api/v1/relay/token' ? { token: `relay-${fixture.requests.length}`, expiresAt: fixture.now + 3600000 } :
        path === '/api/v1/me/clients' ? { clients: [] } :
        { access_token: `access-${fixture.requests.length}`, refresh_token: `refresh-${fixture.requests.length}`, expires_in: 3600 };
      return { status: 200, body: JSON.stringify(result) };
    },
  };
  fixture.service = new AccountService(transport, () => fixture.now);
  fixture.session = new AccountSession(fixture.service, vault, crypto,
    (state) => fixture.states.push(state), () => fixture.now);
  fixture.login = async () => {
    await fixture.session.signIn(
      { kind: 'harmonyos', name: 'Phone', os: 'HarmonyOS', arch: 'arm64', version: '0.0.1' },
      async () => {});
    const pending = JSON.parse(vault.value).pending;
    await fixture.session.completeSignIn(`com.anzhiyu.yuyucode.harmonyos:/signin/callback?state=${pending.state}&code=code`);
  };
  return fixture;
}

test('relay tokens are cached, renewed inside ten minutes of expiry and refreshed when refused', async () => {
  const f = sessionFixture();
  await f.login();
  const first = await f.session.relayToken();
  assert.ok(first !== null);
  const fetches = f.requests.filter((request) => request.path === '/api/v1/relay/token').length;
  const second = await f.session.relayToken();
  assert.equal(second.token, first.token);
  assert.equal(f.requests.filter((request) => request.path === '/api/v1/relay/token').length, fetches);
  // Inside the renewal window the held token is still usable during the exchange.
  f.now = first.expiresAt - 5 * 60 * 1000;
  assert.ok(await f.session.relayToken() === first);
  await new Promise(resolve => setImmediate(resolve));
  const renewed = await f.session.relayToken();
  assert.notEqual(renewed.token, first.token);
  // A refusal forces a fresh token even outside the window.
  f.now = 100000;
  const same = await f.session.relayToken('never-issued');
  assert.equal(same.token, renewed.token);
  const fresh = await f.session.relayToken(renewed.token);
  assert.notEqual(fresh.token, renewed.token);
});

test('session clients and signOutClient ride the authorized retry, signed out gives null', async () => {
  const f = sessionFixture();
  assert.equal(await f.session.clients(), null);
  await f.login();
  f.respond = async (path) => {
    if (path === '/api/v1/me/clients') {
      return {
        status: 200,
        body: JSON.stringify({ clients: [{ id: 'a', kind: 'desktop', name: 'Studio', os: '', version: null, lastUsedAt: null, current: false }] }),
      };
    }
    return { status: 200, body: JSON.stringify({ access_token: 'access-x', refresh_token: 'refresh-x', expires_in: 3600 }) };
  };
  const clients = await f.session.clients();
  assert.equal(clients.length, 1);
  f.respond = async () => ({ status: 204, body: '' });
  assert.equal(await f.session.signOutClient('a'), true);
  assert.equal(f.requests.at(-1).method, 'DELETE');
});

test('confirmSignOut propagates confirmation errors without signing out and honors cancel vs confirm', async () => {
  const f = sessionFixture();
  let called = 0;
  assert.equal(await f.session.confirmSignOut(async () => { called++; return true; }), false);
  assert.equal(called, 0);

  await f.login();
  f.requests.length = 0;
  assert.equal(await f.session.confirmSignOut(async () => false), false);
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(f.requests.length, 0);

  await assert.rejects(
    f.session.confirmSignOut(async () => { throw Object.assign(new Error('Parameter error.'), { code: 401 }); }),
    (error) => error.code === 401,
  );
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(f.requests.length, 0);

  assert.equal(await f.session.confirmSignOut(async () => true), true);
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(f.requests.at(-1).path, '/api/oauth/revoke');
});

// --- Discovery pairing state machine ---

function transportPair() {
  const make = () => {
    const transport = {
      frameHandler: null,
      closeHandler: null,
      peer: null,
      closed: false,
      send(frame) {
        if (this.closed) throw new Error('Transport closed');
        queueMicrotask(() => {
          if (!this.peer.closed && this.peer.frameHandler) this.peer.frameHandler(frame.slice());
        });
        return Promise.resolve();
      },
      close() {
        if (this.closed) return;
        this.closed = true;
        const handler = this.closeHandler;
        const peer = this.peer;
        queueMicrotask(() => {
          if (handler) handler(1000, 'closed');
          if (!peer.closed) {
            peer.closed = true;
            if (peer.closeHandler) peer.closeHandler(1000, 'closed');
          }
        });
      },
      onFrame(handler) { this.frameHandler = handler; },
      onClose(handler) { this.closeHandler = handler; },
    };
    return transport;
  };
  const a = make();
  const b = make();
  a.peer = b;
  b.peer = a;
  return { device: a, host: b };
}

const HOST_RELAY_ID = 'eh7ddx5bksrgcytl7bkai36se4';

async function discoveryHostFixture({ closeReason = null, bareCloseOnCommit = false, compression = undefined } = {}) {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const pair = transportPair();
  const received = [];
  const hostNonce = crypto.randomBytes(32);
  let handshake = null;
  let hostChannel = null;
  let deviceNonceSeen = null;
  const fixture = {
    deviceTransport: pair.device,
    deviceKey,
    hostNonce,
    received,
    hello: null,
    welcome: {
      type: 'welcome', protocol: 4,
      host: { name: 'Studio', platform: 'darwin', version: '1.2.3' },
      device: { id: 'device-1', name: 'Phone' }, role: 'owner', terminal: false,
      features: [], addresses: [{ host: '192.168.1.8', port: 47821 }], account: 'acc-1',
    },
    deviceNonce: () => deviceNonceSeen,
    handshakeHash: () => (handshake !== null && handshake.finished ? handshake.handshakeHash : null),
    async code() {
      return pairCode(fixture.handshakeHash(), hostNonce, deviceNonceSeen);
    },
  };
  const respond = async (value) => {
    if (value.type === 'pair-commit') {
      if (closeReason !== null) {
        await hostChannel.send({ kind: 'json', value: { type: 'closing', reason: closeReason } });
        pair.host.close();
        return;
      }
      if (bareCloseOnCommit) {
        pair.host.close();
        return;
      }
      await hostChannel.send({ kind: 'json', value: { type: 'pair-nonce', nonce: encodeBase64Url(hostNonce) } });
    } else if (value.type === 'pair-reveal') {
      deviceNonceSeen = decodeBase64Url(value.nonce);
    } else if (value.type === 'hello') {
      fixture.hello = value;
    } else if (value.type === 'pair-confirm') {
      await hostChannel.send({ kind: 'json', value: fixture.welcome });
    }
  };
  const pump = async (frame) => {
    if (handshake === null) {
      handshake = await NoiseHandshake.create({
        pattern: 'IK', role: 'responder', staticKey: hostKey, prologue: DISCOVER_PROLOGUE,
      });
    }
    if (!handshake.finished) {
      await handshake.readMessage(frame);
      const reply = await handshake.writeMessage();
      hostChannel = new EncryptedChannel(await handshake.split(), {
        write(bytes) {
          return pair.host.send(bytes);
        },
        message(message) {
          if (message.kind !== 'json') return;
          received.push(message.value);
          void respond(message.value);
        },
        end() {},
      }, compression !== undefined ? { compression } : {});
      await pair.host.send(reply);
      return;
    }
    await hostChannel.receive(frame);
  };
  pair.host.onFrame((frame) => {
    pump(frame).catch(() => {});
  });
  pair.host.onClose(() => {});
  fixture.earlyWelcome = () => hostChannel.send({ kind: 'json', value: fixture.welcome });
  fixture.accountHost = {
    relayId: HOST_RELAY_ID, publicKey: encodeBase64Url(hostKey.publicKey),
    name: 'Studio', platform: 'darwin', relays: [MAIN],
  };
  return fixture;
}

async function until(condition, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for the pairing flow');
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

test('account discovery pairing runs commit, reveal, compare and welcome end to end', async () => {
  const fixture = await discoveryHostFixture();
  const steps = [];
  const pairing = new AccountPairing(
    fixture.accountHost, fixture.deviceKey,
    () => ({
      type: 'hello', protocol: { min: 1, max: 4 },
      client: { kind: 'harmonyos', version: '0.0.1', platform: 'HarmonyOS' },
      device: { name: 'Phone', model: 'test' },
    }),
    async () => ({ transport: fixture.deviceTransport, origin: MAIN }),
    (step) => steps.push(step));
  const running = pairing.run();
  await until(() => steps.some((step) => step.kind === 'compare'));
  const comparing = steps.find((step) => step.kind === 'compare' && !step.matched);
  assert.ok(comparing !== undefined, JSON.stringify(steps));
  // The code the device shows is the one the host computes from the same transcript.
  assert.equal(comparing.code, await fixture.code());
  assert.match(comparing.code, /^\d{6}$/);
  assert.equal(fixture.received[0].type, 'pair-commit');
  assert.equal(fixture.received[1].type, 'pair-reveal');
  assert.equal(fixture.received[2].type, 'hello');
  assert.equal(fixture.hello.device.name, 'Phone');
  await pairing.confirm(true);
  await until(() => steps.some((step) => step.kind === 'added'));
  const added = steps.find((step) => step.kind === 'added');
  assert.ok(added !== undefined, JSON.stringify(steps));
  assert.equal(added.host.name, 'Studio');
  assert.equal(added.host.platform, 'darwin');
  assert.equal(added.host.version, '1.2.3');
  assert.equal(added.host.account, 'acc-1');
  assert.equal(added.host.lastRelay, MAIN);
  assert.equal(added.host.relay.id, HOST_RELAY_ID);
  assert.deepEqual(added.host.relay.urls, [MAIN]);
  assert.equal(added.host.hostKey, fixture.accountHost.publicKey);
  assert.deepEqual(added.host.addresses, [{ host: '192.168.1.8', port: 47821 }]);
  assert.deepEqual(steps.map((step) => step.kind), ['connecting', 'compare', 'compare', 'added']);
  assert.equal(steps[2].matched, true);
  assert.equal(fixture.received.at(-1).type, 'pair-confirm');
  await running;
});

test('account discovery pairing inflates a compressed welcome over 1 KiB', async () => {
  const compression = {
    async deflate(body) {
      return new Uint8Array(deflateRawSync(body));
    },
    async inflate(body, limit) {
      const out = new Uint8Array(inflateRawSync(body));
      return out.length > limit ? null : out;
    },
  };
  const fixture = await discoveryHostFixture({ compression });
  fixture.welcome = {
    type: 'welcome',
    protocol: 4,
    host: { name: 'WorkStation', platform: 'win32', version: '0.1.107' },
    device: { id: 'device-1', name: 'Tablet' },
    role: 'owner',
    terminal: true,
    features: [
      'bytes', 'load', 'tool-output-append', 'structured-diff', 'session-list-delta',
      'archived-sessions-lazy', 'device-list-watch', 'session-scope', 'response-stream',
      'data-lane', 'file-transfer', 'host-fs', 'push', 'web-push', 'relay-regions',
      'standby', 'p2p', 'p2p-data', 'reverse-hosts',
    ],
    addresses: Array.from({ length: 16 }, (_, i) => ({ host: `192.168.${i + 1}.42`, port: 47821 })),
    relay: {
      id: HOST_RELAY_ID,
      urls: [MAIN, 'https://cn.yuyu-code-relay.anzhiyu.com', 'https://sg.yuyu-code-relay.anzhiyu.com'],
      groups: ['official', 'community'],
      policy: { mode: 'priority', order: ['official', 'community'] },
    },
    resume: 'resume-token-0123456789abcdef0123456789abcdef',
    account: 'acc-1',
    clientId: 'client-workstation-0123456789abcdef',
  };
  assert.ok(Buffer.byteLength(JSON.stringify(fixture.welcome)) > 1024);
  const steps = [];
  const pairing = new AccountPairing(
    fixture.accountHost,
    fixture.deviceKey,
    () => ({
      type: 'hello', protocol: { min: 1, max: 4 },
      client: { kind: 'harmonyos', version: '0.1.25', platform: 'HarmonyOS' },
      device: { name: 'Tablet', model: 'test' },
    }),
    async () => ({ transport: fixture.deviceTransport, origin: MAIN }),
    (step) => steps.push(step),
    undefined, compression,
  );
  const running = pairing.run();
  await until(() => steps.some((step) => step.kind === 'compare'));
  await pairing.confirm(true);
  await until(() => steps.some((step) => step.kind === 'added' || step.kind === 'failed'));
  const added = steps.find((step) => step.kind === 'added');
  assert.ok(added !== undefined, `Expected added step, got: ${JSON.stringify(steps)}`);
  assert.equal(added.host.name, 'WorkStation');
  assert.equal(added.host.platform, 'win32');
  assert.equal(added.host.version, '0.1.107');
  assert.equal(added.host.addresses.length, 16);
  await running;
});

test('a closing reason before the nonce fails pairing with its mapped failure', async () => {
  for (const [reason, failure] of [['busy', 'busy'], ['other_account', 'other_account'], ['remote_off', 'host_offline'], ['unknown', 'void']]) {
    const fixture = await discoveryHostFixture({ closeReason: reason });
    const steps = [];
    const pairing = new AccountPairing(
      fixture.accountHost, fixture.deviceKey,
      () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '0', platform: 'test' } }),
      async () => ({ transport: fixture.deviceTransport, origin: MAIN }),
      (step) => steps.push(step));
    await pairing.run();
    const failed = steps.find((step) => step.kind === 'failed');
    assert.ok(failed !== undefined, reason);
    assert.equal(failed.failure, failure, reason);
  }
  assert.equal(accountClosingFailure('cooling_down'), 'cooling_down');
  assert.equal(accountClosingFailure('rejected'), 'rejected');
  assert.equal(accountClosingFailure('stopping'), 'host_offline');
});

test('a bare close during account confirmation reports incomplete pairing', async () => {
  const fixture = await discoveryHostFixture();
  const steps = [];
  const pairing = new AccountPairing(
    fixture.accountHost, fixture.deviceKey,
    () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '0', platform: 'test' } }),
    async () => ({ transport: fixture.deviceTransport, origin: MAIN }),
    (step) => steps.push(step));
  const running = pairing.run();
  await until(() => steps.some((step) => step.kind === 'compare'));
  fixture.deviceTransport.peer.close();
  await running;
  assert.deepEqual(steps.at(-1), { kind: 'failed', failure: 'confirmation_incomplete' });
});

test('a bare close before account confirmation reports void', async () => {
  const fixture = await discoveryHostFixture({ bareCloseOnCommit: true });
  const steps = [];
  const pairing = new AccountPairing(
    fixture.accountHost, fixture.deviceKey,
    () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '0', platform: 'test' } }),
    async () => ({ transport: fixture.deviceTransport, origin: MAIN }),
    (step) => steps.push(step));
  await pairing.run();
  assert.equal(steps.some((step) => step.kind === 'compare'), false);
  assert.deepEqual(steps.at(-1), { kind: 'failed', failure: 'void' });
});

test('confirming on a disconnected transport reports incomplete pairing', async () => {
  const fixture = await discoveryHostFixture();
  const steps = [];
  const pairing = new AccountPairing(
    fixture.accountHost, fixture.deviceKey,
    () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '0', platform: 'test' } }),
    async () => ({ transport: fixture.deviceTransport, origin: MAIN }),
    (step) => steps.push(step));
  const running = pairing.run();
  await until(() => steps.some((step) => step.kind === 'compare'));
  fixture.deviceTransport.send = () => Promise.reject(new Error('Transport closed'));
  await pairing.confirm(true);
  await running;
  assert.equal(steps.some((step) => step.kind === 'compare' && step.matched), false);
  assert.deepEqual(steps.at(-1), { kind: 'failed', failure: 'confirmation_incomplete' });
});

test('rejecting the comparison or cancelling ends the pairing without a host', async () => {
  const fixture = await discoveryHostFixture();
  const steps = [];
  const pairing = new AccountPairing(
    fixture.accountHost, fixture.deviceKey,
    () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '0', platform: 'test' } }),
    async () => ({ transport: fixture.deviceTransport, origin: MAIN }),
    (step) => steps.push(step));
  const running = pairing.run();
  await until(() => steps.some((step) => step.kind === 'compare'));
  await pairing.confirm(false);
  await until(() => steps.some((step) => step.kind === 'failed'));
  const failed = steps.find((step) => step.kind === 'failed');
  assert.ok(failed !== undefined);
  assert.equal(failed.failure, 'void');
  await running;

  const cancelled = await discoveryHostFixture();
  const more = [];
  const second = new AccountPairing(
    cancelled.accountHost, cancelled.deviceKey,
    () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '0', platform: 'test' } }),
    async () => ({ transport: cancelled.deviceTransport, origin: MAIN }),
    (step) => more.push(step));
  const pending = second.run();
  await until(() => more.some((step) => step.kind === 'compare'));
  second.cancel();
  await pending;
  assert.equal(more.some((step) => step.kind === 'added'), false);
});

test('an unreachable dial fails with its pairing failure before any step past connecting', async () => {
  const steps = [];
  const pairing = new AccountPairing(
    { relayId: HOST_RELAY_ID, publicKey: encodeBase64Url(randomBytes(32)), name: 'X', platform: 'linux', relays: [MAIN] },
    await currentCryptoPrimitives().generateX25519KeyPair(),
    () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '0', platform: 'test' } }),
    async () => { throw new AccountPairingUnreached('host_offline'); },
    (step) => steps.push(step));
  await pairing.run();
  assert.deepEqual(steps.map((step) => step.kind), ['connecting', 'failed']);
  assert.equal(steps[1].failure, 'host_offline');
});

// --- Relay dialing for discovery ---

function dialerFixture(plan) {
  const calls = [];
  return {
    calls,
    dialer: {
      async dialDirect() { throw new Error('no direct in discovery'); },
      async dialRelay(origin, hostId, token) {
        calls.push({ origin, hostId, token });
        const outcome = plan(origin, token, calls.length);
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    },
  };
}

function fakeTransport() {
  return {
    send: async () => {},
    close() {},
    onFrame() {},
    onClose() {},
  };
}

test('dialAccountHost joins the first answering relay and refreshes a forbidden token once', async () => {
  const host = { relayId: HOST_RELAY_ID, publicKey: '', name: 'X', platform: 'linux', relays: [MAIN, 'https://yuyu-code-relay-eu.anzhiyu.com'] };
  const good = fakeTransport();
  const { calls, dialer } = dialerFixture((origin, token) => {
    if (token === 'tok1') return new HostClosedError('forbidden');
    return good;
  });
  let refusals = [];
  const result = await dialAccountHost(host, dialer, {
    timeout: 500, stagger: 20,
    async getRelayToken(refused) {
      refusals.push(refused);
      return refused === '' ? 'tok1' : 'tok2';
    },
  });
  assert.equal(result.transport, good);
  assert.equal(calls[0].token, 'tok1');
  assert.equal(calls.some((call) => call.token === 'tok2'), true);
  assert.deepEqual(refusals, ['', 'tok1']);

  const { dialer: noTokenDialer } = dialerFixture(() => good);
  await assert.rejects(
    dialAccountHost(host, noTokenDialer, { async getRelayToken() { return null; } }),
    (error) => error instanceof AccountPairingUnreached && error.failure === 'signed_out');

  const { dialer: offlineDialer } = dialerFixture(() => new HostClosedError('offline'));
  await assert.rejects(
    dialAccountHost(host, offlineDialer, { timeout: 200, stagger: 10, async getRelayToken() { return 'tok'; } }),
    (error) => error.failure === 'host_offline');

  const { dialer: deadDialer } = dialerFixture(() => new Error('connection refused'));
  await assert.rejects(
    dialAccountHost(host, deadDialer, { timeout: 200, stagger: 10, async getRelayToken() { return 'tok'; } }),
    (error) => error.failure === 'unreachable');

  const { dialer: forbiddenDialer } = dialerFixture(() => new HostClosedError('forbidden'));
  await assert.rejects(
    dialAccountHost(host, forbiddenDialer, { timeout: 200, stagger: 10, async getRelayToken(refused) { return refused === '' ? 'tok' : 'tok'; } }),
    (error) => error.failure === 'wrong_account');
});

test('account pairing confines the main relay credential to a main-only dial', async () => {
  const host = { relayId: HOST_RELAY_ID, publicKey: '', name: 'X', platform: 'linux', relays: [MAIN] };
  const { dialer, calls } = dialerFixture(() => fakeTransport());
  const options = {
    async getRelayToken() { return 'scoped'; },
    async getMainRelayToken() { return 'main-only'; },
  };
  await dialAccountHost(host, dialer, options);
  host.relays = ['https://yuyu-code-relay-eu.anzhiyu.com', MAIN];
  await dialAccountHost(host, dialer, options);
  assert.deepEqual(calls.map(call => [call.origin, call.token]), [[MAIN, 'main-only'], ['https://yuyu-code-relay-eu.anzhiyu.com', 'scoped']]);
});

// --- HostConnection relay dialing: endpoint resolution, forbidden retry, drain ---

function hangingTransport() {
  return {
    send: async () => {},
    close() {},
    onFrame() {},
    onClose() {},
  };
}

async function connectionFixture() {
  const { HostConnection } = await import('../main/ets/index.ts');
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const key = encodeBase64Url(hostKey.publicKey);
  const host = {
    id: key, hostKey: key, name: 'Studio', platform: 'linux', version: '1.0.0', route: 'direct',
    addresses: [], relay: { id: HOST_RELAY_ID, urls: [MAIN] },
  };
  return { HostConnection, host, deviceKey };
}

test('resolveRelayEndpoints replaces the welcome urls and untrusted origins are filtered', async () => {
  const { HostConnection, host, deviceKey } = await connectionFixture();
  const calls = [];
  const dialer = {
    async dialDirect() { throw new Error('no direct'); },
    async dialRelay(url, id, token) {
      calls.push({ url, token });
      return hangingTransport();
    },
  };
  const connection = new HostConnection(dialer, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    getRelayToken: async () => 'account-token',
    resolveRelayEndpoints: () => ['https://hk.yuyu-code-relay.anzhiyu.com', 'https://evil.example.com', MAIN],
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  const pending = connection.connect(host, deviceKey).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 30));
  connection.disconnect();
  await pending;
  assert.equal(calls.length >= 1, true);
  assert.equal(calls[0].url, 'https://hk.yuyu-code-relay.anzhiyu.com');
  assert.equal(calls[0].token, 'account-token');
  await new Promise((resolve) => setTimeout(resolve, 2100));
  assert.equal(calls.every((call) => call.url !== 'https://evil.example.com'), true);
});

test('a forbidden relay close refreshes the relay token and redials once', async () => {
  const { HostConnection, host, deviceKey } = await connectionFixture();
  const calls = [];
  const dialer = {
    async dialDirect() { throw new Error('no direct'); },
    async dialRelay(url, id, token) {
      calls.push({ url, token });
      if (token === 'tok1') {
        throw new HostClosedError('forbidden');
      }
      return hangingTransport();
    },
  };
  const asked = [];
  const connection = new HostConnection(dialer, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    getRelayToken: async (refused) => {
      asked.push(refused);
      return refused === 'tok1' ? 'tok2' : 'tok1';
    },
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  const pending = connection.connect(host, deviceKey).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 50));
  connection.disconnect();
  await pending;
  assert.deepEqual(asked, [undefined, 'tok1']);
  assert.deepEqual(calls.map((call) => call.token), ['tok1', 'tok2']);
});

test('a refused token without a fresher one does not redial', async () => {
  const { HostConnection, host, deviceKey } = await connectionFixture();
  const calls = [];
  const dialer = {
    async dialDirect() { throw new Error('no direct'); },
    async dialRelay(url, id, token) {
      calls.push({ url, token });
      throw new HostClosedError('forbidden');
    },
  };
  const connection = new HostConnection(dialer, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    getRelayToken: async () => 'same-token',
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  const pending = connection.connect(host, deviceKey).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 50));
  connection.disconnect();
  await pending;
  assert.equal(calls.length, 1);
});

test('explicit owner pins and unverified IP relays never receive account credentials', async () => {
  for (const owner of ['https://192.0.2.11:7443', 'https://owner.example', MAIN]) {
    const { HostConnection, host, deviceKey } = await connectionFixture();
    const pin = encodeBase64Url(new Uint8Array(32));
    host.relay.own = { url: owner, pin };
    const calls = [];
    let asked = 0;
    const connection = new HostConnection({
      async dialRelay(url, id, token, onDrain, expectedPin) {
        calls.push({ url, token, expectedPin });
        throw new HostClosedError('forbidden');
      },
    }, {
      appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
      getRelayToken: async () => { asked++; return 'fixture-relay-token'; },
      getRelayPin: () => pin,
      resolveRelayEndpoints: () => [owner],
    }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
    await assert.rejects(connection.connect(host, deviceKey));
    assert.deepEqual(calls, [{ url: owner, token: null, expectedPin: pin }]);
    assert.equal(asked, 0);
  }
  const { HostConnection, host, deviceKey } = await connectionFixture();
  let asked = 0;
  let dialed = false;
  const connection = new HostConnection({ async dialRelay() { dialed = true; } }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    getRelayToken: async () => { asked++; return 'fixture-relay-token'; },
    resolveRelayEndpoints: () => ['https://192.0.2.12:7443'],
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  await assert.rejects(connection.connect(host, deviceKey), /No reachable host routes/);
  assert.equal(asked, 0);
  assert.equal(dialed, false);
});

test('official nodes with pins from the verified list receive only the relay token', async () => {
  const { HostConnection, host, deviceKey } = await connectionFixture();
  const origin = 'https://192.0.2.12:7443';
  let called = false;
  const connection = new HostConnection({
    async dialRelay(url, id, token, onDrain, pin) {
      called = true;
      assert.equal(url, origin);
      assert.equal(token, 'fixture-relay-token');
      assert.equal(pin, undefined);
      throw new HostClosedError('offline');
    },
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    getRelayToken: async () => 'fixture-relay-token',
    getRelayPin: url => url === origin ? encodeBase64Url(new Uint8Array(32)) : null,
    resolveRelayEndpoints: () => [origin],
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  await assert.rejects(connection.connect(host, deviceKey));
  assert.equal(called, true);
});

test('discovery refuses untrusted origins before obtaining a token', async () => {
  let asked = false;
  const host = { relayId: HOST_RELAY_ID, relays: ['https://owner.example', 'https://192.0.2.3:7443'] };
  await assert.rejects(dialAccountHost(host, {}, {
    async getRelayToken() { asked = true; return 'fixture-relay-token'; },
  }), error => error.failure === 'unreachable');
  assert.equal(asked, false);
});

test('a fast failed discovery relay advances once and stale stagger timers never redial', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let finish;
  const joined = new Promise(resolve => { finish = resolve; });
  const host = { relayId: HOST_RELAY_ID, relays: [MAIN, 'https://yuyu-code-relay-eu.anzhiyu.com'] };
  const pending = dialAccountHost(host, {
    async dialRelay(origin) {
      calls.push(origin);
      if (origin === MAIN) throw new HostClosedError('offline');
      return joined;
    },
  }, { getRelayToken: async () => 'fixture-relay-token', stagger: 20, timeout: 500 });
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  assert.equal(calls.length, 2);
  t.mock.timers.tick(40);
  await Promise.resolve();
  assert.deepEqual(calls, host.relays);
  finish(fakeTransport());
  await pending;
});

test('account pairing preserves welcome relay changes and rejects an unsupported protocol', async () => {
  for (const valid of [true, false]) {
    const f = await discoveryHostFixture();
    const own = { url: 'https://192.0.2.14:7443', pin: encodeBase64Url(new Uint8Array(32)) };
    f.welcome.relay = { id: HOST_RELAY_ID, urls: [MAIN], own };
    if (!valid) f.welcome.protocol = 99;
    const steps = [];
    const pairing = new AccountPairing(f.accountHost, f.deviceKey,
      () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '1', platform: 'test' } }),
      async () => ({ transport: f.deviceTransport, origin: MAIN }), step => steps.push(step));
    const running = pairing.run();
    await until(() => steps.some(step => step.kind === 'compare'));
    await pairing.confirm(true);
    await running;
    const added = steps.find(step => step.kind === 'added');
    if (valid) assert.deepEqual(added.host.relay.own, own);
    else {
      assert.equal(added, undefined);
      assert.equal(steps.at(-1).failure, 'void');
    }
  }
});

test('the relay drain callback reaches the connection options', async () => {
  const { HostConnection, host, deviceKey } = await connectionFixture();
  let captured = null;
  const dialer = {
    async dialDirect() { throw new Error('no direct'); },
    async dialRelay(url, id, token, onDrain) {
      captured = onDrain;
      return hangingTransport();
    },
  };
  const drained = [];
  const connection = new HostConnection(dialer, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    getRelayToken: async () => 'account-token',
    onRelayDrain: (origin) => drained.push(origin),
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  const pending = connection.connect(host, deviceKey).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 30));
  connection.disconnect();
  await pending;
  assert.equal(typeof captured, 'function');
  captured(MAIN);
  assert.deepEqual(drained, [MAIN]);
});

// --- iOS-replicated dialRelays, cold-start ranking, and renewal resilience ---

test('dialRelays fails over immediately, staggers silent endpoints, cancels losers, and ranks verdicts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const endpoints = [
    { origin: 'https://a.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true },
    { origin: 'https://b.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true },
    { origin: 'https://c.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true },
  ];
  const started = [];
  const aborted = [];
  const attempts = [];
  let releaseB;
  let closedB = false;
  const winner = fakeTransport();

  const resultPromise = dialRelays({
    endpoints,
    timeoutMs: 10000,
    staggerMs: 2000,
    open: (ep, signal) => {
      started.push(ep.origin);
      signal.onCancel(() => aborted.push(ep.origin));
      if (ep.origin === endpoints[0].origin) return Promise.reject(new Error('DNS failed'));
      if (ep.origin === endpoints[1].origin) {
        return new Promise(resolve => { releaseB = resolve; });
      }
      return Promise.resolve(winner);
    },
    attempted: (origin, outcome) => attempts.push([origin, outcome]),
  });

  // Endpoint 0 fails fast -> endpoint 1 starts immediately without waiting 2000ms.
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(started, [endpoints[0].origin, endpoints[1].origin]);
  assert.deepEqual(attempts, [[endpoints[0].origin, 'unreachable']]);

  // Endpoint 1 hangs -> endpoint 2 starts at 2000ms and wins, aborting endpoint 1.
  t.mock.timers.tick(1999);
  await Promise.resolve();
  assert.equal(started.length, 2);
  t.mock.timers.tick(1);
  const result = await resultPromise;
  assert.equal(result.kind, 'joined');
  assert.equal(result.relay, endpoints[2].origin);
  assert.equal(result.transport, winner);
  assert.equal(aborted.includes(endpoints[1].origin), true);
  assert.deepEqual(attempts, [[endpoints[0].origin, 'unreachable'], [endpoints[2].origin, 'joined']]);

  // Late transport from cancelled endpoint 1 is closed immediately.
  releaseB({ ...fakeTransport(), close() { closedB = true; } });
  await Promise.resolve();
  assert.equal(closedB, true);
});

test('dialRelays keeps a late credential refusal without changing the winner or reporting owner failures', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const official = { origin: MAIN, pin: null, sendsToken: true };
  const sponsor = { origin: 'https://node.example', pin: 'node-pin', sendsToken: true, node: 'node' };
  const own = { origin: 'https://own.example', pin: 'own-pin', sendsToken: false, own: true };
  const winner = { origin: 'https://joined.example', pin: null, sendsToken: true };
  for (const reason of ['unauthorized', 'forbidden', 'offline']) {
    const replies = new Map([official, sponsor, own].map(endpoint => [endpoint, Promise.withResolvers()]));
    const reports = [];
    const joined = fakeTransport();
    const result = dialRelays({
      endpoints: [official, sponsor, own, winner], timeoutMs: 1000, staggerMs: 10,
      open: endpoint => endpoint === winner ? Promise.resolve(joined) : replies.get(endpoint).promise,
      credentialRefused: endpoint => reports.push([endpoint.origin, 'rejected']),
      attempted: (origin, attempt) => reports.push([origin, attempt]),
    });
    for (let i = 0; i < 3; i++) t.mock.timers.tick(10);
    assert.equal((await result).transport, joined);
    for (const reply of replies.values()) reply.reject(new HostClosedError(reason));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reports, [
      [winner.origin, 'joined'],
      ...(reason === 'offline' ? [] : [[official.origin, 'rejected'], [sponsor.origin, 'refusedNodeToken']]),
    ]);
  }
});

test('dialRelays verdict prefers forbidden > refusal > offline > unreachable and isolates own-relay 4403', async () => {
  const own = { origin: 'https://own.example', pin: null, sendsToken: false };
  const off1 = { origin: 'https://a.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true };
  const off2 = { origin: 'https://b.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true };

  // Own-relay 4403 maps to unauthorized alone, never forbidden, and does not mask official offline in mixed dials.
  const ownOnly = await dialRelays({
    endpoints: [own],
    timeoutMs: 1000,
    open: () => Promise.reject(new HostClosedError('forbidden')),
  });
  assert.deepEqual(ownOnly, { kind: 'refused', reason: 'unauthorized' });

  const mixedOffline = await dialRelays({
    endpoints: [own, off1],
    timeoutMs: 1000,
    open: ep => Promise.reject(new HostClosedError(ep === own ? 'forbidden' : 'offline')),
  });
  assert.deepEqual(mixedOffline, { kind: 'offline' });

  const mixedOwn4401 = await dialRelays({
    endpoints: [own, off1],
    timeoutMs: 1000,
    open: ep => Promise.reject(new HostClosedError(ep === own ? 'unauthorized' : 'offline')),
  });
  assert.deepEqual(mixedOwn4401, { kind: 'offline' });

  // Official 4401 (unauthorized) surfaces as unauthorized so callers refresh the official token once.
  const official4401 = await dialRelays({
    endpoints: [off1, off2],
    timeoutMs: 1000,
    open: ep => Promise.reject(new HostClosedError(ep === off1 ? 'offline' : 'unauthorized')),
  });
  assert.deepEqual(official4401, { kind: 'unauthorized' });

  // Official forbidden beats offline and too_many.
  const forbidden = await dialRelays({
    endpoints: [off1, off2],
    timeoutMs: 1000,
    open: ep => Promise.reject(new HostClosedError(ep === off1 ? 'too_many' : 'forbidden')),
  });
  assert.deepEqual(forbidden, { kind: 'forbidden' });

  // All answering offline yields offline even when another relay is unreachable.
  const offline = await dialRelays({
    endpoints: [off1, off2],
    timeoutMs: 1000,
    open: ep => Promise.reject(ep === off1 ? new Error('unreachable') : new HostClosedError('offline')),
  });
  assert.deepEqual(offline, { kind: 'offline' });

  // Parent CancelSignal aborts in-flight dial with RelayDialCancelledError.
  const controller = new CancelController();
  let cancelled = false;
  const pending = dialRelays({
    endpoints: [off1],
    timeoutMs: 5000,
    signal: controller.signal,
    open: (_ep, signal) => new Promise(() => { signal.onCancel(() => { cancelled = true; }); }),
  });
  controller.abort();
  await assert.rejects(pending, error => error instanceof RelayDialCancelledError);
  assert.equal(cancelled, true);
});

test('dialRelays counts started silent endpoints as unreachable on timeout, once each, and reports nothing on outside cancel', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = { origin: 'https://a.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true };
  const b = { origin: 'https://b.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true };
  const c = { origin: 'https://c.yuyu-code-relay.anzhiyu.com', pin: null, sendsToken: true };

  // 1. One silent endpoint with timeout shorter than stagger: only the started endpoint is reported once.
  const singleAttempted = [];
  const single = dialRelays({
    endpoints: [a, b],
    timeoutMs: 1000,
    staggerMs: 2000,
    open: () => new Promise(() => {}),
    attempted: (origin, outcome) => singleAttempted.push([origin, outcome]),
  });
  t.mock.timers.tick(1000);
  assert.deepEqual(await single, { kind: 'unreachable' });
  assert.deepEqual(singleAttempted, [[a.origin, 'unreachable']]);

  // 2. Two started silent endpoints (third never started): both started endpoints reported once on timeout.
  const twoAttempted = [];
  const two = dialRelays({
    endpoints: [a, b, c],
    timeoutMs: 3000,
    staggerMs: 2000,
    open: () => new Promise(() => {}),
    attempted: (origin, outcome) => twoAttempted.push([origin, outcome]),
  });
  t.mock.timers.tick(2000);
  t.mock.timers.tick(1000);
  assert.deepEqual(await two, { kind: 'unreachable' });
  assert.deepEqual(twoAttempted, [[a.origin, 'unreachable'], [b.origin, 'unreachable']]);

  // 3. External CancelController.abort() before timeout reports nothing.
  const cancelAttempted = [];
  const controller = new CancelController();
  const cancelledDial = dialRelays({
    endpoints: [a, b],
    timeoutMs: 5000,
    staggerMs: 2000,
    signal: controller.signal,
    open: () => new Promise(() => {}),
    attempted: (origin, outcome) => cancelAttempted.push([origin, outcome]),
  });
  t.mock.timers.tick(2500);
  controller.abort();
  await assert.rejects(cancelledDial, error => error instanceof RelayDialCancelledError);
  assert.deepEqual(cancelAttempted, []);

  // 4. Endpoint failing right before or on the timeout tick is reported at most once.
  const raceAttempted = [];
  let rejectA;
  const race = dialRelays({
    endpoints: [a, b],
    timeoutMs: 2500,
    staggerMs: 2000,
    open: ep => ep === a ? new Promise((_res, rej) => { rejectA = rej; }) : new Promise(() => {}),
    attempted: (origin, outcome) => raceAttempted.push([origin, outcome]),
  });
  t.mock.timers.tick(2000);
  rejectA(new Error('reset'));
  await Promise.resolve();
  t.mock.timers.tick(500);
  assert.deepEqual(await race, { kind: 'unreachable' });
  assert.deepEqual(raceAttempted, [[a.origin, 'unreachable'], [b.origin, 'unreachable']]);
});

test('rankedEndpoints rotates all-cooling regions by least recent failure sequence', () => {
  const rA = { id: 'a', name: 'A', names: {}, origin: 'https://a.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active' };
  const rB = { id: 'b', name: 'B', names: {}, origin: 'https://b.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active' };
  const rC = { id: 'c', name: 'C', names: {}, origin: 'https://c.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active' };
  const seq = { [MAIN]: 4, [rA.origin]: 3, [rB.origin]: 1, [rC.origin]: 2 };
  // rA has a measured host leg (fullScore known), while rB/rC do not; when all are cooling down,
  // least-recently-failed (rB, then rC, then rA, then MAIN) still goes first so rB/rC are not starved.
  const order = rankedEndpoints(rankedInput({
    hostRegions: [{ region: rA, hostRtt: 10 }, { region: rB, hostRtt: null }, { region: rC, hostRtt: null }],
    hostUrls: [rA.origin, rB.origin, rC.origin],
    hasRelayToken: true,
    deviceRtt: origin => origin === rA.origin ? 10 : 40,
    isCoolingDown: () => true,
    lastFailureSequence: origin => seq[origin] ?? 0,
  }));
  assert.deepEqual(order, [rB.origin, rC.origin, rA.origin, MAIN]);
});

test('rankedEndpoints prioritizes lastRelay, includes verified cold-start pinned lastRelayRegion, and honors excluding', () => {
  const pinned = { id: 'cn-1', name: 'Shanghai', names: {}, origin: 'https://203.0.113.50:34945', pin: 'AAAA', state: 'active' };
  const withLastDomain = rankedEndpoints(rankedInput({
    hostRegions: null,
    hostUrls: [MAIN, 'https://hk.yuyu-code-relay.anzhiyu.com'],
    lastRelay: 'https://hk.yuyu-code-relay.anzhiyu.com',
  }));
  assert.deepEqual(withLastDomain, ['https://hk.yuyu-code-relay.anzhiyu.com', MAIN]);

  const coldStartPinned = rankedEndpoints(rankedInput({
    hostRegions: null,
    hostUrls: [MAIN],
    lastRelay: pinned.origin,
    lastRelayRegion: pinned,
    hasRelayToken: true,
  }));
  assert.deepEqual(coldStartPinned, [pinned.origin, MAIN]);

  // Without a scoped relay token, cold-start pinned lastRelayRegion is never dialed.
  const noTokenPinned = rankedEndpoints(rankedInput({
    hostRegions: null,
    hostUrls: [MAIN],
    lastRelay: pinned.origin,
    lastRelayRegion: pinned,
    hasRelayToken: false,
  }));
  assert.deepEqual(noTokenPinned, [MAIN]);

  const excluded = rankedEndpoints(rankedInput({
    hostRegions: null,
    hostUrls: [MAIN, 'https://hk.yuyu-code-relay.anzhiyu.com'],
    excluding: MAIN,
  }));
  assert.deepEqual(excluded, ['https://hk.yuyu-code-relay.anzhiyu.com']);
});

test('AccountSession.relayToken keeps a still-valid held token on transient renewal failure', async () => {
  const f = sessionFixture();
  await f.login();
  const initial = await f.session.relayToken();
  assert.ok(initial !== null);
  // Enter the 10-minute renewal window while more than 30s remain.
  f.now = initial.expiresAt - 5 * 60 * 1000;
  f.respond = async path => path === '/api/v1/relay/token' ? { status: 503, body: '{}' } : { status: 200, body: '{}' };
  const kept = await f.session.relayToken();
  assert.equal(kept?.token, initial.token);
  assert.equal(f.session.hasRelayToken, true);
  // Within 30s of expiry a failed renewal clears the expiring token.
  f.now = initial.expiresAt - 20 * 1000;
  const expired = await f.session.relayToken();
  assert.equal(expired, null);
  assert.equal(f.session.hasRelayToken, false);
});

test('rankedEndpoints guards hostname prefix matching against IP literals and untrusted domains and supports per-host routePreference', () => {
  const ipNode = { id: 'cn-1', name: 'Shanghai', names: {}, origin: 'https://203.0.113.50:34945', pin: 'AAAA', state: 'active' };
  const hk = { id: 'hk-1', name: 'Hong Kong', names: {}, origin: 'https://hk.yuyu-code-relay.anzhiyu.com', pin: null, state: 'active' };
  const own = { url: 'https://own.example:7443', pin: encodeBase64Url(new Uint8Array(32)) };

  // Region ID '203' must NOT match IPv4 first octet of 203.0.113.50!
  const ipGuard = rankedEndpoints(rankedInput({
    hostRegions: [{ region: ipNode, hostRtt: 80 }, { region: hk, hostRtt: 10 }],
    deviceRtt: origin => origin === hk.origin ? 10 : 80,
    preference: { kind: 'official', id: '203' },
    officialOrigin: () => null,
  }));
  assert.equal(ipGuard[0], hk.origin);

  // Region ID 'relay' must NOT match main relay hostname prefix.
  const mainPrefixGuard = rankedEndpoints(rankedInput({
    hostRegions: [{ region: hk, hostRtt: 5 }],
    deviceRtt: origin => origin === hk.origin ? 5 : 100,
    preference: { kind: 'official', id: 'relay' },
    officialOrigin: () => null,
  }));
  assert.equal(mainPrefixGuard[0], hk.origin);

  // Per-host routePreference: 'own' hoists own even if official is faster or globally preferred.
  const preferOwn = rankedEndpoints(rankedInput({
    hostRegions: [{ region: hk, hostRtt: 5 }],
    deviceRtt: () => 5,
    own,
    ownDeviceRtt: 80,
    ownHostRtt: 80,
    preference: { kind: 'official', id: 'hk-1' },
    routePreference: 'own',
  }));
  assert.equal(preferOwn[0], own.url);

  // Per-host routePreference: 'official' puts official ahead of faster own and ignores global own preference.
  const preferOfficial = rankedEndpoints(rankedInput({
    hostRegions: [{ region: hk, hostRtt: 40 }],
    deviceRtt: () => 40,
    own,
    ownDeviceRtt: 1,
    ownHostRtt: 1,
    preference: { kind: 'own', origin: own.url },
    routePreference: 'official',
  }));
  assert.equal(preferOfficial[0], hk.origin);
  assert.equal(preferOfficial.at(-1), own.url);
});

test('collectAccountHosts and dialAccountHost preserve verified SPKI pins for bare-IP regional nodes', async () => {
  const host = listedHost();
  const cnOrigin = 'https://47.77.214.74:34945';
  const cnPin = encodeBase64Url(new Uint8Array(32).fill(5));
  const body = JSON.stringify({ hosts: [{ id: host.relayId, key: host.publicKey, name: host.name, platform: host.platform }] });
  const collected = await collectAccountHosts(
    [{ url: cnOrigin, pin: cnPin }, { url: MAIN }],
    'scoped-token',
    [],
    async origin => ({ status: 200, body: origin === cnOrigin ? body : body }),
  );
  assert.equal(collected.kind, 'listed');
  assert.equal(collected.hosts.length, 1);
  assert.deepEqual(collected.hosts[0].relays, [cnOrigin, MAIN]);
  assert.deepEqual(collected.hosts[0].relayEndpoints, [{ url: cnOrigin, pin: cnPin }, { url: MAIN }]);

  const dialed = [];
  const good = fakeTransport();
  const res = await dialAccountHost(collected.hosts[0], {
    async dialDirect() { throw new Error('no direct'); },
    async dialRelay(origin, relayId, token, _onDrain, expectedPin, opts) {
      dialed.push({ origin, relayId, token, expectedPin, officialPin: opts?.officialPin });
      return good;
    },
  }, {
    getRelayToken: async () => 'scoped-token',
    getMainRelayToken: async () => 'main-only-token',
    getRelayPin: origin => origin === cnOrigin ? cnPin : null,
  });
  assert.equal(res.origin, cnOrigin);
  assert.deepEqual(dialed, [{
    origin: cnOrigin, relayId: host.relayId, token: 'scoped-token', expectedPin: undefined, officialPin: cnPin,
  }]);

  // Mismatched pin against current verified region list is rejected.
  const staleHost = { ...collected.hosts[0], relays: [cnOrigin], relayEndpoints: [{ url: cnOrigin, pin: cnPin }] };
  await assert.rejects(dialAccountHost(staleHost, { async dialRelay() { return good; } }, {
    getRelayToken: async () => 'scoped-token',
    getRelayPin: () => encodeBase64Url(new Uint8Array(32).fill(9)),
  }), err => err instanceof AccountPairingUnreached && err.failure === 'unreachable');
});

test('AccountPairing via bare-IP regional node preserves official relay classification', async () => {
  const f = await discoveryHostFixture();
  const cnOrigin = 'https://47.77.214.74:34945';
  f.accountHost.relays = [cnOrigin];
  const steps = [];
  const pairing = new AccountPairing(
    f.accountHost, f.deviceKey,
    () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '1', platform: 'test' } }),
    async () => ({ transport: f.deviceTransport, origin: cnOrigin }),
    step => steps.push(step),
  );
  const running = pairing.run();
  await until(() => steps.some(step => step.kind === 'compare'));
  await pairing.confirm(true);
  await running;
  const added = steps.find(step => step.kind === 'added');
  assert.ok(added !== undefined);
  assert.equal(added.host.lastRelay, cnOrigin);
  assert.deepEqual(added.host.relay.urls, [MAIN]);
  assert.equal(isOwnRelay(added.host.relay, MAIN), false);
});

test('healPairedHostRelay updates offline host official relay metadata and preserves own relay', () => {
  const pubKey = encodeBase64Url(randomBytes(32));
  const otherKey = encodeBase64Url(randomBytes(32));
  const ownPin = encodeBase64Url(new Uint8Array(32).fill(3));
  const cnOrigin = 'https://47.77.214.74:34945';
  const discovered = {
    relayId: 'bbbbbbbbbbbbbbbbbbbbbbbbbb',
    publicKey: pubKey,
    name: 'Desktop',
    platform: 'linux',
    relays: [cnOrigin, MAIN],
  };

  // Mismatched publicKey never heals.
  assert.equal(healPairedHostRelay({
    id: otherKey, hostKey: otherKey, name: 'Other', platform: 'linux', version: '1', route: 'direct', addresses: [],
  }, discovered), null);

  // LAN-only paired host gains official relay metadata and fast lastRelay.
  const fromLan = healPairedHostRelay({
    id: pubKey, hostKey: pubKey, name: 'Desktop', platform: 'linux', version: '1', route: 'direct', addresses: [],
  }, discovered);
  assert.equal(fromLan.changed, true);
  assert.equal(fromLan.host.relay.id, 'bbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.deepEqual(fromLan.host.relay.urls, [MAIN]);
  assert.equal(fromLan.host.lastRelay, cnOrigin);

  // Legacy own-only host keeps its own relay + pin while adding official relay.
  const fromLegacyOwn = healPairedHostRelay({
    id: pubKey, hostKey: pubKey, name: 'Desktop', platform: 'linux', version: '1', route: 'relay', addresses: [],
    relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: ['https://own.example:7443'], pin: ownPin },
    relayPreference: 'own',
  }, { ...discovered, relays: [cnOrigin] });
  assert.equal(fromLegacyOwn.changed, true);
  assert.equal(fromLegacyOwn.host.relay.id, 'bbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.deepEqual(fromLegacyOwn.host.relay.urls, [MAIN]);
  assert.deepEqual(fromLegacyOwn.host.relay.own, { url: 'https://own.example:7443', pin: ownPin });
  assert.equal(fromLegacyOwn.host.relay.pin, undefined);
  assert.equal(fromLegacyOwn.host.lastRelay, cnOrigin);
  assert.equal(fromLegacyOwn.host.lastRelayOwn, false);
  assert.equal(fromLegacyOwn.host.relayPreference, 'own');
});

test('dialAccountHost refreshes official token once on 4401 unauthorized and maps persistent 4401 to signed_out', async () => {
  const host = { relayId: HOST_RELAY_ID, publicKey: '', name: 'X', platform: 'linux', relays: [MAIN, 'https://yuyu-code-relay-eu.anzhiyu.com'] };
  const good = fakeTransport();
  const { calls, dialer } = dialerFixture((_origin, token) => {
    if (token === 'stale-tok') return new HostClosedError('unauthorized');
    return good;
  });
  const refusals = [];
  const joined = await dialAccountHost(host, dialer, {
    timeout: 500, stagger: 20,
    async getRelayToken(refused) {
      refusals.push(refused);
      return refused === '' ? 'stale-tok' : 'fresh-tok';
    },
  });
  assert.equal(joined.transport, good);
  assert.deepEqual(refusals, ['', 'stale-tok']);
  assert.equal(calls.some((c) => c.token === 'fresh-tok'), true);

  const { dialer: alwaysUnauth } = dialerFixture(() => new HostClosedError('unauthorized'));
  await assert.rejects(
    dialAccountHost(host, alwaysUnauth, {
      timeout: 200, stagger: 10,
      async getRelayToken(refused) { return refused === '' ? 'stale-tok' : 'stale-tok'; },
    }),
    (error) => error instanceof AccountPairingUnreached && error.failure === 'signed_out',
  );
});

async function pendingAccountDial(t, origin, { replacement = 'fresh', own = false } = {}) {
  const first = Promise.withResolvers();
  const requests = [];
  const attempts = [];
  const credential = async refused => {
    requests.push(refused);
    return refused ? replacement : 'initial';
  };
  const accountSession = {
    sessionGeneration: 1, state: { status: 'signedIn', reading: { account: { id: 'owner' } } },
    relayToken: async refused => ({ token: await credential(refused) }),
  };
  const { store } = openApp(new Map(), {
    accountSession, deviceKey: async () => ({}), deviceInfo: { marketName: 'Phone' },
    relayRegions: {
      relayOn: true, mainCredential: credential, dialed() {},
      relayCredentialCheck: () => ({ canSend: () => true, refused() {} }),
    },
    HarmonyTransportDialer: class {
      async dialRelay(_url, _id, token, _drain, _pin, options) {
        attempts.push({ token, signal: options.signal });
        if (attempts.length === 1) return first.promise;
        throw new Error('Unexpected redial');
      }
    },
  });
  t.after(() => store.closePairingSheet());
  const host = { relayId: HOST_RELAY_ID, platform: 'linux', relays: [origin], own };
  await store.pairWithComputer({ state: { kind: 'connect', host } });
  await until(() => attempts.length === 1);
  return { store, accountSession, first, attempts, requests };
}

test('cancelling account pairing stops the dial before a late 4401 can refresh or retry', async t => {
  const f = await pendingAccountDial(t, MAIN);
  f.store.closePairingSheet();
  const aborted = f.attempts[0].signal.aborted;
  f.first.reject(new HostClosedError('unauthorized'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.requests, ['']);
  assert.equal(f.attempts.length, 1);
  assert.equal(aborted, true);
  assert.equal(f.store.pairing.active, false);
});

test('cancelling account pairing also stops a pending owner relay dial', async t => {
  const f = await pendingAccountDial(t, 'https://owner.example', { own: true });
  f.store.closePairingSheet();
  assert.equal(f.attempts[0].signal.aborted, true);
  assert.deepEqual(f.requests, []);
});

for (const origin of [MAIN, 'https://yuyu-code-relay-eu.anzhiyu.com']) {
  test(`account pairing cannot request a replacement login's token after 4401 at ${origin}`, async t => {
    const f = await pendingAccountDial(t, origin);
    f.accountSession.sessionGeneration++;
    f.first.reject(new HostClosedError('unauthorized'));
    await until(() => f.store.pairing.step === 'error');
    assert.deepEqual(f.requests, ['']);
    assert.equal(f.attempts.length, 1);
  });

  test(`account pairing discards a token returned after the login changes at ${origin}`, async t => {
    const refresh = Promise.withResolvers();
    const f = await pendingAccountDial(t, origin, { replacement: refresh.promise });
    f.first.reject(new HostClosedError('unauthorized'));
    await until(() => f.requests.length === 2);
    f.accountSession.sessionGeneration++;
    refresh.resolve('replacement');
    await until(() => f.store.pairing.step === 'error');
    assert.deepEqual(f.attempts.map(a => a.token), ['initial']);
  });
}

test('HostConnection refreshes official 4401 once, isolates own 4401/4403 and drain, and avoids dialed race', async () => {
  const { HostConnection, host, deviceKey } = await connectionFixture();
  const cnOrigin = 'https://47.77.214.74:34945';
  const cnPin = encodeBase64Url(new Uint8Array(32).fill(5));
  const ownOrigin = 'https://own.example:7443';
  const ownPin = encodeBase64Url(new Uint8Array(32).fill(6));

  // 1) Official 4401 triggers one fetchToken(refused) refresh; dial-time pin drop still reports onRelayAttempted.
  let pinKnown = true;
  const attempts = [];
  const tokenCalls = [];
  const dialLog = [];
  const officialConn = new HostConnection({
    async dialDirect() { throw new Error('no direct'); },
    async dialRelay(origin, _id, token) {
      dialLog.push({ origin, token });
      if (origin === cnOrigin && token === 'tok-1') {
        // Simulate a concurrent list refresh dropping the pin while dialing.
        pinKnown = false;
        throw new Error('connect timeout');
      }
      if (origin === MAIN && token === 'tok-1') {
        throw new HostClosedError('unauthorized');
      }
      throw new HostClosedError('offline');
    },
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    isOfficialRelayAllowed: () => true,
    getRelayPin: origin => origin === cnOrigin && pinKnown ? cnPin : null,
    prepareRelayToken: async refused => {
      tokenCalls.push(refused ?? '');
      return refused === 'tok-1' ? 'tok-2' : 'tok-1';
    },
    resolveRelayTargets: () => [
      { origin: cnOrigin, pin: cnPin, sendsToken: true },
      { origin: MAIN, pin: null, sendsToken: true },
    ],
    onRelayAttempted: (origin, outcome) => attempts.push([origin, outcome]),
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  await assert.rejects(officialConn.connect(host, deviceKey), err => err instanceof HostClosedError && err.reason === 'offline');
  assert.deepEqual(tokenCalls, ['', 'tok-1']);
  assert.equal(dialLog.some(d => d.origin === MAIN && d.token === 'tok-2'), true);
  // Even though pinKnown flipped false mid-dial, target.sendsToken preserved the official attempt report.
  assert.equal(attempts.some(([origin, outcome]) => origin === cnOrigin && outcome === 'unreachable'), true);

  // 2) Own-relay 4401/4403 never triggers token refresh and never masks official offline; own drain reports official=false.
  const ownTokenCalls = [];
  const drains = [];
  const dualHost = { ...host, relay: { id: HOST_RELAY_ID, urls: [MAIN], own: { url: ownOrigin, pin: ownPin } } };
  const mixedConn = new HostConnection({
    async dialDirect() { throw new Error('no direct'); },
    async dialRelay(origin, _id, _token, onDrain) {
      onDrain?.(origin);
      if (origin === ownOrigin) throw new HostClosedError('unauthorized');
      throw new HostClosedError('offline');
    },
  }, {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'test' },
    isOfficialRelayAllowed: () => true,
    prepareRelayToken: async refused => {
      ownTokenCalls.push(refused ?? '');
      return 'tok-official';
    },
    resolveRelayTargets: () => [
      { origin: ownOrigin, pin: ownPin, sendsToken: false },
      { origin: MAIN, pin: null, sendsToken: true },
    ],
    onRelayDrain: (origin, official) => drains.push([origin, official]),
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  await assert.rejects(mixedConn.connect(dualHost, deviceKey), err => err instanceof HostClosedError && err.reason === 'offline');
  assert.deepEqual(ownTokenCalls, ['']);
  assert.deepEqual(drains, [[ownOrigin, false], [MAIN, true]]);
});

test('RegionListCache parses and serializes bounded forwardedSigned entries while staying backwards-compatible', () => {
  const mk = i => ({ key: 'r1', payload: `payload_${i}`, signature: `sig_${i}` });
  const legacy = parseRegionCache(JSON.stringify({ version: 1, signed: mk(0), etag: '"e0"', serial: 2 }));
  assert.equal(legacy.serial, 2);
  assert.equal(legacy.forwardedSigned, undefined);

  const many = Array.from({ length: MAX_FORWARDED_SIGNED_LISTS + 3 }, (_, i) => mk(i + 1));
  const encoded = serializeRegionCache({
    version: 1,
    signed: mk(0),
    etag: null,
    serial: 5,
    forwardedSigned: many,
  });
  const parsed = parseRegionCache(encoded);
  assert.ok(parsed !== null);
  assert.equal(parsed.serial, 5);
  assert.equal(parsed.forwardedSigned.length, MAX_FORWARDED_SIGNED_LISTS);
  // Keeps the newest MAX_FORWARDED_SIGNED_LISTS entries.
  assert.equal(parsed.forwardedSigned[0].payload, 'payload_4');
  assert.equal(parsed.forwardedSigned.at(-1).payload, `payload_${MAX_FORWARDED_SIGNED_LISTS + 3}`);
  // The sponsors' serial is kept beside the official one; without a sound one, the rest still holds.
  assert.equal(legacy.sponsorSerial, undefined);
  const cache = { version: 1, signed: mk(0), etag: null, serial: 5 };
  assert.equal(parseRegionCache(serializeRegionCache({ ...cache, sponsorSerial: 0 })).sponsorSerial, 0);
  for (const sponsorSerial of [null, '7', -2, 1.5]) {
    const kept = parseRegionCache(JSON.stringify({ ...cache, sponsorSerial }));
    assert.equal(kept.serial, 5);
    assert.equal(kept.sponsorSerial, undefined);
  }
  // Non-array forwardedSigned is rejected.
  assert.equal(parseRegionCache(JSON.stringify({ version: 1, signed: null, etag: null, serial: 1, forwardedSigned: 'bad' })), null);
});


test('Own relay discovery distinguishes status codes, excludes paired hosts and protects keys', async () => {
  const hostA = listedHost({ name: 'MacMini', platform: 'darwin' });
  const hostB = listedHost({ relayId: 'aeiscmkbkfqxdamrugy4dupb6e', name: 'LinuxBox', platform: 'linux' });
  const ownOrigin = 'https://relay.my-corp.test:7443';
  const ownPin = encodeBase64Url(new Uint8Array(32).fill(7));
  const accessKey = `krk_${encodeBase64Url(new Uint8Array(32).fill(9))}`;
  const body = JSON.stringify({
    hosts: [
      { id: hostA.relayId, key: hostA.publicKey, name: hostA.name, platform: hostA.platform },
      { id: hostB.relayId, key: hostB.publicKey, name: hostB.name, platform: hostB.platform },
    ],
  });

  const seen = [];
  const listed = await collectOwnRelayHosts(
    { url: ownOrigin, pin: ownPin },
    accessKey,
    [hostA.publicKey],
    async (origin, key) => {
      seen.push({ origin, key });
      return { status: 200, body };
    },
  );
  assert.equal(listed.kind, 'listed');
  assert.equal(listed.hosts.length, 1);
  assert.equal(listed.hosts[0].relayId, hostB.relayId);
  assert.equal(listed.hosts[0].own, true);
  assert.equal(listed.hosts[0].ownRelayOrigin, ownOrigin);
  assert.equal(isOwnRelayDiscoveredHost(listed.hosts[0]), true);
  assert.deepEqual(listed.hosts[0].relayEndpoints, [{ url: ownOrigin, pin: ownPin, own: true }]);
  assert.deepEqual(seen, [{ origin: ownOrigin, key: accessKey }]);

  const mapped = mapOwnRelayHostsToComputers(listed.hosts, []);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].state.kind, 'connect');

  // 401 / 403 -> keyRefused；404 / 501 -> unsupported；null / 500 -> unreachable
  assert.deepEqual(
    await collectOwnRelayHosts({ url: ownOrigin }, accessKey, [], async () => ({ status: 401, body: '' })),
    { kind: 'keyRefused' },
  );
  assert.deepEqual(
    await collectOwnRelayHosts({ url: ownOrigin }, accessKey, [], async () => ({ status: 403, body: '' })),
    { kind: 'keyRefused' },
  );
  assert.deepEqual(
    await collectOwnRelayHosts({ url: ownOrigin }, accessKey, [], async () => ({ status: 404, body: '' })),
    { kind: 'unsupported' },
  );
  assert.deepEqual(
    await collectOwnRelayHosts({ url: ownOrigin }, accessKey, [], async () => ({ status: 501, body: '' })),
    { kind: 'unsupported' },
  );
  assert.deepEqual(
    await collectOwnRelayHosts({ url: ownOrigin }, accessKey, [], async () => null),
    { kind: 'unreachable' },
  );

  let leakedCalls = 0;
  const spyFetch = async () => { leakedCalls++; return { status: 200, body }; };
  assert.deepEqual(await collectOwnRelayHosts({ url: MAIN }, accessKey, [], spyFetch), { kind: 'unreachable' });
  assert.deepEqual(await collectOwnRelayHosts({ url: 'https://hk.yuyu-code-relay.anzhiyu.com' }, accessKey, [], spyFetch), { kind: 'unreachable' });
  assert.deepEqual(await collectOwnRelayHosts({ url: 'http://relay.my-corp.test' }, accessKey, [], spyFetch), { kind: 'unreachable' });
  assert.deepEqual(await collectOwnRelayHosts({ url: ownOrigin, pin: 'bad-pin' }, accessKey, [], spyFetch), { kind: 'unreachable' });
  assert.equal(leakedCalls, 0);

  const saved = {
    id: hostB.publicKey,
    hostKey: hostB.publicKey,
    name: 'LinuxBox',
    platform: 'linux',
    version: '1.0',
    route: 'direct',
    addresses: [],
  };
  assert.equal(healPairedHostRelay(saved, listed.hosts[0]), null);
});

test('Own relay dialing preserves the pin and never requests an official token', async () => {
  const ownOrigin = 'https://relay.my-corp.test:7443';
  const ownPin = encodeBase64Url(new Uint8Array(32).fill(4));
  const ownHost = {
    relayId: HOST_RELAY_ID,
    publicKey: encodeBase64Url(randomBytes(32)),
    name: 'DevBox',
    platform: 'linux',
    relays: [ownOrigin],
    relayEndpoints: [{ url: ownOrigin, pin: ownPin, own: true }],
    own: true,
    ownRelayOrigin: ownOrigin,
  };

  let tokenAsked = 0;
  let officialDialedReported = 0;
  const calls = [];
  const good = fakeTransport();
  const dialer = {
    async dialDirect() { throw new Error('no direct'); },
    async dialRelay(origin, relayId, token, _onDrain, expectedPin, opts) {
      calls.push({ origin, relayId, token, expectedPin, officialPin: opts?.officialPin });
      return good;
    },
  };

  const joined = await dialAccountHost(ownHost, dialer, {
    getRelayToken: async () => { tokenAsked++; return 'official-secret'; },
    getMainRelayToken: async () => { tokenAsked++; return 'official-main'; },
    onRelayAttempted: () => { officialDialedReported++; },
  });
  assert.equal(joined.transport, good);
  assert.equal(joined.origin, ownOrigin);
  assert.equal(tokenAsked, 0);
  assert.equal(officialDialedReported, 0);
  assert.deepEqual(calls, [{
    origin: ownOrigin,
    relayId: HOST_RELAY_ID,
    token: null,
    expectedPin: ownPin,
    officialPin: undefined,
  }]);

  await assert.rejects(
    dialOwnRelayHost(ownHost, {
      async dialDirect() { throw new Error('no direct'); },
      async dialRelay() { throw new HostClosedError('forbidden'); },
    }),
    (err) => err instanceof AccountPairingUnreached && err.failure === 'unreachable',
  );

  await assert.rejects(
    dialOwnRelayHost(ownHost, {
      async dialDirect() { throw new Error('no direct'); },
      async dialRelay() { throw new HostClosedError('offline'); },
    }),
    (err) => err instanceof AccountPairingUnreached && err.failure === 'host_offline',
  );

  let badDialed = 0;
  await assert.rejects(
    dialOwnRelayHost(
      { ...ownHost, relays: [MAIN], relayEndpoints: [{ url: MAIN, own: true }] },
      { async dialDirect() {}, async dialRelay() { badDialed++; return good; } },
    ),
    (err) => err instanceof AccountPairingUnreached && err.failure === 'unreachable',
  );
  await assert.rejects(
    dialOwnRelayHost(
      { ...ownHost, relayEndpoints: [{ url: ownOrigin, pin: 'invalid-pin', own: true }] },
      { async dialDirect() {}, async dialRelay() { badDialed++; return good; } },
    ),
    (err) => err instanceof AccountPairingUnreached && err.failure === 'unreachable',
  );
  assert.equal(badDialed, 0);
});

test('withdrawals survive a quick account switch, including a dial still waiting to join', async () => {
  const origin = 'https://relay.corp.test';
  let account = 'one';
  const access = new OwnRelayAccess(() => true, () => account);
  let closed = 0;
  const held = Promise.withResolvers();
  let signal;
  const joining = access.dial({ async dialRelay(_url, _id, _token, _drain, _pin, options) {
    signal = options.signal;
    return held.promise;
  } }, origin, HOST_RELAY_ID);
  const open = await access.dial({ dialRelay: async () => ({ ...fakeTransport(), close() { closed++; } }) },
    origin, HOST_RELAY_ID);
  open.onClose(() => access.refresh());
  account = 'two';
  access.refresh();
  account = 'one';
  assert.equal(signal.aborted, true);
  assert.equal(open.relayCurrent(), false);
  held.resolve({ ...fakeTransport(), close() { closed++; } });
  await assert.rejects(joining);
  assert.equal(closed, 2);
});

test('a close callback cannot reuse a second withdrawn socket or prevent its closure', async () => {
  let allowed = true;
  const access = new OwnRelayAccess(() => allowed);
  const closed = [];
  const dialer = { dialRelay: async origin => ({ ...fakeTransport(), close() { closed.push(origin); } }) };
  const first = await access.dial(dialer, 'https://one.corp.test', HOST_RELAY_ID);
  const second = await access.dial(dialer, 'https://two.corp.test', HOST_RELAY_ID);
  let validDuringCallback;
  first.onClose(() => {
    allowed = true;
    access.refresh();
    validDuringCallback = second.relayCurrent();
    throw new Error('close handler');
  });
  allowed = false;
  access.refresh();
  assert.equal(validDuringCallback, false);
  assert.deepEqual(closed, ['https://one.corp.test', 'https://two.corp.test']);
});

test('company discovery rejects a late join and a relay withdrawn after the comparison digits', async () => {
  const origin = 'https://relay.corp.test';
  const f = await discoveryHostFixture();
  const host = { ...f.accountHost, relays: [origin], relayEndpoints: [{ url: origin, own: true }],
    own: true, ownRelayOrigin: origin };
  let allowed = true;
  const ownRelayAccess = new OwnRelayAccess(() => allowed);
  let closed = 0;
  await assert.rejects(dialOwnRelayHost(host, {
    async dialRelay(_url, _id, _token, _drain, _pin, opts) {
      allowed = false;
      assert.equal(opts.canSend(), false);
      return { ...fakeTransport(), close() { closed++; } };
    },
  }, { ownRelayAccess }));
  assert.equal(closed, 1);
  allowed = true;
  const steps = [];
  const pairing = new AccountPairing(host, f.deviceKey,
    () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '1', platform: 'test' } }),
    signal => dialOwnRelayHost(host, { dialRelay: async () => f.deviceTransport }, { signal, ownRelayAccess }),
    step => steps.push(step));
  const running = pairing.run();
  await until(() => steps.some(step => step.kind === 'compare'));
  allowed = false;
  await pairing.confirm(true);
  await running;
  assert.equal(steps.at(-1).kind, 'failed');
  assert.equal(steps.some(step => step.kind === 'added' || step.matched), false);
  assert.equal(f.received.some(message => message.type === 'pair-confirm'), false);
});

test('Own relay pairing preserves the self-hosted route without cloud URLs', async () => {
  const ownOrigin = 'https://relay.my-corp.test:7443';
  const ownPin = encodeBase64Url(new Uint8Array(32).fill(8));

  for (const withPin of [false, true]) {
    const f = await discoveryHostFixture();
    delete f.welcome.relay;
    delete f.welcome.account;
    f.accountHost = {
      ...f.accountHost,
      relays: [ownOrigin],
      relayEndpoints: [withPin ? { url: ownOrigin, pin: ownPin, own: true } : { url: ownOrigin, own: true }],
      own: true,
      ownRelayOrigin: ownOrigin,
    };
    const steps = [];
    const pairing = new AccountPairing(
      f.accountHost,
      f.deviceKey,
      () => ({ type: 'hello', protocol: { min: 1, max: 4 }, client: { kind: 'harmonyos', version: '1', platform: 'test' } }),
      async () => ({ transport: f.deviceTransport, origin: ownOrigin }),
      (step) => steps.push(step),
    );
    const running = pairing.run();
    await until(() => steps.some((step) => step.kind === 'compare'));
    await pairing.confirm(true);
    await running;

    const added = steps.find((step) => step.kind === 'added');
    assert.ok(added !== undefined);
    assert.equal(added.host.lastRelay, ownOrigin);
    assert.equal(added.host.lastRelayOwn, true);
    assert.deepEqual(added.host.relay.urls, []);
    assert.deepEqual(added.host.relay.own, withPin ? { url: ownOrigin, pin: ownPin } : { url: ownOrigin });
    assert.equal(isOwnRelay(added.host.relay, MAIN), true);
  }
});

test('desktop token exchange is separate from ordinary relay credentials and never persisted', async () => {
  const f = sessionFixture();
  await f.login();
  const ordinary = await f.session.relayToken();
  const before = f.vault.value;
  const expiresAt = f.now + 50000;
  f.respond = async () => ({ status: 200, body: JSON.stringify({
    token: 'kr1.main', expiresAt, nodeTokens: {
      good: { token: 'kr2.for-good', expiresAt },
      main: { token: 'kr2.not-main', expiresAt },
      leaked: { token: 'kr1.wrong-kind', expiresAt },
      expired: { token: 'kr2.old', expiresAt: f.now },
      malformed: { token: 'kr2.bad', expiresAt: String(expiresAt) },
    },
  }) });
  const batch = await f.session.rdRelayToken();
  const request = f.requests.at(-1);
  assert.equal(request.path, '/api/v1/relay/token?rd=1');
  assert.equal(request.method, 'POST');
  assert.match(request.headers.Authorization, /^Bearer access-/);
  assert.equal(batch.token, 'kr1.main');
  assert.equal(batch.expiresAtMs, expiresAt);
  assert.deepEqual([...batch.nodeTokens], [['good', { token: 'kr2.for-good', expiresAtMs: expiresAt }]]);
  assert.equal(await f.session.relayToken(), ordinary);
  assert.equal(f.vault.value, before);
  f.respond = async () => ({ status: 200, body: JSON.stringify({ token: 'access-not-main', expiresAt }) });
  assert.equal(await f.session.rdRelayToken(), null);
});

test('a pending desktop token exchange cannot outlive a sign-out', async () => {
  const f = sessionFixture();
  await f.login();
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  f.respond = async path => {
    if (!path.endsWith('?rd=1')) return { status: 200, body: '{}' };
    started.resolve();
    return gate.promise;
  };
  const pending = f.session.rdRelayToken();
  await started.promise;
  await f.session.signOut();
  gate.resolve({ status: 200, body: JSON.stringify({ token: 'kr1.stale', expiresAt: f.now + 50000 }) });
  assert.equal(await pending, null);
  assert.equal(await f.session.rdRelayToken(), null);
});

// --- Sponsor catalogs, Pro premium pools, and signature verification ---

const nodeVectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/node-vectors.json', import.meta.url), 'utf8'));

test('shared node-vectors verify official and sponsor catalogs with strict signing-context isolation', async () => {
  const keys = { [nodeVectors.key.id]: nodeVectors.key.publicKey };
  for (const entry of nodeVectors.lists.cases) {
    const signed = parseSignedRegionList(entry.signed);
    assert.ok(signed !== null, entry.name);
    const list = await verifySignedRegionList(signed, nodeVectors.lists.main, keys, entry.list);
    if (entry.expect === 'refused') {
      assert.equal(list, null, entry.name);
      continue;
    }
    assert.ok(list !== null, entry.name);
    if (entry.expect === 'stale') {
      assert.ok(list.serial < entry.newestSerial, entry.name);
      continue;
    }
    assert.ok(list.serial >= entry.newestSerial, entry.name);
    assert.deepEqual(list.regions.map((r) => r.id), entry.regions ?? [], entry.name);
    for (const region of list.regions) {
      assert.equal(region.operator, entry.list === 'sponsors' ? 'sponsor' : undefined, entry.name);
      assert.equal(isSponsorRegion(region), entry.list === 'sponsors', entry.name);
      assert.equal(region.proPool, undefined, entry.name);
    }
  }
  assert.equal(SPONSORS_CHANNEL_FEATURE, 'relay-sponsors');
  assert.equal(SPONSOR_HANDICAP_MS, 30);
  assert.equal(SPONSOR_START_DELAY_MS, 120);
});

test('signed sponsor pool parsing enforces Ed25519 verification before reading pool/pro and handles Pro, non-Pro, and legacy catalogs', async () => {
  const crypto = currentCryptoPrimitives();
  const pair = await crypto.generateEd25519KeyPair();
  const keys = { test: encodeBase64Url(pair.publicKey) };
  const pin = encodeBase64Url(new Uint8Array(32).fill(7));
  const encode = (body) => encodeBase64Url(utf8Encode(JSON.stringify(body)));
  const sign = async (body, context = SPONSOR_LIST_CONTEXT) => {
    const payload = encode(body);
    const signature = encodeBase64Url(await crypto.ed25519Sign(pair.seed, utf8Encode(context + payload)));
    return { key: 'test', payload, signature };
  };

  const makePayload = (entries) => ({
    v: 1,
    serial: 7,
    issuedAt: 1763300000000,
    regions: entries.map((e, i) => ({
      id: e.id,
      name: e.id,
      url: `https://203.0.113.${i + 1}:7443`,
      pin,
      state: 'active',
      group: e.group ?? 'community',
      operator: 'sponsor',
      ...(e.pool !== undefined ? { pool: e.pool } : {}),
      ...(e.pro !== undefined ? { pro: e.pro } : {}),
    })),
    stun: ['ignored.invalid:17001'],
  });

  // Pro signed sponsor view: premium -> 'premium', sponsor/unknown/omitted -> 'sponsor', group coerced to community.
  const proSigned = await sign(makePayload([
    { id: 's-prem', pool: 'premium', pro: true, group: 'official' },
    { id: 's-ord', pool: 'sponsor', pro: true },
    { id: 's-fut', pool: 'future', pro: true },
    { id: 's-omit', pro: true },
  ]));
  const proList = await verifySignedRegionList(proSigned, MAIN, keys, 'sponsors');
  assert.ok(proList !== null);
  assert.equal(proList.stun, undefined);
  assert.deepEqual(
    proList.regions.map((r) => [r.id, r.operator, r.group, r.proPool]),
    [
      ['s-prem', 'sponsor', 'community', 'premium'],
      ['s-ord', 'sponsor', 'community', 'sponsor'],
      ['s-fut', 'sponsor', 'community', 'sponsor'],
      ['s-omit', 'sponsor', 'community', 'sponsor'],
    ],
  );

  // clearRegionListPoolPreference drops proPool without dropping verified sponsor nodes.
  const cleared = clearRegionListPoolPreference(proList);
  assert.notEqual(cleared, proList);
  assert.equal(cleared.regions.length, 4);
  assert.ok(cleared.regions.every((r) => r.proPool === undefined && r.operator === 'sponsor'));
  assert.equal(clearRegionListPoolPreference(cleared), cleared);

  // Non-Pro and legacy catalogs: proPool stays undefined (including non-boolean pro: 'true').
  const nonProSigned = await sign(makePayload([
    { id: 's-false', pool: 'premium', pro: false },
    { id: 's-str', pool: 'premium', pro: 'true' },
    { id: 's-legacy-pool', pool: 'premium' },
    { id: 's-legacy' },
  ]));
  const nonProList = await verifySignedRegionList(nonProSigned, MAIN, keys, 'sponsors');
  assert.ok(nonProList !== null);
  assert.ok(nonProList.regions.every((r) => r.proPool === undefined && r.operator === 'sponsor'));

  // Official list rejects sponsor entries and never sets proPool even if pool/pro appear.
  const officialWithPool = await sign({
    v: 1,
    serial: 8,
    issuedAt: 1763300000000,
    regions: [
      { id: 'hk-1', name: 'HK', url: 'https://hk.yuyu-code-relay.anzhiyu.com', state: 'active', pool: 'premium', pro: true },
      { id: 's-leak', name: 'Leak', url: 'https://203.0.113.50:7443', pin, state: 'active', operator: 'sponsor', pool: 'premium', pro: true },
    ],
  }, REGIONS_CONTEXT);
  const verifiedOfficial = await verifySignedRegionList(officialWithPool, MAIN, keys, 'regions');
  assert.ok(verifiedOfficial !== null);
  assert.deepEqual(verifiedOfficial.regions.map((r) => [r.id, r.operator, r.proPool]), [['hk-1', undefined, undefined]]);

  // Signature failure: tampered payload (upgrading pool to premium), flipped signature, wrong key, prototype key, or wrong context.
  const tamperedPayload = encode(makePayload([{ id: 's-ord', pool: 'premium', pro: true }]));
  assert.equal(await verifySignedRegionList({ ...proSigned, payload: tamperedPayload }, MAIN, keys, 'sponsors'), null);
  const badSig = (proSigned.signature[0] === 'A' ? 'B' : 'A') + proSigned.signature.slice(1);
  assert.equal(await verifySignedRegionList({ ...proSigned, signature: badSig }, MAIN, keys, 'sponsors'), null);
  assert.equal(await verifySignedRegionList({ ...proSigned, key: 'constructor' }, MAIN, keys, 'sponsors'), null);
  assert.equal(await verifySignedRegionList(proSigned, MAIN, keys, 'regions'), null);
  assert.equal(await verifySignedRegionList(officialWithPool, MAIN, keys, 'sponsors'), null);

  // Sponsor channel messages roundtrip.
  const sponsorMsg = parseRelaySponsorsMessage({
    type: 'relay.sponsors',
    list: proSigned,
    regions: [{ id: 's-prem', rtt: 12 }, { id: 's-ord', rtt: null }],
  });
  assert.ok(sponsorMsg !== null);
  assert.deepEqual(sponsorMsg.regions, [{ id: 's-prem', rtt: 12 }, { id: 's-ord', rtt: null }]);
  assert.equal(parseRelaySponsorsMessage({ type: 'relay.regions', list: proSigned, regions: [] }), null);
  assert.equal(buildPreferMessage(['s-prem'], proSigned, true).type, 'relay.prefer-sponsor');
});

test('deviceLegs leaves out untimed nodes and nulls unreachable or failing ones while another answers', () => {
  const times = { a: 10, down: null, cooling: 20 };
  const list = {
    serial: 1,
    regions: ['a', 'down', 'cooling', 'untimed', 'draining'].map((id) => ({ id, state: id === 'draining' ? 'probe' : 'active' })),
  };
  const legs = (...cooling) => deviceLegs(list, (region) => times[region.id], (region) => cooling.includes(region.id));
  assert.deepEqual(legs('cooling'), [{ id: 'a', rtt: 10 }, { id: 'down', rtt: null }, { id: 'cooling', rtt: null }]);
  assert.deepEqual(legs('a', 'cooling'), [{ id: 'a', rtt: 10 }, { id: 'down', rtt: null }, { id: 'cooling', rtt: 20 }]);

  const signed = vectors.channel.prefer.valid[0].list;
  assert.deepEqual(buildPreferMessage(['a'], signed, true, legs()).rtts, legs());
  assert.equal('rtts' in buildPreferMessage(['a'], signed, true), false);
});

test('rankRegions, fastestRegions, and rankedEndpoints go by speed, ordinary sponsors alone counting 30 ms slower', () => {
  const pin = encodeBase64Url(new Uint8Array(32).fill(9));
  const sponsorNode = (id, ip, proPool) => ({
    id,
    name: id,
    names: {},
    origin: `https://203.0.113.${ip}:7443`,
    pin,
    state: 'active',
    group: 'community',
    operator: 'sponsor',
    ...(proPool !== undefined ? { proPool } : {}),
    penaltyMs: 0,
  });
  const officialNode = {
    id: 'main',
    name: 'Global',
    names: {},
    origin: MAIN,
    pin: null,
    state: 'active',
    penaltyMs: 0,
  };

  // What a device asks its host for: `s-1` is premium in a Pro view, the other two are ordinary.
  const fastest = (pro, premium) => fastestRegions(
    {
      serial: 1,
      regions: ['sponsor', 'premium', 'sponsor'].map((pool, i) => sponsorNode(`s-${i}`, i + 1, pro ? pool : undefined)),
    },
    (r) => ({ 's-0': 1, 's-1': premium, 's-2': 5 }[r.id]),
  );
  assert.deepEqual(fastest(true, 20), ['s-1', 's-0']);
  assert.deepEqual(fastest(false, 20), ['s-0', 's-2']);
  for (const pro of [true, false]) {
    assert.deepEqual(fastest(pro, 150), ['s-0', 's-2']);
  }

  const sPrem = sponsorNode('s-prem', 1, 'premium');
  const sOrd = sponsorNode('s-ord', 2, 'sponsor');

  const proRanked = rankRegions(
    [
      { region: sOrd, hostRtt: 1 },
      { region: officialNode, hostRtt: 10 },
      { region: sPrem, hostRtt: 5 },
    ],
    (r) => ({ [sOrd.origin]: 1, [MAIN]: 80, [sPrem.origin]: 90 }[r.origin] ?? null),
  );
  // The ordinary sponsor counts as 32ms, ahead of main (90ms) and the premium node (95ms).
  assert.deepEqual(proRanked.map((r) => r.id), ['s-ord', 'main', 's-prem']);

  // Sponsor 30ms handicap: ordinary/non-Pro sponsor needs >30ms advantage to beat official,
  // whereas premium sponsor has 0ms handicap and wins even by 5ms.
  const freeSponsor = sponsorNode('s-free', 3, undefined);
  assert.deepEqual(
    rankRegions(
      [{ region: freeSponsor, hostRtt: 10 }, { region: officialNode, hostRtt: 10 }],
      (r) => (r.id === 's-free' ? 80 : 100),
    ).map((r) => r.id),
    ['main', 's-free'],
  );
  assert.deepEqual(
    rankRegions(
      [{ region: freeSponsor, hostRtt: 10 }, { region: officialNode, hostRtt: 10 }],
      (r) => (r.id === 's-free' ? 60 : 100),
    ).map((r) => r.id),
    ['s-free', 'main'],
  );
  assert.deepEqual(
    rankRegions(
      [{ region: sPrem, hostRtt: 10 }, { region: officialNode, hostRtt: 10 }],
      (r) => (r.id === 's-prem' ? 95 : 100),
    ).map((r) => r.id),
    ['s-prem', 'main'],
  );

  // rankedEndpoints: the same rule in automatic mode and within a tier; draining yields; manual pick wins;
  // priority policy keeps ordinary sponsor inside community ahead of own.
  const ownUrl = 'https://own.example';
  const inputFor = (ordinary, pro) => ({
    hostRegions: [
      { region: officialNode, hostRtt: 10 },
      { region: pro ? sPrem : sponsorNode('s-prem', 1), hostRtt: 10 },
      { region: pro ? sOrd : sponsorNode('s-ord', 2), hostRtt: 10 },
    ],
    deviceRtt: (origin) => ({ [sOrd.origin]: ordinary, [sPrem.origin]: 50, [MAIN]: 100 }[origin] ?? null),
    hostUrls: [MAIN],
    main: MAIN,
    hasRelayToken: true,
    relayTokensFeature: true,
    isDrained: () => false,
    includeOfficial: true,
    preference: { kind: 'auto' },
    officialOrigin: (id) => (id === 'main' ? MAIN : id === 's-ord' ? sOrd.origin : id === 's-prem' ? sPrem.origin : null),
  });
  for (const hostPolicy of [undefined, { mode: 'priority', order: ['community'] }]) {
    const order = (ordinary, pro) => rankedEndpoints({ ...inputFor(ordinary, pro), hostPolicy });
    for (const pro of [true, false]) {
      assert.deepEqual(order(1, pro), [sOrd.origin, sPrem.origin, MAIN]);
      assert.deepEqual(order(80, pro), [sPrem.origin, MAIN, sOrd.origin]);
    }
    // Without Pro both sponsor nodes are ordinary.
    assert.deepEqual(order(30, true), [sPrem.origin, sOrd.origin, MAIN]);
    assert.deepEqual(order(30, false), [sOrd.origin, sPrem.origin, MAIN]);
    assert.deepEqual(order(50, true), [sPrem.origin, sOrd.origin, MAIN]);
  }
  const baseInput = inputFor(30, true);
  const draining = { ...baseInput, isDrained: (o) => o === sPrem.origin };
  assert.deepEqual(rankedEndpoints(draining), [sOrd.origin, MAIN, sPrem.origin]);
  // What each takes to the host, without the 30 ms. Nobody is to move to a node that goes out of
  // service, however near it is.
  const roundTrips = (input) => rankedEndpoints(input).map((origin) => relayRoundTrip(input, origin, false));
  assert.deepEqual(roundTrips(baseInput), [60, 40, 110]);
  assert.deepEqual(roundTrips(draining), [40, 110, null]);
  assert.deepEqual(roundTrips({ ...baseInput, hostRegions: null }), [null]);
  assert.deepEqual(
    rankedEndpoints({ ...baseInput, preference: { kind: 'official', id: 's-ord' } }),
    [sOrd.origin, sPrem.origin, MAIN],
  );
  assert.deepEqual(
    rankedEndpoints({
      ...baseInput,
      own: { url: ownUrl },
      ownDeviceRtt: 1,
      ownHostRtt: 1,
      hostPolicy: { mode: 'priority', order: ['community', `own:${ownUrl}`] },
    }),
    [sPrem.origin, sOrd.origin, MAIN, ownUrl],
  );
});

test('Pro gets no node over 30 ms slower than Free, whatever the speeds', () => {
  let seed = 920;
  const random = (below) => (seed = (seed * 48271) % 2147483647) % below;
  for (let round = 0; round < 500; round++) {
    const nodes = Array.from({ length: 2 + random(7) }, (_, i) => ({
      id: `n-${i}`,
      origin: `https://203.0.113.${i + 1}:7443`,
      pool: [undefined, 'premium', 'sponsor'][random(3)],
      device: random(250),
      host: random(250),
    }));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const byOrigin = new Map(nodes.map((n) => [n.origin, n]));
    const device = (region) => byId.get(region.id).device;
    // How far the nodes are that the device ranks, tries, and asks its host for.
    const chosen = (pro) => {
      const regions = nodes.map(({ id, origin, pool }) => ({
        id,
        name: id,
        names: {},
        origin,
        pin: null,
        state: 'active',
        penaltyMs: 0,
        ...(pool ? { operator: 'sponsor' } : {}),
        ...(pro && pool ? { proPool: pool } : {}),
      }));
      const legs = regions.map((region) => ({ region, hostRtt: byId.get(region.id).host }));
      const tried = rankedEndpoints({
        hostRegions: legs,
        deviceRtt: (origin) => byOrigin.get(origin)?.device ?? null,
        hostUrls: [],
        main: MAIN,
        hasRelayToken: true,
        relayTokensFeature: true,
        isDrained: () => false,
        includeOfficial: true,
        preference: { kind: 'auto' },
        officialOrigin: () => null,
      }).filter((origin) => byOrigin.has(origin));
      return [
        rankRegions(legs, device).map(({ id }) => byId.get(id).device + byId.get(id).host),
        tried.map((origin) => byOrigin.get(origin).device + byOrigin.get(origin).host),
        fastestRegions({ serial: 1, regions }, device).map((id) => byId.get(id).device),
      ];
    };
    const free = chosen(false);
    assert.deepEqual(free.map((all) => all.length), [nodes.length, nodes.length, 2]);
    const slower = chosen(true).map((all, i) => all.filter((ms, n) => ms - free[i][n] > 30));
    assert.deepEqual(slower, [[], [], []], `round ${round}`);
  }
});

test('dialRelays priority mode asks a picked node first, then all others of the tier, ordinary sponsors a little later', async () => {
  const started = [];
  const makeTransport = () => ({
    send: async () => {},
    onFrame: () => {},
    onClose: () => {},
    close: () => {},
  });

  // Case 1: Within tier 0, picked -> all others. The official and premium nodes stay pending past
  // SPONSOR_START_DELAY_MS (120ms), which the ordinary sponsor waits, but not for them to fail.
  let othersFinished = 0;
  let ordinarySawFinished = -1;
  const orderResult = await dialRelays({
    endpoints: [
      { origin: 'https://203.0.113.1:7443', pin: 'p1', sendsToken: true, isSponsor: true, proPool: 'sponsor', tier: 0 },
      { origin: 'https://203.0.113.2:7443', pin: 'p2', sendsToken: true, isSponsor: true, proPool: 'premium', tier: 0 },
      { origin: MAIN, pin: null, sendsToken: true, tier: 0 },
      { origin: 'https://203.0.113.3:7443', pin: 'p3', sendsToken: true, isSponsor: true, proPool: 'sponsor', isPicked: true, tier: 0 },
    ],
    mode: 'priority',
    timeoutMs: 2000,
    tierStaggerMs: 500,
    open: async (ep) => {
      started.push(ep.origin);
      if (ep.origin === 'https://203.0.113.1:7443') {
        ordinarySawFinished = othersFinished;
        return makeTransport();
      }
      if (ep.origin === MAIN || ep.origin === 'https://203.0.113.2:7443') {
        await new Promise((resolve) => setTimeout(resolve, 400));
        othersFinished++;
      }
      throw new HostClosedError('offline');
    },
  });
  assert.equal(orderResult.kind, 'joined');
  assert.equal(ordinarySawFinished, 0, 'the ordinary sponsor does not wait for the others to fail');
  assert.equal(started[0], 'https://203.0.113.3:7443');
  assert.deepEqual(new Set(started.slice(1, 3)), new Set([MAIN, 'https://203.0.113.2:7443']));
  assert.equal(started[3], 'https://203.0.113.1:7443');

  // Case 2: Premium sponsor races immediately alongside official (0ms), while non-premium sponsor starts after SPONSOR_START_DELAY_MS.
  const startTimes = new Map();
  const t0 = Date.now();
  const raceResult = await dialRelays({
    endpoints: [
      { origin: 'https://203.0.113.10:7443', pin: 'p10', sendsToken: true, isSponsor: true, tier: 0 },
      { origin: 'https://203.0.113.11:7443', pin: 'p11', sendsToken: true, isSponsor: true, proPool: 'premium', tier: 0 },
      { origin: MAIN, pin: null, sendsToken: true, tier: 0 },
    ],
    mode: 'priority',
    timeoutMs: 2000,
    tierStaggerMs: 500,
    open: async (ep) => {
      startTimes.set(ep.origin, Date.now() - t0);
      if (ep.origin === 'https://203.0.113.10:7443') return makeTransport();
      throw new HostClosedError('offline');
    },
  });
  assert.equal(raceResult.kind, 'joined');
  assert.ok(startTimes.get('https://203.0.113.11:7443') < 60, 'premium sponsor starts immediately');
  assert.ok(startTimes.get(MAIN) < 60, 'official node starts immediately');
  assert.ok(startTimes.get('https://203.0.113.10:7443') >= 90, 'non-premium sponsor waits for start delay');
});

test('a relay worth moving to is asked before the rest of its tier, even while it cools down', async () => {
  const relay = (name, tier, rest) => ({ origin: `https://${name}.example.com`, pin: null, sendsToken: true, tier, ...rest });
  for (const coolingDown of [false, true]) {
    const asked = [];
    await dialRelays({
      endpoints: [
        relay('jp-1', 0),
        relay('s-1', 0, { isSponsor: true, isWorthMoving: true, coolingDown }),
        relay('picked', 0, { isPicked: true }),
        relay('own', 1, { isWorthMoving: true, coolingDown }),
      ],
      mode: 'priority',
      timeoutMs: 2000,
      open: async ({ origin }) => {
        asked.push(new URL(origin).hostname.split('.')[0]);
        throw new HostClosedError('offline');
      },
    });
    assert.deepEqual(asked, ['picked', 's-1', 'jp-1', 'own']);
  }
});

for (const retry of [false, true]) {
  test(`account pairing reports a signed-in token outage as unreachable (retry=${retry})`, async () => {
    const host = { relayId: HOST_RELAY_ID, relays: [MAIN] };
    const { dialer } = dialerFixture(() => new HostClosedError('forbidden'));
    const error = await dialAccountHost(host, dialer, {
      isSignedIn: () => true,
      getMainRelayToken: async refused => retry && !refused ? 'first' : null,
    }).catch(failure => failure);
    assert.equal(error.failure, 'unreachable');
  });
}

test('account pairing counts token preparation against the join deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const held = Promise.withResolvers();
  const { calls, dialer } = dialerFixture(() => fakeTransport());
  let failure;
  void dialAccountHost({ relayId: HOST_RELAY_ID, relays: [MAIN] }, dialer, {
    getMainRelayToken: () => held.promise,
  }).catch(error => { failure = error.failure; });
  t.mock.timers.tick(15000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(failure, 'unreachable', 'pairing outlived its deadline');
  held.resolve('late');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0);
});

test('link pairing counts token preparation against its original round', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const { HostConnection, host, deviceKey } = await connectionFixture();
  const held = Promise.withResolvers();
  const { calls, dialer } = dialerFixture(() => fakeTransport());
  const link = new HostConnection(dialer, { prepareRelayToken: () => held.promise },
    { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
  t.after(() => link.disconnect());
  let failed = false;
  void link.pair({ hostKey: deviceKey.publicKey, addresses: [], relay: host.relay,
    secret: new Uint8Array(32) }, deviceKey).catch(() => { failed = true; });
  t.mock.timers.tick(10000);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(failed, 'link pairing waited past the round');
  held.resolve('late');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0);
});

test('a signed-in connection distinguishes token outages from sign-out', async () => {
  const { HostConnection, host, deviceKey } = await connectionFixture();
  for (const signedIn of [true, false]) {
    const link = new HostConnection({}, {
      prepareRelayToken: async () => null,
      getAccount: () => signedIn ? 'account' : undefined,
    }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
    await assert.rejects(link.connect(host, deviceKey), signedIn ? /unreachable/i : /signed out/i);
  }
});

for (const pending of [true, false]) {
  test(`a node with its own credential answers before a main token outage (pending=${pending})`, async t => {
    const { HostConnection, host, deviceKey } = await connectionFixture();
    const origin = 'https://203.0.113.21:7443';
    const pin = encodeBase64Url(new Uint8Array(32).fill(9));
    const token = 'kr2.' + encodeBase64Url(utf8Encode('{"n":"s-1"}')) + '.AA';
    const renewal = Promise.withResolvers();
    if (!pending) renewal.resolve(null);
    const { calls, dialer } = dialerFixture(() => new HostClosedError('offline'));
    const link = new HostConnection(dialer, {
      getAccount: () => 'account',
      prepareRelayToken: () => renewal.promise,
      getSponsorNode: url => url === origin ? { id: 's-1', pin, token, independent: true } : null,
      resolveRelayTargets: (_, options) => options.includeOfficial
        ? [{ origin: MAIN, sendsToken: true, pin: null }, { origin, sendsToken: true, isSponsor: true, pin }] : [],
    }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
    t.after(() => link.disconnect());
    const result = link.prepareRelay(host, deviceKey, { timeoutMs: 2000 }).catch(error => error);
    await new Promise(resolve => setImmediate(resolve));
    const beforeRenewal = calls.slice();
    renewal.resolve(null);
    const failure = await result;
    assert.deepEqual(beforeRenewal, [{ origin, hostId: host.relay.id, token }]);
    assert.equal(failure.reason, 'offline', 'the node answered, so a missing main token is not the failure');
    assert.equal(calls.length, 1);
  });
}

test('a silent independent node leaves time for exactly one main dial in the same round', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const { HostConnection, host, deviceKey } = await connectionFixture();
  const origin = 'https://203.0.113.21:7443';
  const pin = encodeBase64Url(new Uint8Array(32).fill(9));
  const token = 'kr2.' + encodeBase64Url(utf8Encode('{"n":"s-1"}')) + '.AA';
  const calls = [];
  const link = new HostConnection({
    async dialRelay(url, _id, value, _drain, _pin, options) {
      calls.push({ url, value, until: Date.now() + options.timeoutMs, signal: options.signal });
      if (url === origin) return new Promise(() => {});
      throw new HostClosedError('offline');
    },
  }, {
    prepareRelayToken: async () => 'access',
    relayCredentialCheck: () => ({ canSend: url => url === MAIN, refused() {} }),
    getSponsorNode: url => url === origin ? { id: 's-1', pin, token, independent: true } : null,
    resolveRelayTargets: (_, options) => options.includeOfficial
      ? [{ origin: MAIN, sendsToken: true, pin: null }, { origin, sendsToken: true, isSponsor: true, pin }] : [],
  }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
  t.after(() => link.disconnect());
  const pending = link.prepareRelay(host, deviceKey, { timeoutMs: 1000 }).catch(error => error);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(call => call.url), [origin]);
  t.mock.timers.tick(500);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(call => [call.url, call.value]), [[origin, token], [MAIN, 'access']]);
  assert.equal(calls[0].signal.aborted, false, 'the slow node can still join');
  assert.ok(calls[1].until <= 101000);
  t.mock.timers.tick(500);
  assert.equal((await pending).reason, 'offline');
  assert.equal(calls.length, 2);
});

test('a delayed relay rechecks authorization and never gets main-only access', async () => {
  const { HostConnection, host, deviceKey } = await connectionFixture();
  const region = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const calls = [];
  const link = new HostConnection({
    async dialRelay(origin) { calls.push(origin); throw new HostClosedError('offline'); },
  }, {
    prepareRelayToken: async () => 'access',
    relayCredentialCheck: () => ({ canSend: origin => origin === MAIN, refused() {} }),
    resolveRelayTargets: () => [region, MAIN].map(origin => ({ origin, sendsToken: true, pin: null })),
  }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
  await assert.rejects(link.connect(host, deviceKey), error => error.reason === 'offline');
  assert.deepEqual(calls, [MAIN], 'main-only credential escaped to a region');
});

test('phone report sends exactly four parts as binary to the signed-in service', async () => {
  const f = sessionFixture();
  await f.login();
  f.requests.length = 0;
  const { makePhoneReport } = await import('../main/ets/index.ts');
  const report = makePhoneReport('无法启动\nAuthorization: Bearer debug-value', 'token=log-value',
    [Uint8Array.of(255, 216, 255, 0, 128, 255, 217)]);
  f.respond = async () => reply({ id: 'KR-7F3K2Q' });
  assert.equal(await f.session.submitReport(report, '1.0.2', '', approved), 'KR-7F3K2Q');
  assert.equal(f.requests.length, 1);
  const req = f.requests[0];
  assert.equal(req.method, 'POST');
  assert.equal(req.path, '/api/v1/reports');
  assert.match(req.headers.Authorization, /^Bearer access-/);
  assert.ok(req.body instanceof ArrayBuffer);
  assert.doesNotMatch(Buffer.from(req.body).toString(), /debug-value|log-value|refresh-|access-|test@example/);
  const form = await new Response(req.body, { headers: { 'Content-Type': req.headers['Content-Type'] } }).formData();
  assert.deepEqual([...form.keys()].sort(), ['bundle', 'description', 'platform', 'version']);
  assert.equal(form.get('description'), report.description);
  assert.equal(form.get('version'), '1.0.2');
  assert.equal(form.get('platform'), 'harmonyos');
  assert.equal(form.get('bundle').name, 'report.zip');
  assert.equal(form.get('bundle').type, 'application/zip');
  assert.deepEqual(new Uint8Array(await form.get('bundle').arrayBuffer()), report.bytes);
});

test('report assistant requires an authenticated capability and a separate choice per upload', async () => {
  const f = sessionFixture();
  await f.login();
  f.requests.length = 0;
  const { makePhoneReport } = await import('../main/ets/index.ts');
  const report = makePhoneReport('synthetic', '', [Uint8Array.of(255, 216, 255, 0, 128, 255, 217)]);
  for (const response of [reply({}, 404), reply({}), reply({ assistantConsent: true }), reply({ assistantConsent: 'v2' })]) {
    f.respond = async () => response;
    assert.equal(await f.session.supportsReportAssistant(approved), false);
  }
  f.respond = async () => { throw new Error('timeout'); };
  assert.equal(await f.session.supportsReportAssistant(approved), false);
  f.respond = async () => reply({ assistantConsent: 'v1' });
  assert.equal(await f.session.supportsReportAssistant(approved), true);
  for (const req of f.requests) {
    assert.equal(req.path, '/api/v1/reports/capabilities');
    assert.equal(req.method, 'GET');
    assert.equal(req.body, '');
    assert.match(req.headers.Authorization, /^Bearer access-/);
  }
  f.requests.length = 0;
  f.respond = async () => reply({}, 503);
  await assert.rejects(f.session.submitReport(report, '1', '', approved, true, randomUUID()));
  assert.equal(f.requests.length, 1);
  f.respond = async () => reply({ id: 'KR-7F3K2Q' });
  for (const selected of [true, false]) {
    await f.session.submitReport(report, '1', '', approved, selected, randomUUID());
    const req = f.requests.at(-1);
    const form = await new Response(req.body, { headers: { 'Content-Type': req.headers['Content-Type'] } }).formData();
    assert.equal(form.get('assistantConsent'), selected ? 'v1' : null);
    assert.deepEqual(new Uint8Array(await form.get('bundle').arrayBuffer()), report.bytes);
  }
});

test('report consent is rechecked before bearer renewal and after it, with no replay on failure', async () => {
  const { makePhoneReport } = await import('../main/ets/index.ts');
  const report = makePhoneReport('offline', '', []);
  for (const revokedAt of ['preview', 'refusal', 'refresh', 'never']) {
    const f = sessionFixture();
    await f.login();
    f.requests.length = 0;
    let allowed = revokedAt !== 'preview';
    let uploads = 0;
    f.respond = async path => {
      if (path === '/api/v1/reports') {
        uploads++;
        if (revokedAt === 'refusal') allowed = false;
        return uploads === 1 ? reply({ error: 'invalid_token' }, 401) : reply({ id: 'KR-123ABC' });
      }
      if (revokedAt === 'refresh') allowed = false;
      return reply({ access_token: 'renewed', refresh_token: 'next', expires_in: 3600 });
    };
    const submissionId = '00000000-1111-4222-8333-444444444444';
    const send = f.session.submitReport(report, '1.0', 'KR-7F3K2Q', () => allowed, false, submissionId);
    if (revokedAt === 'never') {
      assert.equal(await send, 'KR-123ABC');
      for (const req of f.requests.filter(r => r.path === '/api/v1/reports')) {
        const form = await new Response(req.body, { headers: { 'Content-Type': req.headers['Content-Type'] } }).formData();
        assert.equal(form.get('submissionId'), submissionId);
      }
      assert.equal(f.requests.at(-1).headers.Authorization, 'Bearer renewed');
      assert.match(Buffer.from(f.requests.at(-1).body).toString(), /Computer: KR-7F3K2Q/);
    } else {
      await assert.rejects(send, { code: 'policy_blocked' });
    }
    assert.equal(f.requests.length, ['preview', 'refusal', 'refresh', 'never'].indexOf(revokedAt));
  }
});

test('a phone report timeout or missing receipt is uncertain and never replayed', async () => {
  const { makePhoneReport } = await import('../main/ets/index.ts');
  const report = makePhoneReport('test', '', []);
  const f = sessionFixture();
  await f.login();
  const responses = [
    async () => { throw new Error('request timed out'); },
    async () => { throw new AccountError('network'); },
    async () => reply({}, 408),
    async () => reply({ error: 'internal_error' }, 500),
    async () => reply({}, 504),
    async () => ({ status: 599, body: '<html>Gateway error</html>' }),
    async () => reply({}),
    async () => reply({ id: 'KR-123ABC\nprivate' }),
    async () => ({ status: 200, body: '{' }),
  ];
  for (const respond of responses) {
    f.requests.length = 0;
    f.respond = respond;
    await assert.rejects(f.session.submitReport(report, '1', '', approved), { code: 'report_unconfirmed' });
    assert.equal(f.requests.length, 1);
  }
  f.requests.length = 0;
  f.respond = async path => {
    if (path === '/api/v1/reports') return reply({ error: 'invalid_token' }, 401);
    throw new Error('token refresh timed out');
  };
  await assert.rejects(f.session.submitReport(report, '1', '', approved), { code: 'network' });
  assert.equal(f.requests.filter(request => request.path === '/api/v1/reports').length, 1);
});

test('phone report validates ids and maps service failures without leaking error text', async () => {
  const { makePhoneReport } = await import('../main/ets/index.ts');
  const report = makePhoneReport('test', '', []);
  const f = sessionFixture();
  await f.login();
  f.requests.length = 0;
  const send = () => f.session.submitReport(report, '1', '', approved);
  await assert.rejects(f.session.submitReport(report, '1', 'KR-fake-id', approved), { code: 'invalid_request' });
  assert.equal(f.requests.length, 0);
  for (const code of ['report_too_large', 'report_quota_exceeded', 'reports_full', 'invalid_request', 'rate_limited']) {
    f.respond = async () => reply({ error: code, message: 'Authorization: sensitive-text' }, 400);
    await assert.rejects(send(), err => err.code === code && !JSON.stringify(err).includes('sensitive-text'));
  }
  f.respond = async () => reply({ error: 'reports_full' }, 503);
  await assert.rejects(send(), { code: 'reports_full' });
  assert.equal(f.requests.length, 6);
});

test('an early welcome cannot replace a local comparison', async () => {
  const f = await discoveryHostFixture();
  const steps = [];
  const pairing = new AccountPairing(f.accountHost, f.deviceKey, () => ({ type: 'hello' }),
    async () => ({ transport: f.deviceTransport, origin: MAIN }), step => steps.push(step));
  const running = pairing.run();
  await until(() => steps.some(step => step.kind === 'compare'));
  await f.earlyWelcome();
  await running;
  assert.equal(steps.at(-1).kind, 'failed');
  assert.equal(f.received.some(m => m.type === 'pair-confirm'), false);
});

test('each discovery commit carries the same sorted group and its own transcript', async () => {
  const kit = await import('../main/ets/index.ts');
  const targets = ['c', 'a', 'b'].map(letter => letter.repeat(26));
  for (const ids of [[], targets.slice(0, 1), [targets[0], targets[0]], ['bad', targets[1]],
    Array.from('abcdefghijklmnopq', c => c.repeat(26))]) {
    assert.equal(kit.createPairGroup(ids), undefined);
  }
  const group = kit.createPairGroup(targets);
  assert.equal(decodeBase64Url(group.id).length, 16);
  assert.deepEqual(group.hosts, targets.slice().sort());
  const parts = [];
  for (const relayId of targets) {
    const f = await discoveryHostFixture();
    f.accountHost.relayId = relayId;
    const steps = [];
    const pairing = new AccountPairing(f.accountHost, f.deviceKey, () => ({ type: 'hello' }),
      async () => ({ transport: f.deviceTransport, origin: MAIN }), step => steps.push(step), group);
    const running = pairing.run();
    await until(() => steps.some(step => step.kind === 'compare'));
    assert.deepEqual(f.received[0].group, group);
    assert.equal(steps.at(-1).code, await f.code());
    assert.deepEqual(steps.at(-1).transcript, { hash: encodeBase64Url(f.handshakeHash()),
      hostNonce: encodeBase64Url(f.hostNonce), deviceNonce: encodeBase64Url(f.deviceNonce()) });
    parts.push({ relayId, transcript: steps.at(-1).transcript });
    await pairing.confirm(true);
    await running;
    assert.equal(steps.at(-1).kind, 'added');
  }
  assert.equal(await kit.outgoingGroupCode(group, parts), await kit.groupCodeOf(parts, group.hosts));
  for (const bad of [parts.slice(1), [...parts, parts[0]], [parts[1], ...parts.slice(1)],
    [{ ...parts[0], relayId: 'z'.repeat(26) }, ...parts.slice(1)]]) {
    assert.equal(await kit.outgoingGroupCode(group, bad), null);
  }
});
