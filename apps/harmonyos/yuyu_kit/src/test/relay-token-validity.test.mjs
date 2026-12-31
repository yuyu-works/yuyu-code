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
    account: { id: '1'.repeat(32), email: 'test@example.invalid', name: 'Test' },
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
  f.login = async () => {
    await f.session.signIn(
      { kind: 'harmonyos', name: 'Phone', os: 'HarmonyOS', arch: 'arm64', version: '1' }, async () => {});
    const state = JSON.parse(vault.value).pending.state;
    await f.session.completeSignIn(`${ACCOUNT_REDIRECT_URI}?state=${state}&code=code`);
  };
  await f.login();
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

test('automatic renewals share elapsed backoff across dials, node probes, and a wall clock change', async () => {
  const first = batch(start);
  first.validUntil = start + 12 * hour;
  const f = await signedIn(first);
  let elapsed = start + 50 * 60_000;
  f.session.renewal = { uptime: () => elapsed };
  let count = 1;
  const dial = async () => {
    assert.equal((await f.session.relayToken())?.token, first.token);
    await turn();
  };
  for (const minutes of [1, 2, 4, 8, 10, 10]) {
    await dial();
    assert.equal(f.exchanges, ++count);
    f.now += hour;
    elapsed += minutes * 60_000 - 1;
    await f.session.renewRelayToken(false);
    await dial();
    assert.equal(f.exchanges, count);
    elapsed++;
  }
  f.session.resetRelayRenewal();
  await dial();
  assert.equal(f.exchanges, ++count);
  f.session.resetRelayRenewal();
  await dial();
  assert.equal(f.exchanges, ++count);
  await f.session.renewRelayToken();
  assert.equal(f.exchanges, ++count);
});

test('a successful renewal cannot immediately retrigger and a 429 controls the next elapsed retry', async () => {
  for (const header of ['900', new Date(start + 15 * 60_000).toUTCString()]) {
    const first = batch(start);
    first.expiresAt = start + 60_000;
    const f = await signedIn(first);
    f.renew = () => ({ status: 429, headers: { 'retry-after': header, date: new Date(start).toUTCString() }, body: '{}' });
    const dial = async () => { await f.session.relayToken(); await turn(); };
    await dial();
    assert.equal(f.exchanges, 1);
    f.now += 60_000;
    await dial();
    assert.equal(f.exchanges, 2);
    f.session.resetRelayRenewal();
    f.now += 900_000 - 1;
    await dial();
    assert.equal(f.exchanges, 2);
    f.now++;
    await dial();
    assert.equal(f.exchanges, 3);
  }
});

test('a refused main grant cannot bypass Retry-After while a regional grant can still dial', async () => {
  const first = batch(start);
  const f = await signedIn(first);
  let elapsed = start + 50 * 60_000;
  f.session.renewal = { uptime: () => elapsed };
  f.renew = () => ({ status: 429, headers: { 'retry-after': '900' }, body: '{}' });
  assert.equal(await f.session.mainRelayCredential('', true), first.token);
  await turn();
  assert.equal(f.exchanges, 2);
  f.session.refuseRelayCredential(first.token);
  f.renew = () => ({ ...reply(batch(elapsed)), headers: { date: new Date(elapsed).toUTCString() } });
  for (const delta of [0, 0, 899999]) {
    elapsed += delta;
    f.now += hour;
    f.session.resetRelayRenewal();
    assert.equal(await f.session.mainRelayCredential(first.token, true), 'access');
    await f.session.renewRelayToken();
    assert.equal(f.exchanges, 2);
    assert.equal(f.session.nodeToken('near'), first.nodeTokens.near.token);
  }
  elapsed++;
  assert.equal(await f.session.mainRelayCredential(first.token, true), batch(elapsed).token);
  assert.equal(f.exchanges, 3);
});

const limited = () => ({ status: 429, headers: { 'retry-after': '900' }, body: '{}' });

for (const refused of ['main', 'far']) {
  test(`a late 429 still paces renewal after the ${refused} grant is refused`, async () => {
    const first = batch(start);
    const f = await signedIn(first);
    f.now += 50 * 60_000;
    const pending = Promise.withResolvers();
    f.renew = () => pending.promise;
    const renewal = f.session.renewRelayToken(false);
    await turn();
    assert.equal(f.exchanges, 2);
    if (refused === 'main') f.session.refuseRelayCredential(first.token);
    else assert.ok(f.session.dropNodeToken('far', f.session.nodeCredential('far')));
    pending.resolve(limited());
    await renewal;
    f.renew = () => reply(batch(f.now));
    f.session.resetRelayRenewal();
    await f.session.renewRelayToken(false);
    assert.equal(f.exchanges, 2);
    assert.equal(f.session.nodeToken('near'), first.nodeTokens.near.token);
    f.now += 899_999;
    await f.session.renewRelayToken();
    assert.equal(f.exchanges, 2);
    f.now++;
    await f.session.renewRelayToken(false);
    assert.equal(f.exchanges, 3);
  });
}

test('a replacement already in flight can succeed without erasing a late server hold', async () => {
  const first = batch(start);
  const f = await signedIn(first);
  f.now += 50 * 60_000;
  const old = Promise.withResolvers();
  const next = Promise.withResolvers();
  f.renew = () => old.promise;
  const cancelled = f.session.renewRelayToken(false);
  await turn();
  f.session.refuseRelayCredential(first.token);
  f.renew = () => next.promise;
  const replacement = f.session.renewRelayToken();
  await turn();
  assert.equal(f.exchanges, 3);
  old.resolve(limited());
  await cancelled;
  next.resolve(reply(batch(f.now)));
  await replacement;
  assert.equal(f.session.usableRelayToken?.token, batch(f.now).token);
  await f.session.renewRelayToken();
  assert.equal(f.exchanges, 3);
});

test('an empty cache can exchange on demand without lifting the server hold on subsequent renewals', async () => {
  const f = await signedIn(batch(start));
  f.now += 50 * 60_000;
  f.renew = limited;
  await f.session.renewRelayToken(false);
  assert.equal(f.exchanges, 2);
  f.session.discardRelayToken();
  f.renew = () => reply(batch(f.now));
  assert.equal((await f.session.relayToken())?.token, batch(f.now).token);
  await f.session.renewRelayToken();
  assert.equal(f.exchanges, 3);
});

test('a late 429 from an earlier sign-in does not pace the next one', async () => {
  const f = await signedIn(batch(start));
  f.now += 50 * 60_000;
  const pending = Promise.withResolvers();
  f.renew = () => pending.promise;
  const renewal = f.session.renewRelayToken(false);
  await turn();
  assert.equal(f.exchanges, 2);
  await f.session.signOut();
  await f.login();
  f.renew = () => reply(batch(f.now));
  assert.equal((await f.session.relayToken())?.token, batch(f.now).token);
  pending.resolve(limited());
  await renewal;
  await f.session.renewRelayToken();
  assert.equal(f.exchanges, 4);
});

test('a refused main grant skips local backoff if the server did not ask the client to wait', async () => {
  const first = batch(start);
  const f = await signedIn(first);
  f.now += 50 * 60_000;
  await f.session.renewRelayToken(false);
  assert.equal(f.exchanges, 2);
  const next = batch(f.now);
  f.renew = () => reply(next);
  assert.equal(await f.session.mainRelayCredential(first.token, true), next.token);
  assert.equal(f.exchanges, 3);
});

test('a refusal can still exchange on demand without any usable regional grant after a 429', async () => {
  const first = batch(start);
  delete first.nodeTokens;
  const f = await signedIn(first);
  f.now += 50 * 60_000;
  f.renew = () => ({ status: 429, headers: { 'retry-after': '900' }, body: '{}' });
  await f.session.renewRelayToken(false);
  assert.equal(f.exchanges, 2);
  const pending = Promise.withResolvers();
  f.renew = () => pending.promise;
  const retry = () => f.session.mainRelayCredential(first.token, true);
  const both = Promise.all([retry(), retry()]);
  await turn();
  assert.equal(f.exchanges, 3);
  const next = batch(f.now);
  pending.resolve(reply(next));
  assert.deepEqual(await both, [next.token, next.token]);
  assert.equal(f.exchanges, 3);
});

test('no usable grant bypasses renewal pacing but overlapping calls share the same attempt', async () => {
  const f = await signedIn(batch(start));
  f.now += 13 * hour;
  await Promise.all([f.session.relayToken(), f.session.relayToken()]);
  assert.equal(f.exchanges, 2);
  await f.session.relayToken();
  assert.equal(f.exchanges, 3);
});

test('a background renewal keeps settings quiet but account revocation still ends the login', async () => {
  for (const revoke of [false, true]) {
    const f = await signedIn(batch(start));
    f.now += 50 * 60_000;
    f.renew = () => revoke ? { status: 403, body: JSON.stringify({ error: 'account_disabled' }) }
      : { status: 503, body: '{}' };
    await f.session.relayToken();
    await turn();
    assert.equal(f.session.state.status, revoke ? 'signedOut' : 'signedIn');
    assert.equal(f.session.state.error, revoke ? 'account_disabled' : '');
    assert.equal(f.session.hasRelayToken, !revoke);
  }
});

test('a node-only extension uses the account Date while a purely legacy batch keeps local time', async () => {
  const f = await signedIn(batch(start));
  const partial = batch(start);
  delete partial.validUntil;
  partial.token = 'kr1.mixed';
  f.now += 2 * hour;
  f.renew = () => ({ ...reply(partial), headers: { date: new Date(start).toUTCString() } });
  await f.session.renewRelayToken();
  assert.equal(f.session.usableRelayToken?.token, partial.token);
  f.now += partial.nodeTokens.near.validUntil - start - 1;
  assert.equal(f.session.nodeToken('near'), partial.nodeTokens.near.token);
  f.now++;
  assert.equal(f.session.nodeToken('near'), null);
  const old = { token: 'kr1.legacy', expiresAt: start + hour };
  const service = new AccountService({
    request: async () => ({ ...reply(old), headers: { date: new Date(start).toUTCString() } }),
  }, () => start + 2 * hour);
  await assert.rejects(service.relayToken('access'));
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
