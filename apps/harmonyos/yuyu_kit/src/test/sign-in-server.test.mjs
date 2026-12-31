// Which server answered a sign-in to a company server. It has to be the one the sign-in began at, before anything
// the answer says counts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_CLIENT_ID, ACCOUNT_ORIGIN, ACCOUNT_REDIRECT_URI } from '../main/ets/index.ts';
import { CompanyServer, HOUR, TOKEN, withPhone } from './company-server.mjs';

const ORIGIN = 'https://yuyu.corp.example';
const OTHER = 'https://yuyu.other.example';

/** What an answer can say of where it is from that is not the one address its sign-in began at. */
const MISNAMED = [
  ['nobody', []],
  ['another company server', [OTHER]],
  ['the official service', [ACCOUNT_ORIGIN]],
  ['it with a slash at the end', [`${ORIGIN}/`]],
  ['it with a capital letter', [ORIGIN.replace('yuyu', 'Yuyu')]],
  ['it with its port', [`${ORIGIN}:443`]],
  ['an empty address', ['']],
  ['it twice', [ORIGIN, ORIGIN]],
  ['it and then another', [ORIGIN, OTHER]],
  ['another and then it', [OTHER, ORIGIN]],
];

const exchanges = (server) => server.seen.filter(({ path }) => path === TOKEN);
const pendingOf = ({ files, server }) => JSON.parse(files.get(server.instanceId)).pending;

for (const mode of ['self-hosted', 'hosted']) {
  for (const [what, named] of MISNAMED) {
    test(`a sign-in at a server that calls itself ${mode} is over when the answer names ${what}`, async () => {
      for (const error of ['', 'group_not_allowed']) {
        for (const renews of [true, false]) {
          for (const isRestarted of [false, true]) {
            await withPhone(async ({ server, phone }) => {
              Object.assign(server, { mode, renews });
              const answer = await phone.openSignIn({ named, error });
              assert.equal(phone.secrets.size, renews && mode === 'self-hosted' ? 1 : 0);
              if (isRestarted) phone.start();
              assert.equal(await phone.session.completeSignIn(answer), true);
              assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'wrong_server']);
              assert.equal(exchanges(server).length, 0);
              assert.equal(pendingOf(phone), null);
              assert.equal(phone.secrets.size, 0);
              assert.deepEqual(phone.logged,
                [`A sign-in came back ${named.length === 0 ? 'without its server' : 'from another server'}`]);

              // It is over, so the right answer comes too late, and the user has to begin another.
              assert.equal(await phone.session.completeSignIn(server.browse(phone.opened)), false);
              assert.equal(exchanges(server).length, 0);
              await phone.signIn();
              assert.deepEqual([phone.state.status, phone.state.error], ['signedIn', '']);
            });
          }
        }
      }
    });
  }
}

for (const isRestarted of [false, true]) {
  const when = isRestarted ? ', after the app was killed behind the browser' : '';

  test(`a sign-in goes on as ever when its server answered${when}`, () => withPhone(async ({ server, phone }) => {
    const answer = await phone.openSignIn();
    const { verifier } = pendingOf(phone);
    if (isRestarted) phone.start();
    assert.equal(await phone.session.completeSignIn(answer), true);
    phone.assertQuiet();
    const [{ form }, ...more] = exchanges(server);
    assert.deepEqual(form, {
      grant_type: 'authorization_code', client_id: ACCOUNT_CLIENT_ID, redirect_uri: ACCOUNT_REDIRECT_URI,
      code: new URL(answer).searchParams.get('code'), code_verifier: verifier, bind_pk: form.bind_pk,
    });
    assert.deepEqual([more, phone.logged], [[], []]);
  }));

  test(`the server a sign-in began at says why nobody was signed in${when}`, async () => {
    for (const [error, shown] of [
      ['access_denied', ''], ['group_not_allowed', 'group_not_allowed'], ['provider_failed', 'provider_failed'],
      ['account_disabled', 'account_disabled'], ['client_upgrade_required', 'client_upgrade_required'],
      ['server_error', 'service'],
    ]) {
      await withPhone(async ({ server, phone }) => {
        const answer = await phone.openSignIn({ error });
        if (isRestarted) phone.start();
        assert.equal(await phone.session.completeSignIn(answer), true);
        assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', shown]);
        assert.equal(exchanges(server).length, 0);
        assert.deepEqual([pendingOf(phone), phone.secrets.size, phone.logged], [null, 0, []]);
      });
    }
  });
}

test('is settled by where it began, whichever server is in use when the answer comes', () =>
  withPhone(async ({ clock, server, phone }) => {
    const other = new CompanyServer(clock, '550e8400-e29b-41d4-a716-446655440020', OTHER);
    await phone.openSignIn();
    const answer = (named) => phone.session.completeSignIn(server.browse(phone.opened, { named }));
    phone.use(other);
    assert.equal(await answer([OTHER]), false);
    assert.equal(await answer([ORIGIN]), false);
    phone.use(server);
    assert.equal(phone.state.status, 'signingIn');
    assert.equal(await answer([OTHER]), true);
    assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', 'wrong_server']);
    assert.equal(await answer([ORIGIN]), false);
    assert.deepEqual([exchanges(server), other.seen], [[], []]);
  }));

test('leaves the sign-in there was when another server answers', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  await phone.signIn();
  const kept = new Map(phone.secrets);
  assert.equal(await phone.session.completeSignIn(await phone.openSignIn({ named: [OTHER] })), true);
  assert.deepEqual([phone.state.status, phone.state.error], ['signedIn', 'wrong_server']);
  assert.deepEqual(phone.secrets, kept);
  assert.equal(await phone.session.completeSignIn(server.browse(phone.opened)), false);
  assert.equal(exchanges(server).length, 1);
  phone.start();
  await phone.toFront();
  await clock.pass(HOUR);
  phone.assertQuiet();
  assert.deepEqual(server.sessions.map(({ over }) => over), [null]);
}));

for (const [what, response, shown] of [
  ['no server', { named: [] }, 'wrong_server'],
  ['another server', { named: [OTHER] }, 'wrong_server'],
  ['a group refusal', { error: 'group_not_allowed' }, 'group_not_allowed'],
  ['a provider failure', { error: 'provider_failed' }, 'provider_failed'],
]) {
  test(`a foreground check keeps the reason an early sign-in came back with ${what}`, () =>
    withPhone(async ({ clock, server, phone }) => {
      await phone.signIn();
      const answer = await phone.openSignIn(response);
      phone.toBackground();
      assert.equal(await phone.session.completeSignIn(answer), true);
      const from = phone.states.length;
      await phone.toFront();
      await clock.pass(HOUR);
      const updates = phone.states.slice(from);
      assert.ok(updates.some(({ busy }) => busy));
      assert.ok(server.renewals().length > 0);
      for (const { status, reading, error } of updates) {
        assert.deepEqual([status, reading?.account.id, error], ['signedIn', server.accountId, shown]);
      }
      assert.equal(server.sessions[0].over, null);
      const retry = await phone.openSignIn();
      assert.equal(phone.state.error, '');
      assert.equal(await phone.session.completeSignIn(retry), true);
      await phone.toFront();
      phone.assertQuiet();
    }));
}

test('an early sign-in failure stays with its account until sign-out or a server switch', () =>
  withPhone(async ({ clock, server, phone }) => {
    await phone.signIn();
    await phone.signInRefused('provider_failed');
    phone.isOffline = true;
    await phone.toFront();
    assert.equal(phone.state.error, 'provider_failed');
    phone.isOffline = false;
    assert.equal(await phone.session.signOut(), true);
    assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', '']);
    await phone.signIn();
    phone.assertQuiet();
    await phone.signInRefused('group_not_allowed');
    phone.use(new CompanyServer(clock, '550e8400-e29b-41d4-a716-446655440020', OTHER));
    assert.deepEqual([phone.state.status, phone.state.error], ['signedOut', '']);
    phone.use(server);
    await phone.toFront();
    phone.assertQuiet();
  }));

test('an answer to another sign-in is refused as ever, wherever it is from', () => withPhone(async ({ server, phone }) => {
  for (const [, named] of [...MISNAMED, ['', [ORIGIN]]]) {
    const answer = await phone.openSignIn({ named });
    assert.equal(await phone.session.completeSignIn(answer.replace('state=', 'state=x')), false);
    assert.equal(phone.state.status, 'signingIn');
    phone.session.cancel();
  }
  assert.deepEqual([exchanges(server), phone.logged], [[], []]);
}));
