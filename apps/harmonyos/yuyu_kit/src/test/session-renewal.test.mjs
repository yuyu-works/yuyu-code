// What a phone has to get right about sign-ins that a company server renews, from the browser to the
// last secret in its store.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CompanyServer, DAY, HOUR, ME, MINUTE, reply, REQUEST_ID, SECOND, settle, TOKEN, withPhone,
} from './company-server.mjs';

const SKEW_AND_REPLAY = [
  ['clock_skew', (clock) => ({ serverTime: Math.floor(clock.now / SECOND) })],
  ['replayed', () => ({})],
];

/** Lets time go by until the app has asked for one more renewal. */
async function nextRenewal({ clock, server }) {
  const sent = server.renewals().length;
  for (let seconds = 0; server.renewals().length === sent; seconds++) {
    assert.ok(seconds < 15 * 60, 'Nothing was renewed');
    await clock.pass(SECOND);
  }
  return server.renewals().at(-1);
}

const refuse = (status, error, reason, headers) => ({ path }) =>
  path === TOKEN ? reply(status, { error, reason }, headers) : null;

test('a sign-in goes on for days, with the key it began with', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  await phone.signIn();
  assert.equal(phone.state.reading.account.id, 'account-1');
  assert.equal(server.sessions[0].device.name, 'Test phone');
  const exchange = server.seen.find(({ form }) => form.grant_type === 'authorization_code');
  assert.match(exchange.body, /bind_pk=[^&]*%3D/);
  assert.match(exchange.form.code, /[+/=]/);
  const from = phone.states.length;

  const first = await nextRenewal(at);
  assert.equal(first.at - exchange.at, 15 * MINUTE - 3 * MINUTE - 15 * SECOND);
  assert.deepEqual(Object.keys(first.form).sort(), ['client_id', 'client_version', 'grant_type', 'refresh_token']);
  assert.equal(first.form.client_version, '1.4.0');

  await clock.pass(3 * DAY);
  await phone.toFront();
  phone.start();
  await phone.toFront();
  await clock.pass(HOUR);
  const sent = server.renewals().map(({ form }) => form.refresh_token);
  assert.equal(new Set(sent).size, sent.length);
  phone.assertQuiet(phone.states.slice(from));
  assert.equal(server.sessions.length, 1);
}));

// An answer counts whole seconds, so in the last one the server renews a sign-in for no time at all.
for (const extraMs of [0, 700]) {
  test(`ends when the server says it does, after saying when, with ${extraMs} ms to spare`, () =>
    withPhone(async ({ clock, server, phone }) => {
      server.sessionMs = 7 * DAY + extraMs;
      await phone.signIn();
      const endsAt = clock.now + 7 * DAY;
      assert.equal(phone.state.sessionEndsAt, endsAt);
      await clock.pass(7 * DAY - MINUTE);
      phone.assertQuiet();
      assert.equal(phone.state.sessionEndsAt, endsAt);
      const sent = server.renewals().length;
      const from = phone.states.length;
      await clock.pass(2 * MINUTE);
      assert.deepEqual(phone.states.slice(from).map(({ status, error }) => [status, error]), [['signedOut', 'expired']]);
      assert.equal(server.renewals().length, sent + 1);
      assert.equal(phone.secrets.size, 0);
    }));
}

test('renews once for ten requests turned away together, and not for one that hears late', () =>
  withPhone(async ({ server, phone }) => {
    await phone.signIn();
    const refused = await phone.access();
    server.dropAccess();
    const answers = await Promise.all(Array.from({ length: 10 }, () => phone.access(refused)));
    answers.push(await phone.access(refused));
    assert.equal(new Set(answers).size, 1);
    assert.match(answers[0], /^yca_/);
    assert.notEqual(answers[0], refused);
    assert.equal(server.renewals().length, 1);
    phone.assertQuiet();
  }));

test('takes a second refusal right after a renewal as the end', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  server.seen.length = 0;
  server.answer = ({ path }) => (path === ME ? reply(401, { error: 'invalid_token' }) : null);
  await phone.toFront();
  assert.deepEqual(server.seen.slice(0, 3).map(({ path }) => path), [ME, TOKEN, ME]);
  assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'invalid_token']);
  assert.equal(phone.secrets.size, 0);
  await settle();
  assert.equal(server.sessions[0].over, 'signed_out');
}));

test('keeps its refresh token from another server in the place of its own', () => withPhone(async (at) => {
  const { server, phone } = at;
  await phone.signIn();
  server.seen.length = 0;
  server.instanceId = '550e8400-e29b-41d4-a716-446655440030';
  await phone.toFront();
  await settle();
  assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'instance_mismatch']);
  assert.equal(phone.secrets.size, 0);
  assert.deepEqual(server.seen.map(({ path }) => path), [ME]);
}));

for (const [when, offlineMs] of [['', 0], [' after a time without a network', 16 * MINUTE]]) {
  test(`sends the same token again when answers get lost${when}, and keeps what the last one brought`, () =>
    withPhone(async (at) => {
      const { clock, server, phone } = at;
      await phone.signIn();
      phone.isOffline = offlineMs > 0;
      await clock.pass(offlineMs);
      phone.isOffline = false;
      let lost = 0;
      server.wayBack = ({ path }) => {
        if (path === TOKEN && lost++ < 3) throw new Error('socket hang up');
      };
      await nextRenewal(at);
      await clock.pass(20 * SECOND);
      const tries = server.renewals();
      assert.equal(tries.length, 4);
      assert.equal(new Set(tries.map(({ form }) => form.refresh_token)).size, 1);
      assert.equal(new Set(tries.map(({ headers }) => headers['yuyu-session-proof'])).size, 4);
      assert.ok(tries[3].at - tries[0].at < 30 * SECOND);
      assert.equal(phone.leases, 0);
      await clock.pass(DAY);
      phone.assertQuiet();
    }));
}

for (const [away, error] of [[20 * SECOND, ''], [40 * SECOND, 'signed_out_for_safety']]) {
  test(`killed before it saved a new token and opened ${away / SECOND} s later: ${error || 'goes on'}`, () =>
    withPhone(async (at) => {
      const { clock, server, phone } = at;
      await phone.signIn();
      server.wayBack = () => { phone.process.isAlive = false; };
      await nextRenewal(at);
      server.wayBack = null;
      await clock.pass(away);
      phone.start();
      await phone.toFront();
      const [first, second] = server.renewals();
      assert.equal(second.form.refresh_token, first.form.refresh_token);
      if (error === '') {
        await clock.pass(DAY);
        phone.assertQuiet();
      } else {
        assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', error]);
        assert.equal(phone.secrets.size, 0);
        await phone.signIn();
        phone.assertQuiet();
      }
    }));
}

for (const minutes of [10, -10]) {
  test(`renews with a clock ${minutes} minutes off that is then set the other way`, () => withPhone(async (at) => {
    const { clock, server, phone } = at;
    phone.clockOffMs = minutes * MINUTE;
    await phone.signIn();
    // Refused for its time once, then signed by the server's clock.
    assert.equal(server.seen.filter(({ path }) => path === TOKEN).length, 2);
    await nextRenewal(at);
    assert.equal(server.renewals().length, 1);
    phone.clockOffMs = -phone.clockOffMs;
    await phone.toFront();
    await clock.pass(HOUR);
    const times = server.renewals().map((request) => request.at);
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] <= 12 * MINUTE);
    phone.assertQuiet();
  }));
}

test('renews before anything else after 20 minutes of sleep', () => withPhone(async ({ clock, server, phone }) => {
  await phone.signIn();
  phone.toBackground();
  clock.sleep(20 * MINUTE);
  server.seen.length = 0;
  const from = phone.states.length;
  await phone.toFront();
  assert.deepEqual(server.seen.map(({ path }) => path), [TOKEN, ME]);
  phone.assertQuiet(phone.states.slice(from));
}));

for (const [what, trouble, fail] of [
  ['the company cannot confirm the sign-in', 'sign_in_unconfirmed', (server) => { server.isIdpDown = true; }],
  ['renewals are refused in words it does not know', 'service',
    (server) => { server.answer = refuse(404, 'something_new'); }],
]) {
  test(`says nothing while ${what}, until access runs out, and goes on by itself`, () => withPhone(async (at) => {
    const { clock, server, phone } = at;
    await phone.signIn();
    const from = phone.states.length;
    fail(server);
    await clock.pass(15 * MINUTE - SECOND);
    assert.ok(server.renewals().length > 1);
    phone.assertQuiet(phone.states.slice(from));

    await clock.pass(SECOND);
    assert.deepEqual([phone.state.status, phone.state.accessTrouble], ['signedIn', trouble]);
    await clock.pass(30 * MINUTE);
    const times = server.renewals().map((request) => request.at);
    const pauses = times.slice(1).map((time, i) => time - times[i]);
    assert.deepEqual(pauses.slice(0, 5).map((pause) => Math.round(pause / SECOND)), [33, 66, 132, 330, 330]);

    server.isIdpDown = false;
    server.answer = null;
    await clock.pass(6 * MINUTE);
    phone.assertQuiet();
    assert.equal(server.sessions.length, 1);
  }));
}

for (const [status, error, reason, shown] of [
  [400, 'invalid_grant', 'expired', 'expired'],
  [400, 'invalid_grant', 'refresh_token_reused', 'signed_out_for_safety'],
  [400, 'invalid_grant', 'authorization_code_reused', 'signed_out_for_safety'],
  [400, 'invalid_grant', 'signed_out_from_account_page', 'signed_out_elsewhere'],
  [400, 'invalid_grant', 'signed_out_by_admin', 'signed_out_by_admin'],
  [403, 'group_not_allowed', undefined, 'no_access'],
  [403, 'account_disabled', 'account_disabled', 'account_disabled'],
  [400, 'invalid_session_proof', 'signature', 'expired'],
]) {
  test(`is over, with nothing left of it, on ${status} ${error} ${reason ?? ''}`, () => withPhone(async (at) => {
    const { clock, server, phone } = at;
    await phone.signIn();
    server.answer = refuse(status, error, reason);
    await nextRenewal(at);
    assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', shown]);
    assert.equal(phone.secrets.size, 0);
    assert.equal(await phone.access(), null);
    assert.deepEqual(phone.logged, [
      `Company sign-in renewal: ${status} ${error}${reason === undefined ? '' : ` (${reason})`}, request ${REQUEST_ID}`,
    ]);
    const { length } = server.seen;
    await clock.pass(HOUR);
    phone.start();
    await phone.toFront();
    assert.equal(phone.state.error, shown);
    assert.equal(server.seen.length, length);
    server.answer = null;
    await phone.signIn();
    phone.assertQuiet();
  }));
}

for (const [what, trouble, fail] of [
  ['503 idp_unavailable', 'sign_in_unconfirmed', ({ server }) => { server.answer = refuse(503, 'idp_unavailable'); }],
  ['500 server_error', 'service', ({ server }) => { server.answer = refuse(500, 'server_error'); }],
  ['503 server_error', 'service', ({ server }) => { server.answer = refuse(503, 'server_error'); }],
  ['403 forbidden', 'service', ({ server }) => { server.answer = () => reply(403, { error: 'forbidden' }); }],
  ['401 invalid_token', 'service', ({ server }) => { server.answer = () => reply(401, { error: 'invalid_token' }); }],
  ['401 unauthorized', 'service', ({ server }) => { server.answer = () => reply(401, { error: 'unauthorized' }); }],
  ['404 something_new', 'service', ({ server }) => { server.answer = () => reply(404, { error: 'something_new' }); }],
  ['the page of a gateway', 'service', ({ server }) => { server.answer = () => reply(502, '<h1>Bad gateway</h1>'); }],
  ['no network', 'network', ({ phone }) => { phone.isOffline = true; }],
]) {
  test(`outlasts ${what}, which shows only once access has run out`, () => withPhone(async (at) => {
    const { clock, server, phone } = at;
    await phone.signIn();
    const from = phone.states.length;
    fail(at);
    await clock.pass(15 * MINUTE - SECOND);
    phone.assertQuiet(phone.states.slice(from));
    await clock.pass(SECOND);
    assert.deepEqual([phone.state.status, phone.state.accessTrouble], ['signedIn', trouble]);
    assert.equal(await phone.access(), null);

    phone.start();
    await phone.toFront();
    assert.deepEqual([phone.state.error, phone.state.accessTrouble], ['', trouble]);
    server.answer = null;
    if (phone.isOffline) {
      phone.isOffline = false;
      phone.session.wake();
      await settle();
    } else {
      // The user asks for another try.
      await phone.session.check();
    }
    phone.assertQuiet();
    assert.equal(server.sessions.length, 1);
  }));
}

test('is kept for the update a server asks for, which shows at once', () => withPhone(async (at) => {
  const { server, phone } = at;
  await phone.signIn();
  server.answer = refuse(426, 'client_upgrade_required');
  await nextRenewal(at);
  assert.deepEqual([phone.state.status, phone.state.accessTrouble], ['signedIn', 'client_upgrade_required']);
  server.answer = null;
  phone.start();
  await phone.toFront();
  phone.assertQuiet();
}));

for (const [status, error, seconds] of [[409, 'refresh_in_progress', 2], [429, 'rate_limited', 45]]) {
  test(`waits as long as it is told and says nothing on ${status} ${error}`, () => withPhone(async (at) => {
    const { clock, server, phone } = at;
    await phone.signIn();
    const from = phone.states.length;
    server.answer = refuse(status, error, undefined, { 'retry-after': `${seconds}` });
    await nextRenewal(at);
    server.answer = null;
    // Not even the user who looks at it makes it come back earlier.
    phone.session.wake();
    await clock.pass(seconds * SECOND - SECOND);
    assert.equal(server.renewals().length, 1);
    await clock.pass(SECOND);
    assert.equal(server.renewals().length, 2);
    phone.assertQuiet(phone.states.slice(from));
  }));
}

test('waits longer when whatever refuses a renewal asks for it', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  await phone.signIn();
  server.answer = refuse(404, 'something_new', undefined, { 'retry-after': '100' });
  await nextRenewal(at);
  await clock.pass(110 * SECOND - SECOND);
  assert.equal(server.renewals().length, 1);
  await clock.pass(SECOND);
  assert.equal(server.renewals().length, 2);
}));

for (const [reason, details] of SKEW_AND_REPLAY) {
  test(`signs again once, with a new number, when refused as ${reason}`, () => withPhone(async (at) => {
    const { server, phone } = at;
    await phone.signIn();
    let isTold = false;
    server.answer = ({ path }) => {
      if (path !== TOKEN || isTold) return null;
      isTold = true;
      return reply(400, { error: 'invalid_session_proof', reason, ...details(at.clock) });
    };
    await nextRenewal(at);
    assert.equal(server.renewals().length, 2);
    phone.assertQuiet();

    // One that is refused each time is trouble, and never the end of the sign-in.
    server.answer = ({ path }) =>
      path === TOKEN ? reply(400, { error: 'invalid_session_proof', reason, ...details(at.clock) }) : null;
    const { length } = server.renewals();
    await nextRenewal(at);
    assert.equal(server.renewals().length, length + 2);
    phone.assertQuiet();
  }));
}

test('uses its access to the end when the server stops renewing', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  await phone.signIn();
  server.answer = refuse(400, 'unsupported_grant_type');
  await nextRenewal(at);
  assert.equal(phone.state.status, 'signedIn');
  assert.equal(phone.secrets.size, 0);
  assert.match(await phone.access(), /^yca_/);
  phone.start();
  await phone.toFront();
  assert.equal(phone.state.status, 'signedIn');
  await clock.pass(3 * MINUTE + 15 * SECOND);
  await phone.toFront();
  assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'expired']);
  assert.equal(server.renewals().length, 1);
}));

test('puts nothing into the log that an answer could have copied from the request', () => withPhone(async (at) => {
  const { server, phone } = at;
  await phone.signIn();
  server.answer = ({ path, form: { refresh_token: secret } }) =>
    path === TOKEN ? reply(400, { error: secret, reason: secret }, { 'x-request-id': secret }) : null;
  await nextRenewal(at);
  assert.deepEqual(phone.logged, ['Company sign-in renewal: 400 ? (?), request ?']);
}));

test('a company sign-in applies its verified relay list before the browser or a reconnect', () =>
  withPhone(async ({ server, phone }) => {
    server.says = { policy: { version: 1, allowedRelayOrigins: ['https://new.corp.example'] } };
    const lists = [];
    phone.session.service.instanceConfig().beginDiscovery = () => doc => {
      assert.notEqual(phone.state.status, 'signedIn');
      lists.push(doc.policy.allowedRelayOrigins);
    };
    const start = await phone.openSignIn();
    assert.ok(start);
    assert.deepEqual(lists, [['https://new.corp.example']]);
    server.says = { instanceId: '550e8400-e29b-41d4-a716-446655440011' };
    await assert.rejects(phone.session.service.renewsSignIns(), { code: 'instance_mismatch' });
    assert.equal(lists.length, 1);
  }));

test('asks a server that renews nothing for the same as ever', () => withPhone(async ({ clock, server, phone }) => {
  server.renews = false;
  await phone.signIn();
  assert.deepEqual([...new URL(phone.opened).searchParams.keys()], [
    'client_id', 'client_version', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state',
  ]);
  assert.deepEqual(server.seen.map(({ method, path }) => `${method} ${path}`),
    ['GET /api/v1/instance', `POST ${TOKEN}`, `GET ${ME}`]);
  const [, exchange] = server.seen;
  assert.deepEqual(Object.keys(exchange.form),
    ['grant_type', 'client_id', 'redirect_uri', 'code', 'code_verifier']);
  assert.deepEqual(Object.keys(exchange.headers).sort(), ['accept', 'content-type']);
  assert.equal(phone.secrets.size, 0);
  await clock.pass(15 * MINUTE);
  await phone.toFront();
  assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'expired']);
  assert.equal(server.renewals().length, 0);
}));

test('does not take a server that gives no answer for one that renews nothing', () =>
  withPhone(async ({ server, phone }) => {
    const refused = async (status, error) => {
      assert.equal(await phone.openSignIn(), '');
      assert.deepEqual([phone.state.status, phone.state.error], [status, error]);
    };
    const gateway = ({ path }) => (path === '/api/v1/instance' ? reply(502, '<h1>Bad gateway</h1>') : null);
    server.answer = gateway;
    await refused('signedOut', 'service');
    // As from a page that wants the user to agree to something first, and from a server of the future.
    for (const unreadable of ['<h1>Welcome</h1>', '', { schemaVersion: 2, instanceId: server.instanceId }]) {
      server.answer = ({ path }) => (path === '/api/v1/instance' ? reply(200, unreadable) : null);
      await refused('signedOut', 'service');
    }
    server.answer = null;
    await phone.signIn();
    phone.isOffline = true;
    await refused('signedIn', 'network');
    phone.isOffline = false;
    server.answer = gateway;
    await refused('signedIn', 'service');
    server.answer = () => reply(200, '<h1>Welcome</h1>');
    await refused('signedIn', 'service');
    server.answer = null;
    phone.start();
    await phone.toFront();
    phone.assertQuiet();
    assert.equal(server.sessions.length, 1);
  }));

test('keeps a sign-in of 15 minutes when the company did not agree to more', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  server.isIdpDown = true;
  await phone.signIn();
  assert.equal(phone.state.status, 'signedIn');
  assert.equal(phone.secrets.size, 0);
  await clock.pass(15 * MINUTE);
  await phone.toFront();
  assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'expired']);
  assert.equal(server.renewals().length, 0);
}));

test('asks for no renewal where its key cannot be stored', () => withPhone(async ({ server, phone }) => {
  phone.broken.add('write');
  await phone.signIn();
  assert.equal(new URL(phone.opened).searchParams.has('bind_pk_sha256'), false);
  assert.equal(phone.state.status, 'signedIn');
  assert.equal(server.sessions[0].key, null);
}));

test('goes on from memory when a new token cannot be stored, and stores it once it can', () =>
  withPhone(async (at) => {
    const { clock, server, phone } = at;
    await phone.signIn();
    phone.broken.add('write');
    await nextRenewal(at);
    // The server would take the old one for stolen.
    assert.equal(phone.secrets.size, 0);
    await clock.pass(HOUR);
    phone.assertQuiet();
    phone.broken.clear();
    await phone.toFront();
    assert.equal(phone.secrets.size, 1);
    phone.start();
    await phone.toFront();
    phone.assertQuiet();
    assert.equal(server.sessions[0].over, null);
  }));

test('does not take a store that cannot be read for one that is empty', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  phone.broken.add('read');
  phone.start();
  await phone.toFront();
  assert.equal(phone.state.error, 'storage');
  phone.broken.clear();
  await phone.toFront();
  phone.assertQuiet();
  assert.equal(server.sessions[0].over, null);
}));

for (const [what, spoil, ends] of [
  ['damaged', () => '{"instanceId":', 0],
  ['another server’s', (record) => JSON.stringify({ ...JSON.parse(record), instanceId: 'another' }), 0],
  ['from another address', (record) => JSON.stringify({ ...JSON.parse(record), origin: 'https://another.example' }), 0],
  ['another account’s', (record) => JSON.stringify({ ...JSON.parse(record), accountId: 'another' }), 1],
]) {
  test(`does not use a stored sign-in that is ${what}`, () => withPhone(async ({ server, phone }) => {
    await phone.signIn();
    const [[name, record]] = phone.secrets;
    phone.secrets.set(name, spoil(record));
    phone.start();
    await phone.toFront();
    assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'expired']);
    assert.equal(phone.secrets.size, 0);
    assert.equal(server.renewals().length, 0);
    // Only the server that gave a token gets to see it again, and then to end it.
    assert.equal(server.seen.filter(({ path }) => path === '/api/oauth/revoke').length, ends);
  }));
}

test('starts nothing in the background, and ends and stores what is under way', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  await phone.signIn();
  let answer = () => {};
  server.wayBack = () => new Promise((resolve) => { answer = resolve; });
  await nextRenewal(at);
  phone.toBackground();
  assert.equal(phone.leases, 1);
  const before = new Map(phone.secrets);
  answer();
  server.wayBack = null;
  await settle();
  assert.equal(phone.leases, 0);
  assert.notDeepEqual(phone.secrets, before);
  await clock.pass(5 * HOUR);
  assert.equal(server.renewals().length, 1);
  phone.start();
  await phone.toFront();
  phone.assertQuiet();
}));

for (const when of ['before', 'after']) {
  test(`sends a token again whose answer got lost ${when} the app went to the background`, () => withPhone(async (at) => {
    const { clock, server, phone } = at;
    await phone.signIn();
    let lost = 0;
    let lose = () => {};
    server.wayBack = async () => {
      if (++lost > 2) return;
      if (lost === 2 && when === 'after') await new Promise((resolve) => { lose = resolve; });
      throw new Error('socket hang up');
    };
    await nextRenewal(at);
    phone.toBackground();
    lose();
    await settle();
    assert.equal(server.renewals().length, 2);
    assert.equal(phone.leases, 1);
    await clock.pass(5 * SECOND);
    assert.equal(server.renewals().length, 3);
    assert.equal(phone.leases, 0);
    await clock.pass(HOUR);
    assert.equal(server.renewals().length, 3);
    await phone.toFront();
    phone.assertQuiet();
  }));
}

test('leaves no key and no token behind when it signs out', () => withPhone(async (at) => {
  const { server, phone } = at;
  await phone.signIn();
  // The answer to a renewal that was under way brings a token nobody wants any more.
  let answer = () => {};
  server.wayBack = ({ form }) =>
    form.grant_type === 'refresh_token' ? new Promise((resolve) => { answer = resolve; }) : undefined;
  await nextRenewal(at);
  assert.equal(await phone.session.signOut(), true);
  answer();
  await settle();
  assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', '']);
  assert.equal(phone.secrets.size, 0);
  assert.equal(server.sessions[0].over, 'signed_out');
  assert.equal(server.seen.filter(({ path }) => path === '/api/oauth/revoke').length, 2);
  assert.equal(phone.leases, 0);
}));

for (const renews of [true, false]) {
  test(`tells a server that failed once more that it signed out, ${renews ? 'renewed' : 'not renewed'}`, () =>
    withPhone(async ({ clock, server, phone }) => {
      server.renews = renews;
      await phone.signIn();
      const revokes = () => server.seen.filter(({ path }) => path === '/api/oauth/revoke');
      server.answer = ({ path }) =>
        path === '/api/oauth/revoke' && revokes().length === 1 ? reply(503, { error: 'server_error' }) : null;
      assert.equal(await phone.session.signOut(), true);
      assert.deepEqual([phone.state.status, phone.state.error, phone.secrets.size], ['signedOut', '', 0]);
      assert.equal(server.sessions[0].over, null);
      await clock.pass(1499);
      assert.equal(revokes().length, 1);
      await clock.pass(1);
      assert.equal(server.sessions[0].over, 'signed_out');
      await clock.pass(MINUTE);
      assert.equal(new Set(revokes().map(({ form }) => form.token)).size, 1);
      assert.equal(revokes().length, 2);
      assert.equal(phone.state.error, '');
    }));
}

test('stays signed in when a secret could not be deleted', () => withPhone(async ({ server, phone }) => {
  await phone.signIn();
  phone.broken.add('remove');
  assert.equal(await phone.session.signOut(), false);
  assert.deepEqual([phone.state.status, phone.state.error], ['signedIn', 'storage']);
  assert.equal(server.sessions[0].over, null);
  phone.broken.clear();
  assert.equal(await phone.session.signOut(), true);
  assert.equal(phone.secrets.size, 0);
}));

test('leaves no key and no token behind when it goes to another server', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  const other = new CompanyServer(clock, '550e8400-e29b-41d4-a716-446655440020', 'https://yuyu.other.example');
  await phone.signIn();
  void phone.session.expireAndRevokeSelfHostedOnLeave();
  phone.use(other);
  await settle();
  assert.equal(phone.secrets.size, 0);
  assert.equal(server.sessions[0].over, 'signed_out');
  await phone.signIn();
  await clock.pass(HOUR);
  phone.assertQuiet();
  assert.equal(server.renewals().length, 0);

  phone.use(server);
  assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'expired']);
}));

test('leaves no key behind when a sign-in is cancelled, refused or never finished', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  await phone.openSignIn();
  assert.equal(phone.secrets.size, 1);
  phone.session.cancel();
  assert.equal(phone.secrets.size, 0);

  await phone.signInRefused('group_not_allowed');
  assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'group_not_allowed']);
  assert.equal(phone.secrets.size, 0);

  await phone.openSignIn();
  await clock.pass(11 * MINUTE);
  phone.start();
  assert.equal(phone.secrets.size, 0);
  assert.equal(server.sessions.length, 0);
}));

for (const [when, waitsAt] of [['its code is exchanged', TOKEN], ['the server says who signed in', ME]]) {
  test(`gives back a sign-in that is cancelled while ${when}`, () => withPhone(async ({ server, phone }) => {
    const back = await phone.openSignIn();
    let answer = () => {};
    server.wayBack = ({ path }) =>
      path === waitsAt ? new Promise((resolve) => { answer = resolve; }) : undefined;
    const completed = phone.session.completeSignIn(back);
    await settle();
    assert.equal(phone.state.status, 'signingIn');
    phone.session.cancel();
    answer();
    await completed;
    assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', '']);
    assert.equal(phone.secrets.size, 0);
    assert.equal(server.sessions[0].over, 'signed_out');
    phone.start();
    assert.equal(phone.state.status, 'signedOut');
  }));
}

test('finishes a sign-in after the app was killed behind the browser', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  const back = await phone.openSignIn();
  phone.start();
  assert.equal(phone.state.status, 'signingIn');
  assert.equal(await phone.session.completeSignIn(back), true);
  await clock.pass(HOUR);
  phone.assertQuiet();
  assert.equal(server.sessions[0].device.name, 'Test phone');
}));

test('signs in again before the end without a gap, and ends the sign-in before', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  await phone.signIn();
  const from = phone.states.length;
  // One that is given up changes nothing.
  await phone.signInRefused('access_denied');
  assert.equal(phone.secrets.size, 1);
  phone.start();
  await phone.toFront();
  phone.assertQuiet();
  await phone.openSignIn();
  await clock.pass(11 * MINUTE);
  phone.start();
  assert.equal(phone.secrets.size, 1);
  await phone.toFront();
  await clock.pass(HOUR);
  server.accountId = 'account-2';
  await phone.signIn();
  phone.assertQuiet(phone.states.slice(from));
  assert.equal(phone.state.reading.account.id, 'account-2');
  assert.equal(phone.secrets.size, 1);
  assert.deepEqual(server.sessions.map(({ over }) => over), ['signed_out', null]);
  await clock.pass(HOUR);
  phone.start();
  await phone.toFront();
  phone.assertQuiet();
}));
