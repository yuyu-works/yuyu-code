import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  ACCOUNT_REDIRECT_URI, AccountService, AccountSession, encodeBase64Url, rdGrant, utf8Encode, validRdGrant,
} from '../main/ets/index.ts';

const start = 1_700_000_000_000;
const hour = 3_600_000;
const turn = () => new Promise(resolve => setImmediate(resolve));
const reply = body => ({ status: 200, body: JSON.stringify(body) });

function nodeToken(id, issued, rd) {
  const claims = {
    n: id, a: '1'.repeat(32), f: '2'.repeat(32), k: 'test', i: issued, e: issued + hour, rd,
  };
  return 'kr2.' + encodeBase64Url(utf8Encode(JSON.stringify(claims))) + '.' + encodeBase64Url(new Uint8Array(64));
}

function batch(issued) {
  const expiresAt = issued + hour;
  return {
    token: `kr1.main-${issued}`, expiresAt, validUntil: issued + 3 * hour,
    nodeTokens: {
      near: { token: nodeToken('near', issued), expiresAt, validUntil: issued + 12 * hour },
      far: { token: nodeToken('far', issued), expiresAt, validUntil: issued + 2 * hour },
    },
  };
}

async function signedIn(first) {
  const vault = {
    value: null,
    read() { return this.value; },
    write(value) { this.value = value; },
  };
  const reading = {
    account: { id: 'account', email: 'test@example.invalid', name: 'Test' },
    subscription: { status: 'active' },
  };
  const f = { now: start, exchanges: 0, renew: () => ({ status: 503, body: '{}' }) };
  const service = new AccountService({
    async request(path) {
      if (path === '/api/v1/me') return reply(reading);
      if (path === '/api/v1/relay/token') return ++f.exchanges === 1 ? reply(first) : f.renew();
      if (path === '/api/v1/relay/token?rd=1') return reply(f.desktop);
      return reply({ access_token: 'access', refresh_token: 'refresh', expires_in: 360000 });
    },
  }, () => f.now);
  f.session = new AccountSession(service, vault, {
    randomToken: bytes => randomBytes(bytes).toString('base64url'),
    challenge: async verifier => createHash('sha256').update(verifier).digest('base64url'),
  }, () => {}, () => f.now);
  await f.session.signIn(
    { kind: 'harmonyos', name: 'Phone', os: 'HarmonyOS', arch: 'arm64', version: '1' }, async () => {});
  const state = JSON.parse(vault.value).pending.state;
  await f.session.completeSignIn(`${ACCOUNT_REDIRECT_URI}?state=${state}&code=code`);
  assert.equal((await f.session.relayToken())?.token, first.token);
  return f;
}

test('failed renewal leaves each relay usable until its own deadline, even after the main one expires', async () => {
  const first = batch(start);
  first.nodeTokens.wrong = first.nodeTokens.near;
  const f = await signedIn(first);
  const { near, far } = first.nodeTokens;
  f.now = first.expiresAt + 1;
  assert.equal((await f.session.relayToken())?.token, first.token);
  await turn();
  assert.equal(f.exchanges, 2);
  assert.equal(f.session.nodeToken('wrong'), null);
  assert.equal(f.session.nodeToken('near'), near.token);
  assert.equal(f.session.nodeToken('far'), far.token);
  f.now = far.validUntil;
  assert.equal(f.session.nodeToken('far'), null);
  assert.equal(f.session.usableRelayToken?.token, first.token);
  f.now = first.validUntil;
  assert.equal(f.session.usableRelayToken, null);
  assert.equal(await f.session.relayToken(), null);
  assert.equal(f.session.hasRelayToken, true);
  assert.equal(f.session.nodeToken('near'), near.token);
  f.now = near.validUntil;
  assert.equal(f.session.nodeToken('near'), null);
  assert.equal(f.session.hasRelayToken, false);
});

test('a pending renewal never blocks a dial and replaces both credentials when it returns', async () => {
  const first = batch(start);
  const f = await signedIn(first);
  const pending = Promise.withResolvers();
  f.renew = () => pending.promise;
  f.now = first.expiresAt - 5 * 60_000;
  try {
    assert.equal((await Promise.race([f.session.relayToken(), turn()]))?.token, first.token);
    await turn();
    assert.equal(f.exchanges, 2);
    f.now = first.expiresAt + 1;
    assert.equal(await Promise.race([f.session.mainRelayCredential('', true), turn()]), first.token);
    assert.equal(f.session.nodeToken('near'), first.nodeTokens.near.token);
    assert.equal(f.exchanges, 2);
    f.now = first.validUntil;
    assert.equal(f.session.usableRelayToken, null);
    assert.equal(f.session.nodeToken('near'), first.nodeTokens.near.token);
  } finally {
    pending.resolve(reply(batch(f.now)));
  }
  await turn();
  const renewed = batch(f.now);
  assert.equal(f.session.usableRelayToken?.token, renewed.token);
  assert.equal(f.session.nodeToken('near'), renewed.nodeTokens.near.token);
});

for (const [name, deadline] of [
  ['missing', undefined], ['early', start + hour / 2], ['string', String(start + 12 * hour)],
  ['over 24 hours', start + 24 * hour + 1],
]) {
  test(`validUntil (${name}) leaves the original expiry in force`, async () => {
    const first = batch(start);
    first.validUntil = deadline;
    first.nodeTokens.far.validUntil = deadline;
    first.nodeTokens.near.validUntil = start + 24 * hour;
    const f = await signedIn(first);
    f.now = first.expiresAt - 60_000;
    assert.equal(f.session.usableRelayToken?.token, first.token);
    assert.equal(f.session.nodeToken('far'), first.nodeTokens.far.token);
    f.now = first.expiresAt;
    assert.equal(f.session.usableRelayToken, null);
    assert.equal(f.session.nodeToken('far'), null);
    assert.equal(f.session.nodeToken('near'), first.nodeTokens.near.token);
    f.now = start + 24 * hour;
    assert.equal(f.session.nodeToken('near'), null);
  });
}

test('an ordinary exchange cannot put a desktop node into either the main or regional slot', async () => {
  const first = batch(start);
  const desktop = nodeToken('near', start, 7);
  first.nodeTokens.near.token = desktop;
  const f = await signedIn(first);
  assert.equal(f.session.nodeToken('near'), null);
  assert.equal(f.session.nodeToken('far'), first.nodeTokens.far.token);
  f.renew = () => reply({ ...first, token: desktop });
  await f.session.renewRelayToken();
  assert.equal(f.session.usableRelayToken?.token, first.token);
});

test('the separate desktop exchange still grants only one hour', async () => {
  const first = batch(start);
  const f = await signedIn(first);
  f.desktop = batch(start);
  f.desktop.nodeTokens.near.token = nodeToken('near', start, 7);
  const desktop = await f.session.rdRelayToken();
  assert.equal(desktop.expiresAtMs, first.expiresAt);
  const grant = rdGrant({
    id: 'near', generation: 7, maxStreams: 3, pin: encodeBase64Url(new Uint8Array(32)),
    origin: 'https://192.0.2.4:35443', ordinary: 'https://192.0.2.4:34443',
  }, desktop.nodeTokens.get('near'), start);
  assert.ok(grant);
  assert.equal(validRdGrant(grant, first.expiresAt - 1), true);
  assert.equal(validRdGrant(grant, first.expiresAt), false);
  assert.equal(f.session.nodeToken('near'), first.nodeTokens.near.token);
});
