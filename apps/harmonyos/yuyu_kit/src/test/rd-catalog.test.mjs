import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { encodeBase64Url, utf8Encode } from '../main/ets/crypto/BaseEncoding.ts';
import { currentCryptoPrimitives } from '../main/ets/crypto/Primitives.ts';
import {
  MAX_LISTED_REGIONS, parseRegionListPayload, REGIONS_CONTEXT, verifySignedRegionList,
} from '../main/ets/protocol/RelayRegions.ts';
import {
  rankRdNodes, rdFamily, rdOriginKey, rdGrant, sameRdRoute, validRdGrant, verifyRdSponsors,
} from '../main/ets/protocol/RdCatalog.ts';

const vectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-relay-vectors.json', import.meta.url), 'utf8'));
const { sponsors, multiSponsors, token, now } = vectors;
const main = 'https://main.invalid';
const keys = { [sponsors.key]: vectors.regionKey };
const decode = text => JSON.parse(Buffer.from(text, 'base64url').toString());
const encode = value => encodeBase64Url(utf8Encode(JSON.stringify(value)));
const entry = decode(sponsors.payload).regions[0];
const claims = decode(token.split('.')[1]);
const endpoint = 'https://192.0.2.4:35443';
const crypto = currentCryptoPrimitives();
const pair = await crypto.generateEd25519KeyPair();
const testKeys = { test: encodeBase64Url(pair.publicKey) };
const credential = (value, expiry = claims.e) => ({ token: value, expiresAtMs: expiry });
const makeToken = (body, kind = 'kr2') => kind + '.' + encode(body) + '.' + encodeBase64Url(new Uint8Array(64));

async function sign(regions, patch = {}, context = 'yuyu-sponsor-regions/1\n') {
  const payload = encode({ v: 1, serial: 2, issuedAt: now, regions, ...patch });
  const signature = encodeBase64Url(await crypto.ed25519Sign(pair.seed, utf8Encode(context + payload)));
  return { key: 'test', payload, signature };
}

async function nodes(regions, origin = main) {
  return (await verifyRdSponsors(await sign(regions), origin, testKeys)).nodes;
}

test('RD only accepts a verified sponsor view in its own signing context', async () => {
  const catalog = await verifyRdSponsors(sponsors, main, keys);
  assert.ok(catalog);
  assert.equal(catalog.serial, decode(sponsors.payload).serial);
  assert.deepEqual(catalog.nodes, [{
    id: vectors.regionId, name: entry.name, names: {}, origin: endpoint, ordinary: entry.url, pin: entry.pin,
    generation: 7, maxStreams: 3, load: 0, penaltyMs: 0,
  }]);
  assert.equal(await verifySignedRegionList(sponsors, main, keys), null);
  assert.equal(await verifyRdSponsors(sponsors, main), null);
  for (const bad of [
    { ...sponsors, key: 'invalid' }, { ...sponsors, key: 'constructor' },
    { ...sponsors, payload: encode({ ...decode(sponsors.payload), serial: 3 }) },
    { ...sponsors, signature: multiSponsors.signature }, { ...sponsors, signature: 'bad' },
  ]) assert.equal(await verifyRdSponsors(bad, main, keys), null);
  const ordinary = await sign([entry], {}, REGIONS_CONTEXT);
  assert.ok(await verifySignedRegionList(ordinary, main, testKeys));
  assert.equal(await verifyRdSponsors(ordinary, main, testKeys), null);
  for (const patch of [{ v: 2 }, { issuedAt: -1 }, { serial: '1' }, { serial: -1 }, { regions: {} }]) {
    assert.equal(await verifyRdSponsors(await sign([], patch), main, testKeys), null);
  }
  assert.deepEqual(await nodes([]), []);
});

test('RD requires explicit sponsor, active state, exact pinned IP and complete native marker', async () => {
  for (const patch of [
    { group: undefined }, { group: 'official' }, { operator: undefined }, { operator: 'official' },
    { state: 'probe' }, { state: undefined }, { id: 'main' }, { pin: undefined }, { pin: 'short' },
    { pin: entry.pin.slice(0, -1) + 't' }, { url: 'https://host.invalid:34443' },
    { url: 'http://192.0.2.4:34443' }, { url: entry.url + '/' }, { url: 'https://192.0.2.4' },
    { url: 'https://[2001:::2]:34443' }, { url: 'https://[::ffff]:034443' }, { rd: undefined },
    { rd: null }, { rd: false }, { rd: [entry.rd] },
  ]) assert.deepEqual(await nodes([{ ...entry, ...patch }]), [], Object.keys(patch).join());
  for (const patch of [
    ...Object.keys(entry.rd).map(key => ({ [key]: undefined })),
    { v: '1' }, { v: 2 }, { generation: 0 }, { generation: '7' }, { generation: 1.5 }, { generation: 2 ** 53 },
    { port: 34443 }, { port: 1023 }, { port: 65536 }, { port: '35443' }, { port: 35443.5 },
    { load: '1' }, { load: null }, { load: -1 }, { load: 101 }, { load: 0.1 },
    { maxStreams: 0 }, { maxStreams: 2 ** 31 }, { maxStreams: '2' }, { webOrigin: null },
  ]) {
    const bad = { ...entry, rd: { ...entry.rd, ...patch } };
    assert.deepEqual(await nodes([bad]), [], Object.keys(patch).join());
    assert.equal(parseRegionListPayload({ ...decode(sponsors.payload), regions: [bad] }, main, 'sponsors').regions.length, 1);
  }
  // Pro pool metadata alone does not relax RD requirements and preserves valid RD entries.
  const proPremium = { ...entry, pool: 'premium', pro: true };
  assert.equal((await nodes([proPremium])).length, 1);
  assert.deepEqual(await nodes([{ ...proPremium, rd: undefined }]), []);
  const ipv6 = { ...entry, url: 'https://[2001:db8::1]:34443', names: { en: 'North' },
    rd: { ...entry.rd, generation: Number.MAX_SAFE_INTEGER, load: 100 } };
  const [result] = await nodes([ipv6]);
  assert.equal(result.origin, 'https://[2001:db8::1]:35443');
  assert.equal(result.generation, Number.MAX_SAFE_INTEGER);
  assert.equal(result.names.en, 'North');
  assert.deepEqual(await nodes([ipv6, { url: 'https://[2001:db8:0:0::1]:35443' }]), []);
});

test('RD reserves primary, dedicated and ordinary origins before filtering malformed or excess entries', async () => {
  assert.deepEqual(await nodes([entry], endpoint), []);
  assert.deepEqual(await nodes([entry], entry.url), []);
  for (const conflict of [
    { id: entry.id }, { url: entry.url }, { url: endpoint }, { url: endpoint + '/ignored' },
    { ...entry, id: 'other', url: 'https://192.0.2.4:34444' },
    { ...entry, id: 'other', url: endpoint, rd: { ...entry.rd, port: 36443 } },
  ]) {
    assert.deepEqual(await nodes([entry, conflict]), []);
    assert.deepEqual(await nodes([conflict, entry]), []);
  }
  const padding = Array(MAX_LISTED_REGIONS).fill(null);
  assert.deepEqual(await nodes([entry, ...padding, { url: endpoint }]), []);
  assert.deepEqual(await nodes([...padding, entry]), []);
});

test('reserve sponsor origins for own-relay isolation even after a marker disappears', async () => {
  const raw = [
    { ...entry, rd: undefined },
    { id: 'stale', url: 'https://192.0.2.9:8443', rd: { port: 9443 } },
    { url: 'https://[2001:db8::9]:7443' },
    { url: 'https://sponsor.invalid:8443' },
    { url: 'not an origin' },
    ...Array(MAX_LISTED_REGIONS).fill(null),
    { url: 'https://192.0.2.10:8443' },
  ];
  const view = await verifyRdSponsors(await sign(raw), main, testKeys);
  assert.deepEqual(view.nodes, []);
  assert.deepEqual(view.origins, [
    entry.url, 'https://192.0.2.9:8443', 'https://192.0.2.9:9443', raw[2].url, raw[3].url, raw.at(-1).url,
  ]);
  assert.equal(rdOriginKey(raw[2].url), rdOriginKey('https://[2001:0db8:0:0::9]:07443'));
  assert.notEqual(rdOriginKey(raw[1].url), rdOriginKey('https://192.0.2.9:9443'));
  assert.equal(rdOriginKey(entry.url), rdOriginKey('https://[::ffff:c000:204]:34443'));
  assert.equal(rdOriginKey(entry.url), rdOriginKey('https://[::ffff:192.0.2.4]:34443'));
});

test('shared multi-node RD vectors rank measured routes and keep each credential on its own listener', async () => {
  const { nodes } = await verifyRdSponsors(multiSponsors, main, keys);
  const [one, two] = nodes;
  assert.deepEqual(nodes.map(node => node.load), [65, 8]);
  assert.equal(rankRdNodes(nodes, () => 20)[0], two);
  assert.equal(rankRdNodes(nodes, origin => origin === one.ordinary ? 20 : 150)[0], one);
  assert.equal(rankRdNodes(nodes, origin => origin === one.ordinary ? 300 : null)[0], one);
  assert.equal(rankRdNodes([two, { ...one, load: 8 }], () => null)[0].id, one.id);
  assert.equal(rankRdNodes([one, { ...two, penaltyMs: 115 }], () => 30)[0], one);
  assert.deepEqual(nodes, [one, two]);
  assert.ok(rdGrant(one, credential(token), now));
  assert.ok(rdGrant(two, credential(vectors.secondToken), now));
  assert.equal(rdGrant(one, credential(vectors.secondToken), now), null);
  assert.equal(rdGrant(two, credential(token), now), null);
});

test('the RD view is bound to a current primary token for the same login', () => {
  const login = { a: 'account', f: 'mobile_login-1', e: claims.e };
  const mainToken = credential(makeToken(login, 'kr1'));
  assert.equal(rdFamily(mainToken, login.a, now), login.f);
  assert.equal(rdFamily(null, login.a, now), null);
  assert.equal(rdFamily(mainToken, 'other', now), null);
  assert.equal(rdFamily(mainToken, login.a, claims.e), null);
  assert.equal(rdFamily({ ...mainToken, expiresAtMs: claims.e - 1 }, login.a, now), null);
  assert.equal(rdFamily(credential(makeToken(login)), login.a, now), null);
  for (const patch of [{ a: '' }, { f: '' }, { f: 2 }, { f: 'a/b' }, { f: 'x'.repeat(65) }]) {
    assert.equal(rdFamily(credential(makeToken({ ...login, ...patch }, 'kr1')), login.a, now), null);
  }
});

test('RD rejects ordinary, wrong-generation, expired and malformed credentials before use', async () => {
  const [node] = (await verifyRdSponsors(sponsors, main, keys)).nodes;
  const grant = rdGrant(node, credential(token), now);
  assert.equal(grant.account, vectors.a);
  assert.equal(grant.family, vectors.f);
  assert.ok(validRdGrant(grant, now));
  assert.equal(validRdGrant(grant, claims.e), false);
  assert.equal(rdGrant(node, credential(token, claims.e - 1), now), null);
  assert.equal(rdGrant(node, undefined, now), null);
  for (const bad of [
    'access', vectors.ordinary, token.replace('kr2.', 'kr1.'), token + '=', token.slice(0, -2),
    makeToken({ ...claims, extra: 'x'.repeat(4096) }), makeToken(null), makeToken([]),
  ]) assert.equal(rdGrant(node, credential(bad), now), null);
  for (const patch of [
    { rd: 8 }, { rd: '7' }, { n: 'other' }, { i: now - 1 }, { i: now + 300_001 }, { i: claims.e },
    { i: '1' }, { f: 'wrong' }, { a: 'wrong' }, { k: '' }, { k: 'k'.repeat(17) },
  ]) assert.equal(rdGrant(node, credential(makeToken({ ...claims, ...patch })), now), null);
  for (const patch of [
    { account: 'other' }, { family: 'other' }, { token: vectors.ordinary },
    { node: { ...node, generation: 8 } }, { node: { ...node, pin: 'invalid' } }, { node: { ...node, pin: null } },
    { node: { ...node, origin: node.ordinary } }, { node: { ...node, origin: 'https://wrong.invalid:35443' } },
  ]) assert.equal(validRdGrant({ ...grant, ...patch }, now), false);
});

test('RD renewal retains only the same authorized route, account and family', async () => {
  const [node] = (await verifyRdSponsors(sponsors, main, keys)).nodes;
  const initial = rdGrant(node, credential(token), now);
  const fresh = credential(makeToken({ ...claims, i: now + 1, e: claims.e + 1 }), claims.e + 1);
  const renewed = rdGrant({ ...node, load: 80 }, fresh, now + 1, initial);
  assert.ok(sameRdRoute(initial, renewed));
  assert.ok(!sameRdRoute(initial, rdGrant(node, fresh, now + 1)));
  for (const patch of [
    { maxStreams: 1 }, { pin: encodeBase64Url(new Uint8Array(32)) }, { origin: 'https://192.0.2.4:36443' },
  ]) assert.ok(!sameRdRoute(initial, rdGrant({ ...node, ...patch }, fresh, now + 1, initial)));
  for (const patch of [{ a: vectors.f }, { f: vectors.a }]) {
    const switched = credential(makeToken({ ...claims, ...patch }));
    assert.ok(!sameRdRoute(initial, rdGrant(node, switched, now, initial)));
  }
});
