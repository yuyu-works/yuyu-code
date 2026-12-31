import {
  currentCryptoPrimitives, encodeBase64Url, HostClosedError, HostConnection, isTeamLeaveStep, RELAY_URL,
  yuyuSiteUrl, yuyuShownName, YUYU_HOST, YUYU_CONTACT_EMAIL,
} from '@yuyu/kit';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { DaemonRequests } from '../main/ets/state/DaemonRequests.ts';
import { AccountService, AccountError, ACCOUNT_CLIENT_ID, ACCOUNT_REDIRECT_URI, ACCOUNT_ORIGIN } from '../../../yuyu_kit/src/main/ets/protocol/AccountClient.ts';
import { AccountSession, accountCallback, defaultAccountInstanceConfig } from '../../../yuyu_kit/src/main/ets/protocol/AccountClient.ts';
import { SessionRenewal } from '../../../yuyu_kit/src/main/ets/protocol/SessionRenewal.ts';

const client = { kind: 'harmonyos', name: 'Harmony phone', os: 'HarmonyOS 6.1', arch: 'arm64', version: '0.0.1' };
const reading = {
  account: { id: 'account-id', email: 'test@example.invalid', name: 'Test' },
  subscription: { status: 'active' },
  plan: { id: 'pro', name: 'Pro', maxDevices: 5, storageBytes: 1024 },
  usage: { devices: 2, storageBytes: 128 },
};
const tokenBody = { access_token: 'access-one', refresh_token: 'refresh-one', expires_in: 3600 };
const crypto = {
  randomToken: (bytes) => randomBytes(bytes).toString('base64url'),
  challenge: async (verifier) => createHash('sha256').update(verifier).digest('base64url'),
};
const gate = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

const companyId = '550e8400-e29b-41d4-a716-446655440010';
const companyOrigin = 'https://yuyu.corp.example';
/** What an answer says of the servers it is from. */
const from = (...named) => named.map((name) => `&iss=${encodeURIComponent(name)}`).join('');

function setup(server = defaultAccountInstanceConfig()) {
  const vault = {
    value: null,
    fail: false,
    read() { return this.value; },
    write(value) {
      if (this.fail) throw new AccountError('storage');
      this.value = value;
    },
  };
  const fixture = { vault, requests: [], now: 100000, url: '', states: [], logged: [], later: [], respond: null };
  const transport = {
    async request(path, method, headers, body) {
      const request = { path, method, headers, fields: Object.fromEntries(new URLSearchParams(body)) };
      fixture.requests.push(request);
      if (fixture.respond) return fixture.respond(request);
      const result = path === '/api/v1/me' ? reading :
        path === '/api/v1/relay/token' ? { token: 'relay-only', expiresAt: fixture.now + 3600000 } : tokenBody;
      return { status: 200, body: JSON.stringify(result) };
    },
  };
  fixture.service = new AccountService(transport, () => fixture.now, server);
  fixture.newSession = () => new AccountSession(fixture.service, vault, crypto,
    (state) => fixture.states.push(state), () => fixture.now, null, (line) => fixture.logged.push(line),
    (delayMs, run) => fixture.later.push({ delayMs, run }));
  fixture.session = fixture.newSession();
  fixture.begin = async () => {
    await fixture.session.signIn(client, async (url) => { fixture.url = url; });
    return JSON.parse(vault.value).pending;
  };
  /** The app starts again over what it kept, with the start of the sign-in written down as `origin` or not at all. */
  fixture.restart = (origin) => {
    const saved = JSON.parse(vault.value);
    saved.pending.origin = origin;
    vault.value = JSON.stringify(saved);
    fixture.session = fixture.newSession();
  };
  fixture.callback = (state, suffix = 'code=authorization-code') =>
    `${ACCOUNT_REDIRECT_URI}?state=${state}&${suffix}`;
  fixture.login = async () => {
    const pending = await fixture.begin();
    await fixture.session.completeSignIn(fixture.callback(pending.state));
  };
  return fixture;
}

function platformSetup(options = {}) {
  const f = setup();
  f.lockCount = 0;
  f.relock = () => {
    f.locked = true;
    f.lockCount++;
    f.locked = false;
  };
  f.preference = 'system';
  f.systemLanguage = 'zh-Hans';
  f.destroyed = 0;
  f.logErrors = [];
  f.bundleInfo = options.bundleInfo ?? { versionName: '9.8.7', versionCode: 42 };
  f.bundleError = options.bundleError ?? null;
  f.bundleCalls = 0;
  f.vault.initialize = () => {};
  const bundleManager = {
    BundleFlag: { GET_BUNDLE_INFO_DEFAULT: 0 },
    getBundleInfoForSelfSync: () => {
      f.bundleCalls++;
      if (f.bundleError !== null) {
        throw f.bundleError;
      }
      return f.bundleInfo;
    },
  };
  const versionSource = readFileSync(new URL('../main/ets/state/AppVersion.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '').replace(/^export /gm, '');
  const versionFactory = new Function('bundleManager', stripTypeScriptTypes(versionSource) +
    '\nreturn { FALLBACK_APP_VERSION, FALLBACK_APP_VERSION_CODE, readAppBundleVersion, getAppBundleVersion, getAppVersionName, getAppVersionCode };');
  f.version = versionFactory(bundleManager);
  const bindings = {
    securityLock: {
      snapshot: () => ({ locked: f.locked === true }),
      get lockCount() { return f.lockCount; },
    },
    AccountService, AccountSession, AccountError, ACCOUNT_ORIGIN, isTeamLeaveStep,
    yuyuSiteUrl, yuyuShownName, YUYU_HOST, YUYU_CONTACT_EMAIL,
    SecureAccountVault: function () { return f.vault; },
    SecureSessionVault: class { constructor() { assert.fail('the official service has no secrets of its own to keep'); } },
    SessionRenewal,
    keepRunning: () => () => {},
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => 1_000_000 },
    DaemonRequests,
    DaemonRequestStore: class { initialize() {} },
    getAppVersionName: f.version.getAppVersionName,
    deviceInfo: { marketName: 'Test phone', osFullName: '6.1', abiList: 'arm64' },
    i18n: { System: { getSystemLanguage: () => f.systemLanguage } },
    loadAppearancePrefs: () => ({ language: f.preference }),
    AppStorage: { setOrCreate: (_key, state) => f.states.push(state) },
    currentCryptoPrimitives: () => ({ randomBytes, sha256: async (bytes) => createHash('sha256').update(bytes).digest() }),
    encodeBase64Url: (bytes) => Buffer.from(bytes).toString('base64url'),
    utf8Encode: (text) => Buffer.from(text),
    hilog: {
      error: (...args) => { f.logErrors.push(args); },
      warn: (...args) => { f.logged.push(args.at(-1)); },
    },
    http: {
      RequestMethod: { GET: 'GET', POST: 'POST', DELETE: 'DELETE' },
      HttpDataType: { STRING: 'STRING' },
      createHttp: () => ({
        request: async (url, options) => {
          if (options.extraData === '') {
            throw Object.assign(new Error('parameter error'), { code: 401 });
          }
          const request = {
            path: new URL(url).pathname, method: options.method, headers: options.header,
            fields: Object.fromEntries(new URLSearchParams(options.extraData ?? '')), options,
          };
          f.requests.push(request);
          const response = f.respond ? await f.respond(request) : {
            status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading : tokenBody),
          };
          return { responseCode: response.status, result: response.body, header: response.headers };
        },
        destroy: () => { f.destroyed++; },
      }),
    },
  };
  const source = readFileSync(new URL('../main/ets/state/AccountState.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '').replace(/^export /gm, '');
  const factory = new Function(...Object.keys(bindings), stripTypeScriptTypes(source) +
    '\nreturn { accountSession, initializeAccount, signInAccount, refreshAccount, confirmAccountSignOut, openAccountDevices, openAccountTeams, openAccountManage, accountMessage, SIGN_OUT_CANCEL_COLOR, SIGN_OUT_CONFIRM_COLOR };');
  f.platform = factory(...Object.values(bindings));
  f.session = f.platform.accountSession;
  return f;
}

test('the hosted team leave transport passes Retry-After without exposing other headers', async () => {
  const f = platformSetup();
  await f.login();
  f.respond = () => ({ status: 429, body: '', headers: { 'Retry-After': '42', Other: 'unused' } });
  const path = '/api/v1/teams/00000000-0000-4000-8000-000000000001/leave/preview';
  const response = await f.session.request({ path, method: 'POST', body: '{}', canSend: () => true });
  assert.deepEqual(response.headers, { 'retry-after': '42' });
});

test('HarmonyOS OAuth contract, PKCE S256, profile and plan usage are used end to end', async () => {
  const f = setup();
  f.session.setLanguage('zh-CN');
  const pending = await f.begin();
  const url = new URL(f.url);
  assert.equal(ACCOUNT_CLIENT_ID, 'yuyu-harmonyos');
  assert.equal(ACCOUNT_REDIRECT_URI, 'com.anzhiyu.yuyucode.harmonyos:/signin/callback');
  assert.equal(JSON.parse(url.searchParams.get('client_info')).kind, 'harmonyos');
  assert.equal(url.origin, 'https://code.anzhiyu.com');
  assert.equal(url.pathname, '/signin/app/');
  assert.equal(url.searchParams.get('client_id'), ACCOUNT_CLIENT_ID);
  assert.equal(url.searchParams.get('redirect_uri'), ACCOUNT_REDIRECT_URI);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge'), await crypto.challenge(pending.verifier));
  assert.equal(JSON.parse(url.searchParams.get('client_info')).os, client.os);
  assert.equal(f.session.state.status, 'signingIn');
  assert.equal(await f.session.completeSignIn(f.callback(pending.state, 'code=a%2Bb%26c')), true);
  assert.equal(f.requests[0].fields.code, 'a+b&c');
  assert.equal(f.requests[0].fields.code_verifier, pending.verifier);
  assert.equal(f.requests[0].fields.redirect_uri, ACCOUNT_REDIRECT_URI);
  assert.equal(f.requests[1].headers.Authorization, 'Bearer access-one');
  assert.equal(f.requests[1].headers['Accept-Language'], 'zh-CN');
  assert.equal(f.session.state.status, 'signedIn');
  assert.deepEqual(f.session.state.reading, reading);
  assert.equal(JSON.parse(f.vault.value).refreshToken, 'refresh-one');
  assert.equal(f.vault.value.includes('access-one'), false);
  assert.equal(JSON.stringify(f.states).includes('refresh-one'), false);
  assert.equal(JSON.stringify(f.states).includes(pending.verifier), false);
});

test('callbacks require the exact path, query and matching state, with no duplicate parameters', async () => {
  const f = setup();
  const pending = await f.begin();
  for (const uri of [
    'https://evil.invalid/signin/callback?state=x&code=x',
    'com.anzhiyu.yuyucode.harmonyos://evil.invalid/signin/callback?state=x&code=x',
    'sh.kettu.android:/signin/callback?state=x&code=x',
    `${ACCOUNT_REDIRECT_URI}/extra?state=x&code=x`,
    f.callback('wrong'),
    f.callback(pending.state) + '&state=duplicate',
    f.callback(pending.state) + '&code=duplicate',
    f.callback(pending.state) + '#fragment',
    f.callback(pending.state, 'code=%zz'),
  ]) {
    assert.equal(await f.session.completeSignIn(uri), false);
    assert.equal(f.session.state.status, 'signingIn');
  }
  assert.equal(f.requests.length, 0);
  assert.equal(accountCallback(f.callback(pending.state, 'code=one+two')).code, 'one two');
});

test('a sign-in does not count when another server answered', async () => {
  for (const named of [
    [companyOrigin], [`${ACCOUNT_ORIGIN}/`], [ACCOUNT_ORIGIN.replace('code', 'Code')], [`${ACCOUNT_ORIGIN}:443`], [''],
    [ACCOUNT_ORIGIN, ACCOUNT_ORIGIN], [ACCOUNT_ORIGIN, companyOrigin], [companyOrigin, ACCOUNT_ORIGIN],
  ]) {
    for (const outcome of ['code=authorization-code', 'error=device_limit']) {
      for (const isRestarted of [false, true]) {
        const f = setup();
        const pending = await f.begin();
        if (isRestarted) f.session = f.newSession();
        const label = `${named}, ${outcome}, restarted: ${isRestarted}`;
        assert.equal(await f.session.completeSignIn(f.callback(pending.state, outcome + from(...named))), true, label);
        assert.deepEqual([f.session.state.status, f.session.state.error], ['signedOut', 'wrong_server'], label);
        assert.equal(JSON.parse(f.vault.value).pending, null, label);
        assert.deepEqual(f.logged, ['A sign-in came back from another server'], label);
        // It is over, so the right answer comes too late, and the user has to begin another.
        const late = f.callback(pending.state, `code=authorization-code${from(ACCOUNT_ORIGIN)}`);
        assert.equal(await f.session.completeSignIn(late), false, label);
        assert.equal(f.requests.length, 0, label);
        await f.login();
        assert.equal(f.session.state.status, 'signedIn', label);
      }
    }
  }
});

test('a sign-in goes on as ever when its server answered or none is named', async () => {
  for (const named of [[], [ACCOUNT_ORIGIN]]) {
    // Older versions did not write down where it began.
    for (const restart of [() => {}, (f) => f.restart(ACCOUNT_ORIGIN), (f) => f.restart(undefined)]) {
      const f = setup();
      const pending = await f.begin();
      assert.equal(pending.origin, ACCOUNT_ORIGIN);
      restart(f);
      await f.session.completeSignIn(f.callback(pending.state, `error=device_limit${from(...named)}`));
      assert.deepEqual([f.session.state.status, f.session.state.error], ['signedOut', 'device_limit']);
      assert.equal(f.requests.length, 0);

      const { state, verifier } = await f.begin();
      restart(f);
      await f.session.completeSignIn(f.callback(state, `code=authorization-code${from(...named)}`));
      assert.equal(f.session.state.status, 'signedIn');
      assert.deepEqual(f.requests[0].fields, {
        grant_type: 'authorization_code', client_id: ACCOUNT_CLIENT_ID, redirect_uri: ACCOUNT_REDIRECT_URI,
        code: 'authorization-code', code_verifier: verifier,
      });
      assert.deepEqual(f.logged, []);
    }
  }
});

test('a sign-in goes on only at the address it began at', async () => {
  for (const named of [[], [ACCOUNT_ORIGIN], [companyOrigin]]) {
    const f = setup();
    const pending = await f.begin();
    f.restart(companyOrigin);
    await f.session.completeSignIn(f.callback(pending.state, `code=authorization-code${from(...named)}`));
    assert.deepEqual([f.session.state.status, f.session.state.error], ['signedOut', 'wrong_server']);
    assert.equal(f.requests.length, 0);
  }
});

test('an added server has to name itself, whatever it says of itself', async () => {
  for (const added of [
    { instanceId: companyId, origin: companyOrigin }, { origin: companyOrigin }, { instanceId: companyId },
  ]) {
    const server = { ...defaultAccountInstanceConfig(), ...added };
    assert.equal(server.mode, 'hosted');
    const f = setup(server);
    let pending = await f.begin();
    await f.session.completeSignIn(f.callback(pending.state));
    assert.deepEqual([f.session.state.status, f.session.state.error], ['signedOut', 'wrong_server']);
    assert.deepEqual(f.logged, ['A sign-in came back without its server']);
    // Nor does it count where nobody wrote down that it began there.
    const answer = `code=authorization-code${from(server.origin)}`;
    pending = await f.begin();
    f.restart(undefined);
    await f.session.completeSignIn(f.callback(pending.state, answer));
    assert.deepEqual([f.session.state.status, f.session.state.error], ['signedOut', 'wrong_server']);
    assert.equal(f.requests.length, 0);
    pending = await f.begin();
    await f.session.completeSignIn(f.callback(pending.state, answer));
    assert.equal(f.session.state.status, 'signedIn');
  }
});

test('a sign-in that another server answered is over even where that cannot be stored', async () => {
  const f = setup();
  const pending = await f.begin();
  f.vault.fail = true;
  await f.session.completeSignIn(f.callback(pending.state, `code=authorization-code${from(companyOrigin)}`));
  assert.equal(f.session.state.error, 'storage');
  f.vault.fail = false;
  const late = f.callback(pending.state, `code=authorization-code${from(ACCOUNT_ORIGIN)}`);
  assert.equal(await f.session.completeSignIn(late), false);
  assert.equal(f.requests.length, 0);
  assert.equal(f.session.cancel(), true);
  await f.login();
  assert.equal(f.session.state.status, 'signedIn');
});

test('pending sign-in survives process restart and is consumed only once', async () => {
  const f = setup();
  const pending = await f.begin();
  f.session = f.newSession();
  assert.equal(f.session.initialize(), true);
  const hold = gate();
  f.respond = async (request) => {
    if (request.path === '/api/oauth/token') await hold.promise;
    return { status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading : tokenBody) };
  };
  const completion = f.session.completeSignIn(f.callback(pending.state));
  await tick();
  assert.equal(await f.session.completeSignIn(f.callback(pending.state)), false);
  assert.equal(JSON.parse(f.vault.value).pending, null);
  hold.resolve();
  await completion;
  assert.equal(f.requests.filter((r) => r.path === '/api/oauth/token').length, 1);
  assert.equal(f.session.state.status, 'signedIn');
});

test('cancel before crypto finishes prevents browser launch and persistence', async () => {
  const f = setup();
  const hold = gate();
  const session = new AccountSession(f.service, f.vault,
    { ...crypto, challenge: async () => hold.promise }, () => {});
  const signing = session.signIn(client, async () => { assert.fail('browser must stay closed'); });
  assert.equal(session.cancel(), true);
  hold.resolve('challenge');
  await signing;
  assert.equal(session.state.status, 'signedOut');
  assert.equal(JSON.parse(f.vault.value).pending, null);
});

test('cancel during exchange revokes late credentials and never signs back in', async () => {
  const f = setup();
  const pending = await f.begin();
  const hold = gate();
  f.respond = async (request) => {
    if (request.path === '/api/oauth/token') await hold.promise;
    return { status: 200, body: JSON.stringify(tokenBody) };
  };
  const completion = f.session.completeSignIn(f.callback(pending.state));
  await tick();
  assert.equal(f.session.cancel(), true);
  hold.resolve();
  await completion;
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(f.requests.some((r) => r.path === '/api/v1/me'), false);
  assert.equal(f.requests.at(-1).path, '/api/oauth/revoke');
  assert.equal(f.requests.at(-1).fields.token, 'refresh-one');
  assert.equal(JSON.parse(f.vault.value).refreshToken, '');
});

test('browser failure, cancellation and service denial have safe visible states', async () => {
  const f = setup();
  await f.session.signIn(client, async () => { throw new Error('sensitive-url'); });
  assert.equal(f.session.state.error, 'browser');
  assert.equal(f.session.state.status, 'signedOut');
  for (const [error, expected] of [['access_denied', ''], ['device_limit', 'device_limit'], ['account_disabled', 'account_disabled'], ['secret-message', 'service']]) {
    const pending = await f.begin();
    await f.session.completeSignIn(f.callback(pending.state, `error=${error}`));
    assert.equal(f.session.state.error, expected);
    assert.equal(f.session.state.status, 'signedOut');
  }
  assert.equal(f.requests.length, 0);
});

test('expired authorization cannot exchange a code', async () => {
  const f = setup();
  const pending = await f.begin();
  f.now = pending.expiresAt;
  await f.session.completeSignIn(f.callback(pending.state));
  assert.equal(f.session.state.error, 'expired');
  assert.equal(f.requests.length, 0);
});

test('secure storage failure blocks browser launch and exposes recovery', async () => {
  const f = setup();
  f.vault.fail = true;
  await f.session.signIn(client, async () => { assert.fail('must persist PKCE before opening'); });
  assert.equal(f.session.state.error, 'storage');
  assert.equal(f.session.cancel(), false);
  f.vault.fail = false;
  assert.equal(f.session.cancel(), true);
  assert.equal(f.session.state.status, 'signedOut');
});

test('a failed credential commit never reports successful sign-in', async () => {
  const f = setup();
  const pending = await f.begin();
  f.respond = async (request) => {
    if (request.path === '/api/v1/me') f.vault.fail = true;
    return { status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading : tokenBody) };
  };
  await f.session.completeSignIn(f.callback(pending.state));
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(f.session.state.error, 'storage');
  assert.equal(f.requests.at(-1).path, '/api/oauth/revoke');
});

test('restored sessions refresh once across concurrent relay token callers', async () => {
  const f = setup();
  await f.login();
  f.requests.length = 0;
  f.session = f.newSession();
  const hold = gate();
  f.respond = async (request) => {
    if (request.path === '/api/oauth/token') await hold.promise;
    return { status: 200, body: JSON.stringify(request.path === '/api/v1/relay/token'
      ? { token: 'relay-only', expiresAt: f.now + 3600000 } : tokenBody) };
  };
  const first = f.session.relayToken();
  const second = f.session.relayToken();
  await tick();
  assert.equal(f.requests.filter((r) => r.path === '/api/oauth/token').length, 1);
  hold.resolve();
  const results = await Promise.all([first, second]);
  assert.equal(results[0].token, 'relay-only');
  assert.equal(results[1].token, 'relay-only');
  assert.equal(f.requests[0].fields.grant_type, 'refresh_token');
});

test('main relay uses access credentials with unknown or unsupported features and no credentials while signed out', async () => {
  const f = setup();
  assert.equal(await f.session.mainRelayCredential(), null);
  assert.equal(f.session.hasRelayToken, false);
  assert.equal(f.requests.length, 0);
  await f.login();
  f.requests.length = 0;
  assert.equal(await f.session.mainRelayCredential(), 'access-one');
  assert.equal(await f.session.mainRelayCredential('', false), 'access-one');
  assert.equal(f.requests.length, 0);
  assert.equal(f.session.hasRelayToken, false);
});

test('main relay prefers scoped credentials when supported and reports their actual expiry', async () => {
  const f = setup();
  await f.login();
  assert.equal(await f.session.mainRelayCredential('', true), 'relay-only');
  assert.equal(f.session.hasRelayToken, true);
  f.now += 3600000 - 1;
  assert.equal(f.session.hasRelayToken, true);
  f.now++;
  assert.equal(f.session.hasRelayToken, false);
});

test('refusing an access credential rotates access once and keeps the scoped credential', async () => {
  const f = setup();
  await f.login();
  await f.session.relayToken();
  const generation = f.session.sessionGeneration;
  f.requests.length = 0;
  const hold = gate();
  f.respond = async () => {
    await hold.promise;
    return { status: 200, body: JSON.stringify({ ...tokenBody, access_token: 'access-two', refresh_token: 'refresh-two' }) };
  };
  const first = f.session.mainRelayCredential('access-one', false);
  const second = f.session.mainRelayCredential('access-one', true);
  await tick();
  assert.equal(f.session.hasRelayToken, true);
  hold.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['access-two', 'relay-only']);
  assert.deepEqual(f.requests.map((r) => r.path), ['/api/oauth/token']);
  assert.equal(f.session.sessionGeneration, generation);
  assert.equal(f.session.hasRelayToken, true);
  assert.equal((await f.session.relayToken()).token, 'relay-only');
});

test('refusing a scoped credential renews only that credential and shares concurrent renewal', async () => {
  const f = setup();
  await f.login();
  await f.session.relayToken();
  f.requests.length = 0;
  const hold = gate();
  f.respond = async () => {
    await hold.promise;
    return { status: 200, body: JSON.stringify({ token: 'relay-two', expiresAt: f.now + 3600000 }) };
  };
  const pending = [f.session.mainRelayCredential('relay-only', true), f.session.mainRelayCredential('relay-only', true)];
  assert.equal(f.session.hasRelayToken, false);
  await tick();
  hold.resolve();
  assert.deepEqual(await Promise.all(pending), ['relay-two', 'relay-two']);
  assert.deepEqual(f.requests.map((r) => r.path), ['/api/v1/relay/token']);
  assert.equal(await f.session.mainRelayCredential('', false), 'access-one');
  assert.equal(f.session.hasRelayToken, true);
});

test('a refused scoped credential is forgotten when features stop supporting it', async () => {
  const f = setup();
  await f.login();
  await f.session.relayToken();
  f.requests.length = 0;
  assert.equal(await f.session.mainRelayCredential('relay-only', false), 'access-one');
  assert.equal(f.session.hasRelayToken, false);
  assert.equal(f.requests.length, 0);
});

test('main relay falls back to access when scoped exchange is unavailable, while regional callers get null', async () => {
  for (const network of [false, true]) {
    const f = setup();
    await f.login();
    f.respond = async () => {
      if (network) throw new Error('offline');
      return { status: 503, body: '{}' };
    };
    assert.equal(await f.session.mainRelayCredential('', true), 'access-one');
    assert.equal(await f.session.relayToken(), null);
    assert.equal(f.session.hasRelayToken, false);
    assert.equal(f.session.state.status, 'signedIn');
  }
});

test('main relay fallback uses the rotated access credential after a refused scoped exchange', async () => {
  const f = setup();
  await f.login();
  f.requests.length = 0;
  f.respond = async (request) => {
    if (request.path === '/api/oauth/token') {
      return { status: 200, body: JSON.stringify({ ...tokenBody, access_token: 'access-two' }) };
    }
    if (request.headers.Authorization === 'Bearer access-one') {
      return { status: 401, body: '{"error":"invalid_token"}' };
    }
    throw new Error('offline');
  };
  assert.equal(await f.session.mainRelayCredential('', true), 'access-two');
  assert.deepEqual(f.requests.map((r) => r.path), ['/api/v1/relay/token', '/api/oauth/token', '/api/v1/relay/token']);
});

test('a rejected refresh or a second refused exchange never falls back after server sign-out', async () => {
  for (const refreshFailure of [false, true]) {
    const f = setup();
    await f.login();
    f.respond = async (request) => request.path === '/api/oauth/token'
      ? refreshFailure ? { status: 400, body: '{"error":"invalid_grant"}' }
        : { status: 200, body: JSON.stringify({ ...tokenBody, access_token: 'access-two' }) }
      : { status: 401, body: '{"error":"invalid_token"}' };
    assert.equal(await f.session.mainRelayCredential('', true), null);
    assert.equal(f.session.state.status, 'signedOut');
    assert.equal(f.session.hasRelayToken, false);
  }
});

for (const scoped of [false, true]) {
  test(`main relay ${scoped ? 'exchange' : 'access refresh'} cannot return a credential after a same-account re-login`, async () => {
    const f = setup();
    await f.login();
    if (!scoped) f.now += 3600000;
    const generation = f.session.sessionGeneration;
    const hold = gate();
    f.respond = async () => hold.promise;
    const pending = f.session.mainRelayCredential('', scoped);
    await tick();
    f.respond = null;
    await f.session.signOut();
    await f.login();
    await f.session.relayToken();
    assert.ok(f.session.sessionGeneration > generation);
    hold.resolve(scoped
      ? { status: 503, body: '{}' }
      : { status: 200, body: JSON.stringify({ ...tokenBody, refresh_token: 'late-refresh' }) });
    assert.equal(await pending, null);
    assert.equal(f.session.state.status, 'signedIn');
    assert.equal(f.session.state.error, '');
    assert.equal(f.session.hasRelayToken, true);
    assert.equal((await f.session.relayToken()).token, 'relay-only');
  });
}

test('rotation is persisted before profile fetch, and failed persistence never reuses old refresh', async () => {
  const f = setup();
  await f.login();
  f.session = f.newSession();
  f.requests.length = 0;
  f.respond = async (request) => {
    if (request.path === '/api/oauth/token') {
      f.vault.fail = true;
      return { status: 200, body: JSON.stringify({ ...tokenBody, refresh_token: 'rotated-refresh' }) };
    }
    return { status: 200, body: JSON.stringify(reading) };
  };
  await f.session.check();
  assert.equal(f.session.state.error, 'storage');
  assert.equal(f.requests.length, 1);
  f.vault.fail = false;
  await f.session.check();
  assert.equal(JSON.parse(f.vault.value).refreshToken, 'rotated-refresh');
  assert.equal(f.requests.filter((r) => r.path === '/api/oauth/token').length, 1);
  assert.equal(f.session.state.error, '');
});

test('sign-out during refresh discards and revokes the new refresh token', async () => {
  const f = setup();
  await f.login();
  f.session = f.newSession();
  const hold = gate();
  f.respond = async (request) => {
    if (request.path === '/api/oauth/token') await hold.promise;
    return { status: 200, body: JSON.stringify({ ...tokenBody, refresh_token: 'late-refresh' }) };
  };
  const checking = f.session.check();
  await tick();
  await f.session.signOut();
  hold.resolve();
  await checking;
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(f.requests.at(-1).fields.token, 'late-refresh');
  assert.equal(JSON.parse(f.vault.value).refreshToken, '');
});

test('a new sign-in starts its own refresh and old completion cannot clear its in-flight check', async () => {
  const f = setup();
  await f.login();
  f.now += 3600000;
  const oldRefresh = gate();
  const newRefresh = gate();
  f.respond = async (request) => {
    if (request.fields.grant_type === 'refresh_token') {
      return request.fields.refresh_token === 'refresh-one' ? oldRefresh.promise : newRefresh.promise;
    }
    return { status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading :
      { ...tokenBody, access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 0 }) };
  };
  const oldCheck = f.session.check();
  await tick();
  await f.session.signOut();
  await f.login();
  const currentCheck = f.session.check();
  await tick();
  const startedNewRefresh = f.requests.filter((r) => r.fields.refresh_token === 'new-refresh').length;
  oldRefresh.resolve({ status: 400, body: '{"error":"invalid_grant"}' });
  await oldCheck;
  const sharedCheck = f.session.check();
  await tick();
  newRefresh.resolve({ status: 200, body: JSON.stringify({ ...tokenBody, refresh_token: 'new-rotated' }) });
  await Promise.all([currentCheck, sharedCheck]);
  assert.equal(startedNewRefresh, 1);
  assert.equal(f.requests.filter((r) => r.fields.refresh_token === 'new-refresh').length, 1);
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(f.session.state.error, '');
  assert.equal(JSON.parse(f.vault.value).refreshToken, 'new-rotated');
});

test('relay exchanges belong to one sign-in, including their in-flight cleanup', async () => {
  const f = setup();
  await f.login();
  const oldRelay = gate();
  const newRelay = gate();
  f.respond = async (request) => {
    if (request.path === '/api/v1/relay/token') {
      return request.headers.Authorization === 'Bearer access-one' ? oldRelay.promise : newRelay.promise;
    }
    return { status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading :
      { ...tokenBody, access_token: 'new-access', refresh_token: 'new-refresh' }) };
  };
  const first = f.session.relayToken();
  await tick();
  await f.session.signOut();
  await f.login();
  const second = f.session.relayToken();
  await tick();
  const started = f.requests.filter((r) => r.path === '/api/v1/relay/token').length;
  oldRelay.resolve({ status: 200, body: JSON.stringify({ token: 'old-relay', expiresAt: f.now + 3600000 }) });
  assert.equal(await first, null);
  const third = f.session.relayToken();
  await tick();
  newRelay.resolve({ status: 200, body: JSON.stringify({ token: 'new-relay', expiresAt: f.now + 3600000 }) });
  const results = await Promise.all([second, third]);
  assert.equal(started, 2);
  assert.deepEqual(results.map((r) => r?.token), ['new-relay', 'new-relay']);
  assert.equal(f.requests.filter((r) => r.path === '/api/v1/relay/token').length, 2);
  assert.equal((await f.session.relayToken()).token, 'new-relay');
});

for (const operation of ['check', 'relayToken', 'clients', 'signOutClient']) {
  test(`late refusal of ${operation} never retries with the next account`, async () => {
    const f = setup();
    await f.login();
    const hold = gate();
    f.respond = async (request) => {
      if (request.headers.Authorization === 'Bearer access-one') return hold.promise;
      return { status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading :
        { ...tokenBody, access_token: 'new-access', refresh_token: 'new-refresh' }) };
    };
    const pending = f.session[operation]('client-id');
    await tick();
    await f.session.signOut();
    await f.login();
    const sent = f.requests.length;
    hold.resolve({ status: 401, body: '{"error":"invalid_token"}' });
    await pending;
    assert.equal(f.requests.length, sent);
    assert.equal(f.session.state.status, 'signedIn');
    assert.equal(f.session.state.error, '');
  });
}

test('sign-out between access acquisition and dispatch prevents an authorized mutation', async () => {
  const f = setup();
  await f.login();
  const removal = f.session.signOutClient('client-id');
  await f.session.signOut();
  assert.equal(await removal, false);
  assert.equal(f.requests.some((r) => r.method === 'DELETE'), false);
});

test('server-ended sign-in stays signed out even when clearing persistence fails', async () => {
  const f = setup();
  await f.login();
  f.now += 3600000;
  f.vault.fail = true;
  f.respond = async () => ({ status: 400, body: '{"error":"invalid_grant","reason":"signed_out_by_admin"}' });
  await f.session.check();
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(f.session.state.reading, null);
  assert.equal(f.session.state.error, 'storage');
  const sent = f.requests.length;
  await f.session.check();
  assert.equal(await f.session.relayToken(), null);
  assert.equal(await f.session.clients(), null);
  assert.equal(f.requests.length, sent);
  f.vault.fail = false;
  f.respond = null;
  await f.login();
  assert.equal(f.session.state.status, 'signedIn');
});

test('a restored sign-in is revoked even when sign-out is the first action', async () => {
  const f = setup();
  await f.login();
  f.session = f.newSession();
  await f.session.signOut();
  assert.equal(f.requests.at(-1).path, '/api/oauth/revoke');
  assert.equal(f.requests.at(-1).fields.token, 'refresh-one');
  assert.equal(f.session.state.status, 'signedOut');
});

test('an accepted callback owns completion before a late browser failure', async () => {
  const f = setup();
  const browser = gate();
  const exchange = gate();
  const signing = f.session.signIn(client, async () => {
    await browser.promise;
    throw new Error('browser failure');
  });
  await tick();
  const pending = JSON.parse(f.vault.value).pending;
  f.respond = async (request) => {
    if (request.path === '/api/oauth/token') await exchange.promise;
    return { status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading : tokenBody) };
  };
  const completing = f.session.completeSignIn(f.callback(pending.state));
  browser.resolve();
  await signing;
  const stateWhileExchanging = f.session.state;
  exchange.resolve();
  await completing;
  assert.equal(stateWhileExchanging.status, 'signingIn');
  assert.equal(stateWhileExchanging.busy, true);
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(f.session.state.error, '');
});

test('callback consumption failure remains a storage error and can be retried', async () => {
  const f = setup();
  const pending = await f.begin();
  const write = f.vault.write;
  f.vault.write = () => { throw new Error('native storage error'); };
  await f.session.completeSignIn(f.callback(pending.state));
  assert.equal(f.session.state.status, 'signingIn');
  assert.equal(f.session.state.error, 'storage');
  assert.equal(f.requests.length, 0);
  f.vault.write = write;
  await f.session.completeSignIn(f.callback(pending.state));
  assert.equal(f.session.state.status, 'signedIn');
});

test('a synchronous busy observer shares the in-flight account check', async () => {
  const f = setup();
  await f.login();
  let reentered = false;
  let nested;
  f.session = new AccountSession(f.service, f.vault, crypto, (state) => {
    if (state.busy && !reentered) {
      reentered = true;
      nested = f.session.check();
    }
  }, () => f.now);
  f.requests.length = 0;
  await f.session.check();
  await nested;
  assert.equal(reentered, true);
  assert.equal(f.requests.filter((r) => r.path === '/api/v1/me').length, 1);
  assert.equal(f.session.state.busy, false);
});

test('failed sign-out during code exchange preserves cancellation and busy state', async () => {
  const f = setup();
  const pending = await f.begin();
  const hold = gate();
  f.respond = async (request) => {
    if (request.path === '/api/oauth/token') await hold.promise;
    return { status: 200, body: JSON.stringify(tokenBody) };
  };
  const completing = f.session.completeSignIn(f.callback(pending.state));
  f.vault.fail = true;
  assert.equal(await f.session.signOut(), false);
  assert.equal(f.session.state.status, 'signingIn');
  assert.equal(f.session.state.busy, true);
  assert.equal(f.session.state.error, 'storage');
  f.vault.fail = false;
  assert.equal(await f.session.signOut(), true);
  hold.resolve();
  await completing;
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(f.requests.some((r) => r.path === '/api/v1/me'), false);
});

test('sign-out confirmation survives a refresh and cannot end a replacement sign-in', async () => {
  const f = setup();
  await f.login();
  assert.equal(await f.session.confirmSignOut(async () => false), false);
  const hold = gate();
  const first = f.session.confirmSignOut(() => hold.promise);
  await f.session.check();
  hold.resolve(true);
  assert.equal(await first, true);
  await f.login();
  const stale = gate();
  const second = f.session.confirmSignOut(() => stale.promise);
  await f.session.signOut();
  await f.login();
  stale.resolve(true);
  assert.equal(await second, false);
  assert.equal(f.session.state.status, 'signedIn');
});

test('platform login uses bundle metadata, restores the app language and destroys HTTP handles', async () => {
  const f = platformSetup();
  f.platform.initializeAccount('/unused');
  await f.platform.signInAccount({ openLink: async (url) => { f.url = url; } }, 'zh-CN', 'My phone');
  const info = JSON.parse(new URL(f.url).searchParams.get('client_info'));
  assert.equal(info.version, '9.8.7');
  assert.equal(info.name, 'My phone');
  const pending = JSON.parse(f.vault.value).pending;
  await f.session.completeSignIn(f.callback(pending.state));
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(f.requests.at(-1).headers['Accept-Language'], 'zh-CN');
  f.preference = 'en';
  await f.platform.refreshAccount();
  assert.equal(f.requests.at(-1).headers['Accept-Language'], 'en');
  f.preference = 'system';
  f.systemLanguage = 'zh-TW';
  await f.platform.refreshAccount();
  assert.equal(f.requests.at(-1).headers['Accept-Language'], 'zh-CN');
  f.respond = async () => { throw new Error('transport failure'); };
  await f.platform.refreshAccount();
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(f.destroyed, f.requests.length);
  for (const request of f.requests) {
    assert.equal(request.options.maxRedirects, 0);
    assert.equal(request.options.usingCache, false);
    assert.equal(request.options.readTimeout, 15000);
  }
});

test('platform cold callback and cached-account recovery use the saved app language', async () => {
  const original = platformSetup();
  const pending = await original.begin();
  const f = platformSetup();
  f.vault.value = original.vault.value;
  f.platform.initializeAccount('/unused');
  await f.session.completeSignIn(f.callback(pending.state));
  assert.equal(f.requests.at(-1).headers['Accept-Language'], 'zh-CN');
  const restored = platformSetup();
  restored.vault.value = f.vault.value;
  restored.platform.initializeAccount('/unused');
  assert.equal(restored.session.state.status, 'signedIn');
  assert.equal(restored.requests.length, 0);
  await restored.platform.refreshAccount();
  assert.equal(restored.requests[0].fields.grant_type, 'refresh_token');
  assert.equal(restored.requests.at(-1).headers['Accept-Language'], 'zh-CN');
});

test('platform sign-out asks once, uses valid button colors, honors cancellation and opens the localized recovery page', async () => {
  const f = platformSetup();
  await f.login();
  let index = 0;
  const seenDialogs = [];
  const context = {
    getPromptAction: () => ({
      showDialog: async (options) => {
        seenDialogs.push(options);
        assert.equal(options.buttons.length, 2);
        assert.ok(options.message.includes('中继'));
        for (const button of options.buttons) {
          assert.equal(typeof button.color, 'string');
          assert.match(button.color, /^#[0-9A-Fa-f]{6,8}$/);
        }
        return { index };
      },
    }),
  };
  assert.equal(await f.platform.confirmAccountSignOut(context, true), false);
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(await f.platform.confirmAccountSignOut(context, true, '  ', ''), false);
  assert.equal(seenDialogs.at(-1).buttons[0].color, f.platform.SIGN_OUT_CANCEL_COLOR);
  assert.equal(seenDialogs.at(-1).buttons[1].color, f.platform.SIGN_OUT_CONFIRM_COLOR);
  index = 1;
  assert.equal(await f.platform.confirmAccountSignOut(context, true), true);
  assert.equal(f.session.state.status, 'signedOut');
  const opened = [];
  const browser = { openLink: async (url) => opened.push(url) };
  await f.platform.openAccountDevices(browser, true);
  await f.platform.openAccountDevices(browser, false);
  await f.platform.openAccountTeams(browser, true);
  await f.platform.openAccountTeams(browser, false);
  await f.platform.openAccountManage(browser, true);
  await f.platform.openAccountManage(browser, false);
  assert.deepEqual(opened, [
    ACCOUNT_ORIGIN + '/account/devices/',
    ACCOUNT_ORIGIN + '/en/account/devices/',
    ACCOUNT_ORIGIN + '/account/teams/',
    ACCOUNT_ORIGIN + '/en/account/teams/',
    ACCOUNT_ORIGIN + '/account/',
    ACCOUNT_ORIGIN + '/en/account/',
  ]);
  await assert.rejects(f.platform.openAccountDevices(undefined, true), (error) => error.code === 'browser');
  await assert.rejects(f.platform.openAccountManage(undefined, true), (error) => error.code === 'browser');
});

for (const dialog of ['prompt', 'alert']) {
  test(`platform sign-out ignores the old ${dialog} after locking and unlocking`, async () => {
    const f = platformSetup();
    await f.login();
    f.requests.length = 0;
    const saved = f.vault.value;
    const context = {
      getPromptAction: () => ({
        showDialog: async () => {
          if (dialog === 'alert') throw new Error('Dialog unavailable');
          f.relock();
          return { index: 1 };
        },
      }),
      showAlertDialog: (options) => {
        f.relock();
        options.secondaryButton.action();
      },
    };
    assert.equal(await f.platform.confirmAccountSignOut(context, true), false);
    assert.equal(f.lockCount, 1);
    assert.equal(f.session.state.status, 'signedIn');
    assert.equal(f.vault.value, saved);
    assert.equal(f.requests.length, 0);

    const fresh = { getPromptAction: () => ({ showDialog: async () => ({ index: 1 }) }) };
    assert.equal(await f.platform.confirmAccountSignOut(fresh, true), true);
    assert.deepEqual(f.requests.map((request) => request.path), ['/api/oauth/revoke']);
  });
}

test('platform sign-out rechecks the lock after the dialog returns its answer', async () => {
  const f = platformSetup();
  await f.login();
  const answer = gate();
  const pending = f.platform.confirmAccountSignOut({
    getPromptAction: () => ({ showDialog: () => answer.promise }),
  }, true);
  answer.resolve({ index: 1 });
  // The dialog handles its result before the account session resumes.
  queueMicrotask(f.relock);
  assert.equal(await pending, false);
  assert.equal(f.session.state.status, 'signedIn');
});

test('platform sign-out never opens a fallback for a stale prompt', async () => {
  for (const change of ['relock', 'replace sign-in']) {
    const f = platformSetup();
    await f.login();
    let alerts = 0;
    const failed = gate();
    const pending = f.platform.confirmAccountSignOut({
      getPromptAction: () => ({
        showDialog: async () => { await failed.promise; throw new Error('Dialog unavailable'); },
      }),
      showAlertDialog: (options) => { alerts++; options.cancel(); },
    }, true);
    if (change === 'relock') f.relock();
    else {
      await f.session.signOut();
      await f.login();
    }
    failed.resolve();
    assert.equal(await pending, false);
    assert.equal(alerts, 0, change);
    assert.equal(f.session.state.status, 'signedIn');
  }
});

test('platform sign-out discards an older confirmation even if the newer one was cancelled', async () => {
  const f = platformSetup();
  await f.login();
  const first = gate();
  const pending = f.platform.confirmAccountSignOut({
    getPromptAction: () => ({ showDialog: () => first.promise }),
  }, true);
  const newer = { getPromptAction: () => ({ showDialog: async () => ({ index: 0 }) }) };
  assert.equal(await f.platform.confirmAccountSignOut(newer, true), false);
  first.resolve({ index: 1 });
  assert.equal(await pending, false);
  assert.equal(f.session.state.status, 'signedIn');
});

test('platform sign-out treats showDialog cancel dismissal as cancel, and falls back to showAlertDialog on API errors', async () => {
  const f = platformSetup();
  await f.login();
  let alertCalls = 0;
  const cancelContext = {
    getPromptAction: () => ({
      showDialog: async () => { throw new Error('cancel'); },
    }),
    showAlertDialog: () => { alertCalls++; },
  };
  assert.equal(await f.platform.confirmAccountSignOut(cancelContext, true), false);
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(alertCalls, 0);
  assert.equal(f.logErrors.length, 0);

  let mode = 'primary';
  const alertOptionsList = [];
  const fallbackContext = {
    getPromptAction: () => ({
      showDialog: async () => { throw Object.assign(new Error('Parameter error.'), { code: 401 }); },
    }),
    showAlertDialog: (options) => {
      alertOptionsList.push(options);
      assert.equal(options.autoCancel, true);
      assert.match(options.primaryButton.fontColor, /^#[0-9A-Fa-f]{6,8}$/);
      assert.match(options.secondaryButton.fontColor, /^#[0-9A-Fa-f]{6,8}$/);
      if (mode === 'primary') options.primaryButton.action();
      else if (mode === 'cancel') options.cancel();
      else if (mode === 'secondary') options.secondaryButton.action();
    },
  };
  assert.equal(await f.platform.confirmAccountSignOut(fallbackContext, false), false);
  assert.equal(f.session.state.status, 'signedIn');
  mode = 'cancel';
  assert.equal(await f.platform.confirmAccountSignOut(fallbackContext, false), false);
  assert.equal(f.session.state.status, 'signedIn');
  mode = 'secondary';
  assert.equal(await f.platform.confirmAccountSignOut(fallbackContext, false), true);
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(alertOptionsList.length, 3);
  assert.equal(f.logErrors.length, 3);

  await f.login();
  const brokenContext = {
    getPromptAction: () => ({
      showDialog: async () => { throw Object.assign(new Error('Parameter error.'), { code: 401 }); },
    }),
    showAlertDialog: () => { throw Object.assign(new Error('UI context missing'), { code: 100001 }); },
  };
  await assert.rejects(
    f.platform.confirmAccountSignOut(brokenContext, true),
    (error) => error.code === 100001,
  );
  assert.equal(f.session.state.status, 'signedIn');
});

test('AppVersion aligns fallback with AppScope/app.json5, handles bundle failures and eliminates hardcoded 0.1.1', () => {
  const appConfig = JSON.parse(readFileSync(new URL('../../../AppScope/app.json5', import.meta.url), 'utf8'));
  const f = platformSetup({ bundleInfo: { versionName: '2.3.4', versionCode: 77 } });
  assert.equal(f.version.FALLBACK_APP_VERSION, appConfig.app.versionName);
  assert.equal(f.version.FALLBACK_APP_VERSION_CODE, appConfig.app.versionCode);
  assert.equal(f.version.getAppVersionName(), '2.3.4');
  assert.equal(f.version.getAppVersionCode(), 77);
  assert.equal(f.bundleCalls, 1);
  assert.equal(f.version.getAppVersionName(), '2.3.4');
  assert.equal(f.bundleCalls, 1);

  const failing = platformSetup({ bundleError: new Error('bundle service unavailable') });
  assert.equal(failing.version.getAppVersionName(), appConfig.app.versionName);
  assert.equal(failing.version.getAppVersionCode(), appConfig.app.versionCode);
  failing.bundleError = null;
  failing.bundleInfo = { versionName: '0.1.9', versionCode: 11 };
  assert.equal(failing.version.getAppVersionName(), '0.1.9');
  assert.equal(failing.version.getAppVersionCode(), 11);

  const empty = platformSetup({ bundleInfo: { versionName: '', versionCode: 0 } });
  assert.equal(empty.version.getAppVersionName(), appConfig.app.versionName);
  assert.equal(empty.version.getAppVersionCode(), appConfig.app.versionCode);

  const source = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
  for (const rel of ['pages/SettingsPage.ets', 'state/AccountState.ets', 'state/AppStore.ets']) {
    const text = source(rel);
    assert.match(text, /from ['"][.\/]+state\/AppVersion['"]|from ['"]\.\/AppVersion['"]/);
    assert.doesNotMatch(text, /'0\.1\.1'|"0\.1\.1"/);
    assert.doesNotMatch(text, /getBundleInfoForSelfSync/);
  }
  for (const page of ['pages/SettingsPage.ets', 'pages/WelcomeView.ets']) {
    const text = source(page);
    assert.doesNotMatch(text, /confirmAccountSignOut\([^)]*\)\.catch\(\(\)\s*=>\s*\{\s*\}\)/);
  }
});

test('the user hears when another server answered a sign-in, and the log only that one did', async () => {
  const f = platformSetup();
  const pending = await f.begin();
  await f.session.completeSignIn(f.callback(pending.state, `code=authorization-code${from(companyOrigin)}`));
  assert.equal(f.platform.accountMessage(f.session.state, true), '没登录成功，再试一次。');
  assert.equal(f.platform.accountMessage(f.session.state, false), 'Couldn’t sign in. Try again.');
  assert.deepEqual(f.logged, ['A sign-in came back from another server']);
});

test('server sign-out reasons reach localized UI with unknown details hidden', async () => {
  for (const [reason, code, text] of [
    ['signed_out_from_account_page', 'invalid_grant', 'Yuyu Code website'],
    ['signed_out_by_admin', 'invalid_grant', 'support team'],
    ['account_disabled', 'account_disabled', 'disabled'],
    ['refresh_token_reused', 'invalid_grant', 'sign-in has ended'],
    ['expired', 'invalid_grant', 'sign-in has ended'],
    ['untrusted-service-detail', 'invalid_grant', 'sign-in has ended'],
  ]) {
    const f = platformSetup();
    await f.login();
    f.respond = async () => ({ status: 400, body: JSON.stringify({ error: 'invalid_grant', reason }) });
    await f.platform.refreshAccount();
    assert.equal(f.session.state.status, 'signedOut');
    assert.equal(f.session.state.error, code);
    assert.ok(f.platform.accountMessage(f.session.state, false).includes(text));
    assert.ok(f.platform.accountMessage(f.session.state, true).length > 0);
    assert.equal(JSON.stringify(f.states).includes('untrusted-service-detail'), false);
  }
});

test('invalid access token gets one refresh and retry, while revoked refresh ends the session', async () => {
  const f = setup();
  await f.login();
  f.requests.length = 0;
  f.respond = async (request) => {
    if (request.path === '/api/v1/me' && request.headers.Authorization === 'Bearer access-one') {
      return { status: 401, body: '{"error":"invalid_token"}' };
    }
    return { status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading :
      { ...tokenBody, access_token: 'access-two' }) };
  };
  await f.session.check();
  assert.deepEqual(f.requests.map((r) => r.path), ['/api/v1/me', '/api/oauth/token', '/api/v1/me']);
  assert.equal(f.session.state.status, 'signedIn');
  f.now += 3600000;
  f.respond = async () => ({ status: 400, body: '{"error":"invalid_grant","reason":"refresh_token_reused"}' });
  await f.session.check();
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(f.session.state.error, 'invalid_grant');
  assert.equal(JSON.parse(f.vault.value).refreshToken, '');
});

test('network failure keeps the restored profile, sign-out persistence failure remains visible', async () => {
  const f = setup();
  await f.login();
  f.session = f.newSession();
  f.respond = async () => { throw new Error('network body containing secret'); };
  await f.session.check();
  // A network failure of a background check keeps the cached reading without an error banner,
  // as Kettu for iOS does; the next foreground check retries.
  assert.equal(f.session.state.status, 'signedIn');
  assert.equal(f.session.state.error, '');
  f.vault.fail = true;
  assert.equal(await f.session.signOut(), false);
  assert.equal(f.session.state.status, 'signedIn');
  f.vault.fail = false;
  assert.equal(await f.session.signOut(), true);
  assert.equal(f.session.state.status, 'signedOut');
  assert.equal(f.session.state.error, '');
  f.later.shift().run();
  await tick();
  assert.equal(f.session.state.error, 'revocation');
});

/** Signs out while the service gives `answers` in turn: a status, or 0 for none at all. */
async function signOutAgainst(answers) {
  const f = setup();
  await f.login();
  f.requests.length = 0;
  f.logged.length = 0;
  f.respond = async ({ path }) => {
    if (path !== '/api/oauth/revoke') {
      return { status: 200, body: JSON.stringify(path === '/api/v1/me' ? reading :
        { ...tokenBody, access_token: 'access-two', refresh_token: 'refresh-two' }) };
    }
    const status = answers.shift();
    if (status === 0) throw new Error('refresh-one did not get through');
    return { status, body: status === 200 ? '' : '{"error":"refresh-one"}' };
  };
  assert.equal(await f.session.signOut(), true);
  f.revoked = () => f.requests.filter(({ path }) => path === '/api/oauth/revoke').map(({ fields }) => fields.token);
  return f;
}

for (const first of [503, 0]) {
  test(`a sign-out that ${first === 0 ? 'got no answer' : 'the service failed at'} is sent once more`, async () => {
    const f = await signOutAgainst([first, 200]);
    assert.deepEqual([f.session.state.status, f.session.state.error], ['signedOut', '']);
    assert.equal(JSON.parse(f.vault.value).refreshToken, '');
    assert.deepEqual(f.revoked(), ['refresh-one']);
    assert.deepEqual(f.later.map(({ delayMs }) => delayMs), [1500]);
    f.later.shift().run();
    await tick();
    assert.deepEqual(f.revoked(), ['refresh-one', 'refresh-one']);
    assert.deepEqual([f.later, f.logged, f.session.state.error], [[], [], '']);
  });
}

test('a sign-out the service refuses is sent once', async () => {
  for (const status of [400, 408, 429]) {
    const f = await signOutAgainst([status]);
    assert.deepEqual([f.revoked(), f.later, f.session.state.error], [['refresh-one'], [], 'revocation']);
  }
});

test('a sign-out that fails twice is given up, and logged without the token', async () => {
  const f = await signOutAgainst([0, 500]);
  f.later.shift().run();
  await tick();
  assert.deepEqual(f.revoked(), ['refresh-one', 'refresh-one']);
  assert.deepEqual([f.later, f.session.state.error], [[], 'revocation']);
  assert.deepEqual(f.logged, ['Signed out here, but not at the account service: 500 service']);
});

test('the second try of a sign-out leaves a new sign-in alone, also at another server', async () => {
  for (const moves of [false, true]) {
    const f = await signOutAgainst([503, 503]);
    const elsewhere = setup({ ...defaultAccountInstanceConfig(), instanceId: companyId, origin: companyOrigin });
    if (moves) {
      f.session.reconfigure(elsewhere.service, elsewhere.vault);
    } else {
      await f.login();
      assert.equal(f.session.state.status, 'signedIn');
    }
    f.later.shift().run();
    await tick();
    assert.deepEqual(f.revoked(), ['refresh-one', 'refresh-one']);
    assert.deepEqual(elsewhere.requests, []);
    assert.equal(f.session.state.error, '');
    assert.equal(JSON.parse(f.vault.value).refreshToken, moves ? '' : 'refresh-two');
  }
});

test('corrupt persistence is recoverable through explicit local sign-out', async () => {
  const f = setup();
  f.vault.value = '{broken';
  assert.equal(f.session.initialize(), false);
  assert.equal(f.session.state.error, 'storage');
  await f.session.signOut();
  assert.equal(f.session.initialize(), true);
  await f.login();
  assert.equal(f.session.state.status, 'signedIn');
});

test('malformed service responses cannot produce a signed-in account', async () => {
  for (const bad of [null, [], {}, { ...tokenBody, expires_in: '3600' }, { ...tokenBody, access_token: '' }]) {
    const f = setup();
    const pending = await f.begin();
    f.respond = async () => ({ status: 200, body: JSON.stringify(bad) });
    await f.session.completeSignIn(f.callback(pending.state));
    assert.equal(f.session.state.status, 'signedOut');
    assert.equal(f.session.state.error, 'service');
  }
  const f = setup();
  const pending = await f.begin();
  f.respond = async (request) => ({ status: 200, body: JSON.stringify(request.path === '/api/v1/me'
    ? { ...reading, account: { id: 23, email: null } } : tokenBody) });
  await f.session.completeSignIn(f.callback(pending.state));
  assert.equal(f.session.state.error, 'service');
  assert.equal(f.requests.at(-1).path, '/api/oauth/revoke');
});

test('optional malformed plan and usage readings do not block sign-in or contaminate persistence', async () => {
  for (const optional of [undefined, null, false, 0, [], {}, { devices: -1, storageBytes: 1 }]) {
    const f = setup();
    f.respond = async (request) => ({ status: 200, body: JSON.stringify(request.path === '/api/v1/me'
      ? { ...reading, plan: optional, usage: optional } : tokenBody) });
    await f.login();
    assert.equal(f.session.state.status, 'signedIn');
    assert.equal(f.session.state.reading.plan, null);
    assert.equal(f.session.state.reading.usage, null);
    const restored = f.newSession();
    assert.equal(restored.initialize(), true);
    assert.equal(restored.state.status, 'signedIn');
    assert.equal(restored.state.reading.plan, null);
  }
});

test('ability callback, both UI entry points and manifest use the shared account owner', () => {
  const source = (path) => readFileSync(new URL(`../main/${path}`, import.meta.url), 'utf8');
  const manifest = JSON.parse(source('module.json5'));
  const schemes = manifest.module.abilities[0].skills.flatMap((skill) => skill.uris ?? []).map((uri) => uri.scheme);
  assert.ok(schemes.includes(ACCOUNT_REDIRECT_URI.split(':')[0]));
  const ability = source('ets/entryability/EntryAbility.ets');
  assert.equal((ability.match(/completeSignInFrom\(want\)/g) ?? []).length, 2);
  assert.equal((ability.match(/completeSignIn\(uri\)/g) ?? []).length, 1);
  assert.match(ability, /void refreshAccount\(\)/);
  assert.ok(ability.indexOf('initializeAppearancePrefs(this.context)') < ability.indexOf('initializeAccount(this.context.filesDir)'));
  assert.doesNotMatch(ability, /uri\.split|uri\.length|hilog[^\n]*uri=/);
  for (const page of ['WelcomeView', 'SettingsPage']) {
    const text = source(`ets/pages/${page}.ets`);
    assert.match(text, /@StorageLink\(ACCOUNT_STATE_KEY\)/);
    assert.match(text, /signInAccount\(this.getUIContext/);
    assert.match(text, /confirmAccountSignOut\(this.getUIContext/);
    assert.match(text, /openAccountDevices\(this.getUIContext/);
    assert.doesNotMatch(text, /onbSignInUnavailable/);
  }
});

test('secure vault encrypts large records, rejects tampering and preserves records on write failure', (t) => {
  const directory = fs.mkdtempSync(join(tmpdir(), 'account-vault-test-'));
  t.after(() => {
    assert.equal(dirname(directory), tmpdir());
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const tags = { ALIAS: 1, SECRET: 2, RETURN_TYPE: 3, ACCESSIBILITY: 4, SYNC_TYPE: 5, WRAP_TYPE: 6 };
  let storedKey = null;
  let relayKey = null;
  const relayAlias = attrs => Buffer.from(attrs.get(tags.ALIAS)).toString() === 'yuyu-relay-key-v1';
  const asset = {
    Tag: tags, ReturnType: { ALL: 0 }, Accessibility: { DEVICE_FIRST_UNLOCKED: 1 },
    SyncType: { NEVER: 0 }, WrapType: { NEVER: 0 }, ErrorCode: { NOT_FOUND: 24000002 },
    querySync(attributes) {
      const key = relayAlias(attributes) ? relayKey : storedKey;
      if (key === null) throw Object.assign(new Error(), { code: 24000002 });
      return [new Map([[tags.SECRET, key]])];
    },
    removeSync(attributes) {
      assert.ok(relayAlias(attributes));
      relayKey = null;
    },
    addSync(attributes) {
      const key = attributes.get(tags.SECRET);
      if (relayAlias(attributes)) relayKey = key;
      else storedKey = key;
      assert.equal(key.length, 32);
      assert.equal(attributes.get(tags.SYNC_TYPE), 0);
      assert.equal(attributes.get(tags.WRAP_TYPE), 0);
    },
  };
  const cryptoFramework = {
    CryptoMode: { ENCRYPT_MODE: 1, DECRYPT_MODE: 2 },
    createRandom: () => ({ generateRandomSync: (length) => ({ data: randomBytes(length) }) }),
    createSymKeyGenerator: () => ({ convertKeySync: ({ data }) => data }),
    createCipher() {
      let cipher;
      let encrypt;
      return {
        initSync(mode, key, parameters) {
          encrypt = mode === 1;
          cipher = encrypt ? createCipheriv('aes-256-gcm', key, parameters.iv.data)
            : createDecipheriv('aes-256-gcm', key, parameters.iv.data);
          cipher.setAAD(parameters.aad.data);
          if (!encrypt) cipher.setAuthTag(parameters.authTag.data);
        },
        doFinalSync({ data }) {
          const result = Buffer.concat([cipher.update(data), cipher.final()]);
          return { data: encrypt ? Buffer.concat([result, cipher.getAuthTag()]) : result };
        },
      };
    },
  };
  let failRename = false;
  let shortWrite = false;
  let failSync = false;
  const fileIo = {
    OpenMode: { CREATE: 1, TRUNC: 2, READ_WRITE: 4 },
    accessSync: fs.existsSync,
    statSync: fs.statSync,
    readTextSync: (path) => fs.readFileSync(path, 'utf8'),
    openSync: (path) => ({ fd: fs.openSync(path, 'w') }),
    writeSync: (fd, text) => fs.writeSync(fd, shortWrite ? text.slice(0, 5) : text),
    fsyncSync: (fd) => {
      if (failSync) throw new Error('sync failure');
      fs.fsyncSync(fd);
    },
    closeSync: (file) => fs.closeSync(file.fd),
    renameSync: (from, to) => {
      if (failRename) throw new Error('disk unavailable');
      fs.renameSync(from, to);
    },
  };
  const source = readFileSync(new URL('../main/ets/state/AccountVault.ets', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const Factory = new Function('asset', 'cryptoFramework', 'fileIo', 'AccountError',
    'utf8Encode', 'utf8Decode', 'encodeBase64Url', 'decodeBase64Url',
    stripTypeScriptTypes(source) + '\nreturn SecureAccountVault;');
  const Vault = Factory(asset, cryptoFramework, fileIo, AccountError,
    (text) => Buffer.from(text), (bytes) => Buffer.from(bytes).toString('utf8'),
    (bytes) => Buffer.from(bytes).toString('base64url'), (text) => Buffer.from(text, 'base64url'));
  const vault = new Vault();
  vault.initialize(directory);
  assert.equal(vault.read(), null);
  const record = JSON.stringify({ refreshToken: 'private-refresh', profile: '名字'.repeat(2048) });
  vault.write(record);
  const path = join(directory, 'account-v1.sealed');
  const encrypted = fs.readFileSync(path, 'utf8');
  assert.equal(encrypted.includes('private-refresh'), false);
  const restarted = new Vault();
  restarted.initialize(directory);
  assert.equal(restarted.read(), record);
  const tampered = Buffer.from(encrypted, 'base64url');
  tampered[tampered.length - 1] ^= 1;
  fs.writeFileSync(path, tampered.toString('base64url'));
  assert.throws(() => restarted.read(), (error) => error.code === 'storage');
  fs.writeFileSync(path, encrypted);
  failRename = true;
  assert.throws(() => vault.write('replacement'), (error) => error.code === 'storage');
  assert.equal(vault.read(), record);
  failRename = false;
  shortWrite = true;
  assert.throws(() => vault.write('replacement'), (error) => error.code === 'storage');
  assert.equal(vault.read(), record);
  shortWrite = false;
  failSync = true;
  assert.throws(() => vault.write('replacement'), (error) => error.code === 'storage');
  assert.equal(vault.read(), record);
  failSync = false;
  const originalKey = storedKey;
  storedKey = null;
  assert.throws(() => vault.read(), (error) => error.code === 'storage');
  assert.equal(storedKey, null);
  storedKey = new Uint8Array(31);
  assert.throws(() => vault.read(), (error) => error.code === 'storage');
  assert.throws(() => vault.write('replacement'), (error) => error.code === 'storage');
  storedKey = originalKey;
  assert.equal(vault.read(), record);
  vault.write('{}');
  assert.equal(vault.read(), '{}');

  const cache = join(directory, 'cache');
  fs.mkdirSync(cache);
  const relay = Vault.relayVault(cache);
  relay.write('login', 'private-relay');
  assert.ok(relayKey && relayKey !== storedKey, 'relay key not isolated');
  const sealed = join(cache, fs.readdirSync(cache)[0]);
  assert.ok(!fs.readFileSync(sealed, 'utf8').includes('private-relay'));
  assert.ok(Vault.relayVault(cache).read('login') === 'private-relay');
  assert.throws(() => relay.read('another login'), /Account request failed/);
  failRename = true;
  assert.throws(() => relay.write('login', 'replacement'));
  assert.equal(vault.read(), '{}');
  // Unlink unavailable: deleting only the relay key must still prevent reuse.
  relay.remove();
  assert.ok(relayKey === null && storedKey === originalKey);
  assert.throws(() => Vault.relayVault(cache).read('login'));
  assert.equal(vault.read(), '{}');
  fileIo.unlinkSync = fs.unlinkSync;
  relay.remove();
  assert.deepEqual(fs.readdirSync(cache), []);
});

test('HarmonyAccountTransport omits extraData on empty-body POST requests like relay token exchange', async () => {
  const f = platformSetup();
  const pending = await f.begin();
  const expiresAt = Date.now() + 60 * 60 * 1000;
  f.respond = async (request) => {
    if (request.path === '/api/v1/relay/token') {
      return { status: 200, body: JSON.stringify({ token: 'relay-scoped-1', expiresAt }) };
    }
    return { status: 200, body: JSON.stringify(request.path === '/api/v1/me' ? reading : tokenBody) };
  };
  assert.equal(await f.session.completeSignIn(f.callback(pending.state)), true);
  const relay = await f.session.relayToken();
  assert.deepEqual(relay, { token: 'relay-scoped-1', expiresAt });
  assert.equal(f.session.hasRelayToken, true);
  const tokenReq = f.requests.find((request) => request.path === '/api/v1/relay/token');
  assert.ok(tokenReq);
  assert.equal(tokenReq.method, 'POST');
  assert.equal('extraData' in tokenReq.options, false);
});

test('three dials use the held relay token while a single renewal is pending', async () => {
  const f = setup();
  await f.login();
  const first = await f.session.relayToken();
  f.now = first.expiresAt - 300000;
  const hold = gate();
  f.requests.length = 0;
  f.respond = () => hold.promise;
  const results = [];
  for (let i = 0; i < 3; i++) void f.session.mainRelayCredential('', true).then(value => results.push(value));
  await tick();
  assert.equal(results.length, 3, 'dials waited for renewal');
  assert.ok(results.every(value => value === first.token));
  assert.deepEqual(f.requests.map(r => r.path), ['/api/v1/relay/token']);
  hold.resolve({ status: 200, body: JSON.stringify({ token: 'next', expiresAt: f.now + 3600000 }) });
  await tick();
  assert.ok(await f.session.mainRelayCredential('', true) === 'next');
});

test('a usable relay token does not wait for expired access or a failed renewal', async () => {
  const f = setup();
  await f.login();
  f.now += 300000;
  const first = await f.session.relayToken();
  f.now = first.expiresAt - 300000;
  const hold = gate();
  f.respond = () => hold.promise;
  let ready = false;
  void f.session.mainRelayCredential('', true).then(value => { ready = value === first.token; });
  await tick();
  assert.ok(ready, 'access refresh blocked a usable token');
  hold.resolve({ status: 503, body: '{}' });
  await tick();
  assert.ok(await f.session.mainRelayCredential('', true) === first.token);
  f.now = first.expiresAt - 30000;
  assert.equal(await f.session.mainRelayCredential('', true), null);
});

test('a refused relay token cannot return through an exchange shared by another dial', async () => {
  const f = setup();
  await f.login();
  const first = await f.session.relayToken();
  const hold = gate();
  f.respond = () => hold.promise;
  const pending = f.session.mainRelayCredential(first.token, true);
  const concurrent = f.session.relayToken();
  hold.resolve({ status: 200, body: JSON.stringify(first) });
  assert.ok(await pending !== first.token, 'the refused token came back');
  assert.equal(await concurrent, null);
  assert.equal(f.session.hasRelayToken, false);
});

test('a renewal that outlives its sign-in cannot replace the next session token', async () => {
  const f = setup();
  await f.login();
  const first = await f.session.relayToken();
  f.now = first.expiresAt - 300000;
  const hold = gate();
  f.respond = () => hold.promise;
  let ready = false;
  void f.session.mainRelayCredential('', true).then(value => { ready = value === first.token; });
  await tick();
  assert.ok(ready, 'the first dial waited for a background renewal');
  f.respond = null;
  await f.session.signOut();
  await f.login();
  const current = await f.session.relayToken();
  hold.resolve({ status: 200, body: JSON.stringify({ token: 'stale', expiresAt: f.now + 3600000 }) });
  await tick();
  assert.ok(await f.session.relayToken() === current);
});

test('a repeated access credential cannot go back to a main relay that refused it', async () => {
  const f = setup();
  await f.login();
  const access = await f.session.mainRelayCredential();
  const again = await f.session.mainRelayCredential(access);
  const next = await f.session.mainRelayCredential();
  assert.ok(again === null && next === null, 'main received refused access again');
});

async function withRelay(extended = false) {
  const f = setup();
  await f.login();
  const saved = {
    value: null,
    marker: null,
    readInvalidation(binding) { return this.markedBinding === binding ? this.marker : null; },
    writeInvalidation(binding, marker) { this.markedBinding = binding; this.marker = marker; },
    read(binding) {
      if (binding !== this.binding) throw new AccountError('relay_binding');
      return this.value;
    },
    write(binding, value) { this.binding = binding; this.value = value; },
    remove() { this.value = null; },
  };
  f.session.relayVault = saved;
  f.reopen = (uptime = null) => {
    const session = f.newSession();
    if (uptime) session.renewal = { uptime };
    session.relayVault = saved;
    assert.ok(session.initialize() && session.state.status === 'signedIn', 'cache failure affected sign-in');
    return session;
  };
  const node = id => 'kr2.' + Buffer.from(JSON.stringify({ n: id })).toString('base64url') + '.sig';
  const expiresAt = f.now + 3600000;
  const response = {
    token: 'kr1.scoped', expiresAt, relayGroups: ['official', 'community'],
    nodeTokens: { east: { token: node('east'), expiresAt }, west: { token: node('west'), expiresAt } },
  };
  if (extended) {
    response.validUntil = f.now + 4 * 3600000;
    response.nodeTokens.east.validUntil = f.now + 12 * 3600000;
  }
  f.respond = () => ({ status: 200, body: JSON.stringify(response) });
  await f.session.relayToken();
  assert.ok(saved.value, 'no separate relay record');
  f.respond = null;
  return { f, saved, response };
}

test('a slow restore never blocks the first dial and cannot replace the new grant or a new login', async () => {
  for (const action of ['newer', 'reject', 'leave']) {
    const { f, saved, response } = await withRelay(true);
    const pending = gate();
    const before = saved.value;
    let reads = 0;
    saved.readAsync = () => { reads++; return pending.promise; };
    const session = f.reopen();
    assert.equal(session.hasRelayToken, false);
    assert.equal(reads, 1);
    if (action === 'newer') {
      f.respond = req => ({ status: 200, body: JSON.stringify(req.path === '/api/oauth/token' ?
        tokenBody : { ...response, token: 'kr1.new' }) });
      assert.equal(await session.mainRelayCredential('', true), 'kr1.new');
    } else if (action === 'reject') session.refuseRelayCredential(response.token);
    else await session.signOut();
    pending.resolve(before);
    await tick();
    assert.equal(session.usableRelayToken?.token, action === 'newer' ? 'kr1.new' : undefined);
  }
});

test('a failed refusal write is remembered across restart, scoped to the login and repaired on unlock', async () => {
  for (const what of ['main', 'east', 'disable']) {
    const { f, saved, response } = await withRelay(true);
    const before = saved.value;
    const { write, remove } = saved;
    saved.write = saved.remove = () => { throw new AccountError('storage'); };
    if (what === 'east') f.session.dropNodeToken('east', f.session.nodeCredential('east'));
    else if (what === 'main') f.session.refuseRelayCredential(response.token);
    else f.session.discardRelayToken();
    assert.equal(saved.value, before);
    assert.ok(saved.marker && !/kr[12]\.|refresh|access/.test(saved.marker));
    assert.equal(saved.readInvalidation('other login'), null);
    const locked = f.reopen();
    assert.equal(locked.usableRelayToken?.token, what === 'east' ? response.token : undefined);
    assert.equal(locked.nodeToken('east'), what === 'main' ? response.nodeTokens.east.token : null);
    saved.remove = remove;
    saved.write = write;
    const next = f.reopen();
    assert.equal(next.nodeToken('east'), what === 'main' ? response.nodeTokens.east.token : null);
    assert.equal(next.usableRelayToken?.token, what === 'east' ? response.token : undefined);
    assert.equal(saved.marker, null);
    assert.ok(!saved.value || !saved.value.includes(what === 'main' ? response.token : response.nodeTokens.east.token));
  }
});

test('a repeated exchange cannot race a pending restore past the ordinary invalidation marker', async () => {
  for (const rejectMain of [false, true]) {
    const { f, saved, response } = await withRelay(true);
    const pending = gate();
    const before = saved.value;
    const write = saved.write;
    saved.write = () => { throw new AccountError('storage'); };
    if (rejectMain) f.session.refuseRelayCredential(response.token);
    else f.session.dropNodeToken('east', f.session.nodeCredential('east'));
    saved.write = write;
    saved.readAsync = () => pending.promise;
    const session = f.reopen();
    f.respond = req => ({ status: 200, body: JSON.stringify(req.path === '/api/oauth/token' ? tokenBody : response) });
    await session.renewRelayToken();
    assert.equal(session.usableRelayToken?.token, rejectMain ? undefined : response.token);
    assert.equal(session.nodeToken('east'), null);
    pending.resolve(before);
    await tick();
    assert.equal(session.usableRelayToken?.token, rejectMain ? undefined : response.token);
    assert.equal(session.nodeToken('east'), rejectMain ? response.nodeTokens.east.token : null);
  }
});

test('a late refusal still invalidates the older on-disk value when the replacement write failed', async () => {
  for (const main of [true, false]) {
    const { f, saved, response } = await withRelay(true);
    const previous = f.session.nodeCredential('east');
    const write = saved.write;
    saved.write = () => { throw new AccountError('storage'); };
    const next = { ...response, token: 'kr1.replacement', nodeTokens: {
      east: { ...response.nodeTokens.east, token: previous.token + '2' },
    } };
    f.respond = () => ({ status: 200, body: JSON.stringify(next) });
    await f.session.renewRelayToken();
    if (main) f.session.refuseRelayCredential(response.token);
    else f.session.dropNodeToken('east', previous);
    assert.equal(f.session.usableRelayToken?.token, next.token);
    assert.equal(f.session.nodeToken('east'), next.nodeTokens.east.token);
    saved.write = write;
    const active = f.reopen();
    assert.equal(active.usableRelayToken?.token, main ? undefined : response.token);
    assert.equal(active.nodeToken('east'), main ? previous.token : null);
  }
});

test('refusing a replacement which never reached disk leaves the earlier independent credential', async () => {
  const { f, saved, response } = await withRelay(false);
  const write = saved.write;
  saved.write = () => { throw new AccountError('storage'); };
  f.respond = () => ({ status: 200, body: JSON.stringify({ ...response, token: 'kr1.replacement' }) });
  await f.session.renewRelayToken();
  f.session.refuseRelayCredential('kr1.replacement');
  saved.write = write;
  assert.equal(f.reopen().usableRelayToken?.token, response.token);
});

test('refusing the last grant while locked also blocks that exact value from an early exchange', async () => {
  const { f, saved, response } = await withRelay(false);
  const pending = gate();
  saved.write = saved.remove = () => { throw new AccountError('storage'); };
  f.session.refuseRelayCredential(response.token);
  saved.readAsync = () => pending.promise;
  const again = f.reopen();
  f.respond = req => ({ status: 200, body: JSON.stringify(req.path === '/api/oauth/token' ? tokenBody : response) });
  assert.equal(await again.relayToken(), null);
  pending.resolve(saved.value);
  await tick();
  assert.equal(again.usableRelayToken, null);
});

test('a locked relay record can be read and rebound after ordinary access rotation', async () => {
  const { f, saved, response } = await withRelay(true);
  const read = saved.read;
  saved.read = () => { throw new AccountError('storage'); };
  const active = f.reopen();
  f.respond = req => req.path === '/api/oauth/token'
    ? { status: 200, body: JSON.stringify({ ...tokenBody, refresh_token: 'rotated' }) }
    : { status: 503, body: '{}' };
  assert.equal(await active.relayToken(), null);
  f.now += 5000;
  saved.read = read;
  assert.equal(active.usableRelayToken?.token, response.token);
  assert.equal(f.reopen().usableRelayToken?.token, response.token);
});

test('a refresh while locked survives process death before the device unlocks', async () => {
  const { f, saved, response } = await withRelay(true);
  const read = saved.read;
  const original = JSON.parse(f.vault.value).refreshToken;
  saved.read = () => { throw new AccountError('storage'); };
  const active = f.reopen();
  f.respond = req => req.path === '/api/oauth/token'
    ? { status: 200, body: JSON.stringify({ ...tokenBody, refresh_token: 'rotated-while-locked' }) }
    : { status: 503, body: '{}' };
  assert.equal(await active.relayToken(), null);
  assert.equal(JSON.parse(f.vault.value).refreshToken, 'rotated-while-locked');
  assert.ok(!f.vault.value.includes(JSON.stringify(original)));
  saved.read = read;
  const again = f.reopen();
  assert.equal(again.usableRelayToken?.token, response.token);
  assert.equal(again.nodeToken('east'), response.nodeTokens.east.token);
  f.vault.value = JSON.stringify({ ...JSON.parse(f.vault.value), refreshToken: 'different-login' });
  assert.equal(f.reopen().usableRelayToken, null);
});

test('a temporary vault failure retries after five seconds without deleting the sealed record', async () => {
  const { f, saved, response } = await withRelay(true);
  const read = saved.read;
  let calls = 0;
  saved.read = function (binding) {
    if (++calls === 1) throw new AccountError('storage');
    return read.call(this, binding);
  };
  const before = saved.value;
  const session = f.reopen();
  assert.equal(saved.value, before);
  f.respond = () => ({ status: 503, body: '{}' });
  f.now += 4999;
  assert.equal(await session.relayToken(), null);
  assert.equal(calls, 1);
  f.now++;
  assert.equal(await session.mainRelayCredential('', true), response.token);
  assert.equal(calls, 2);
  assert.equal(session.nodeToken('east'), response.nodeTokens.east.token);
});

test('a cold offline start restores ordinary grants up to their individual deadlines', async () => {
  const { f, saved, response } = await withRelay(true);
  f.now = response.expiresAt;
  f.respond = () => ({ status: 503, body: '{}' });
  const restored = f.reopen();
  assert.equal(await restored.mainRelayCredential('', true), response.token);
  await tick();
  assert.equal(restored.nodeToken('west'), null);
  assert.equal(restored.nodeToken('east'), response.nodeTokens.east.token);
  f.now = response.validUntil;
  const nodeOnly = f.reopen();
  assert.equal(nodeOnly.usableRelayToken, null);
  assert.equal(nodeOnly.nodeToken('east'), response.nodeTokens.east.token);
  assert.equal(nodeOnly.hasRelayToken, true);
  f.now = response.nodeTokens.east.validUntil;
  assert.equal(nodeOnly.nodeToken('east'), null);
  assert.equal(nodeOnly.hasRelayToken, false);
  assert.equal(saved.value, null);
});

test('a late refusal belongs to the credential actually sent, not its replacement', async () => {
  const { f, response } = await withRelay(true);
  f.respond = () => ({ status: 200, body: JSON.stringify({ ...response, token: 'kr1.next' }) });
  await f.session.renewRelayToken();
  f.session.refuseRelayCredential(response.token);
  assert.equal(f.session.isRelayCredentialRefused(response.token), true);
  assert.equal(f.session.isRelayCredentialRefused('kr1.next'), false);
  assert.equal(f.session.usableRelayToken?.token, 'kr1.next');
  f.respond = () => ({ status: 200, body: JSON.stringify(response) });
  await f.session.renewRelayToken();
  assert.equal(f.session.usableRelayToken?.token, 'kr1.next');
});

test('a main or node refusal supersedes a pending relay renewal and survives reopening', async () => {
  for (const node of [true, false]) {
    const { f, saved, response } = await withRelay(true);
    const hold = gate();
    f.respond = () => hold.promise;
    const renewing = f.session.renewRelayToken();
    await tick();
    if (node) f.session.dropNodeToken('east', f.session.nodeCredential('east'));
    else f.session.refuseRelayCredential(response.token);
    const kept = saved.value;
    hold.resolve({ status: 200, body: JSON.stringify({ ...response, token: 'kr1.too-late' }) });
    await renewing;
    assert.equal(saved.value, kept);
    const again = f.reopen();
    assert.equal(again.nodeToken('east'), node ? null : response.nodeTokens.east.token);
    assert.equal(again.usableRelayToken?.token, node ? response.token : undefined);
    if (!node) {
      assert.ok(!saved.value.includes(response.token));
      again.dropNodeToken('east', again.nodeCredential('east'));
      assert.equal(saved.value, null);
    }
    if (node) assert.equal(again.nodeToken('west'), response.nodeTokens.west.token);
  }
});

test('a wall clock jump cannot erase a refusal while a replaced credential is in flight', async () => {
  const { f, response } = await withRelay(true);
  const elapsed = f.now;
  f.session.renewal = { uptime: () => elapsed };
  f.session.refuseRelayCredential(response.token);
  f.now += 5 * 3600000;
  f.respond = req => ({ status: 200, body: JSON.stringify(req.path === '/api/oauth/token'
    ? tokenBody : { ...response, expiresAt: f.now + 3600000, validUntil: f.now + 7200000 }) });
  await f.session.renewRelayToken();
  assert.equal(f.session.usableRelayToken, null);
  assert.ok(f.session.isRelayCredentialRefused(response.token));
});

test('ordinary grants match the signed-in account while sponsor nodes keep their pseudonyms', async () => {
  const { f, response, saved } = await withRelay(true);
  const grant = (prefix, claims) => prefix + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.sig';
  const node = id => ({ ...response.nodeTokens.east, token: grant('kr2', { n: id, a: 'some-other-id' }) });
  const first = { ...response, token: grant('kr1', { a: reading.account.id }),
    nodeTokens: { east: node('east'), 's-test': node('s-test') } };
  f.respond = () => ({ status: 200, body: JSON.stringify(first) });
  await f.session.renewRelayToken();
  assert.equal(f.session.nodeToken('east'), null);
  assert.equal(f.session.nodeToken('s-test'), first.nodeTokens['s-test'].token);
  f.respond = () => ({ status: 200, body: JSON.stringify({ ...first, token: grant('kr1', { a: 'another' }) }) });
  await f.session.renewRelayToken();
  assert.equal(f.session.usableRelayToken?.token, first.token);
  const raw = JSON.parse(saved.value);
  raw.nodeTokens.east = node('east');
  saved.value = JSON.stringify(raw);
  const session = f.reopen();
  assert.equal(session.nodeToken('east'), null);
  assert.equal(session.nodeToken('s-test'), first.nodeTokens['s-test'].token);
});

test('only a completely empty node table preserves previous grants, with the original deadlines', async () => {
  for (const table of ['empty', 'missing', 'partial', 'malformed', 'refused']) {
    const { f, response } = await withRelay(true);
    const now = f.now;
    if (table === 'refused') f.session.dropNodeToken('east', f.session.nodeCredential('east'));
    f.now += 60000;
    const nodes = table === 'missing' ? undefined : table === 'partial' ? { west: response.nodeTokens.west }
      : table === 'malformed' ? { bad: response.nodeTokens.west } : {};
    f.respond = () => ({ status: 200, body: JSON.stringify({ ...response, token: 'kr1.next', nodeTokens: nodes }) });
    await f.session.renewRelayToken();
    const expected = table === 'empty' || table === 'missing' ? response.nodeTokens.east.token : null;
    assert.equal(f.session.nodeToken('east'), expected);
    const restored = f.reopen();
    assert.equal(restored.nodeToken('east'), expected);
    assert.equal(restored.nodeToken('west'), table === 'malformed' ? null : response.nodeTokens.west.token);
    f.now = now + 12 * 3600000;
    assert.equal(restored.nodeToken('east'), null);
  }
});

test('the account Date and elapsed time govern renewal and each independent deadline after restart', async () => {
  const hour = 3600000;
  const server = 1700000000000;
  for (const skew of [2 * hour, -2 * hour, 180000, -180000]) {
    const { f, saved, response } = await withRelay(true);
    f.now = server + skew;
    let up = 600000;
    f.session.renewal = { uptime: () => up };
    const first = { ...response, token: 'kr1.clock', expiresAt: server + hour, validUntil: server + 6 * hour,
      nodeTokens: { east: { ...response.nodeTokens.east, expiresAt: server + hour, validUntil: server + 2 * hour } } };
    f.respond = req => ({ status: 200, headers: { date: new Date(server).toUTCString() },
      body: JSON.stringify(req.path === '/api/oauth/token' ? tokenBody : first) });
    await f.session.renewRelayToken();
    assert.deepEqual(JSON.parse(saved.value).receipt, { wall: f.now, uptime: up, server });
    let attempts = 0;
    f.respond = () => { attempts++; return { status: 503, body: '{}' }; };
    const session = f.reopen(() => up);
    f.now += 4 * hour;
    up += 50 * 60000 - 1;
    assert.equal((await session.relayToken())?.token, first.token);
    assert.equal(attempts, 0);
    up++;
    assert.equal((await session.relayToken())?.token, first.token);
    await tick();
    assert.equal(attempts, 1);
    assert.equal(session.nodeToken('east'), first.nodeTokens.east.token);
    up += 3 * hour;
    const afterSleep = f.reopen(() => up);
    assert.equal(afterSleep.nodeToken('east'), null);
    assert.equal(afterSleep.usableRelayToken?.token, first.token);
    up += 3 * hour;
    assert.equal(afterSleep.hasRelayToken, false);
  }
});

test('a shorter uptime restarts the clock from nonnegative wall elapsed time and prompts one renewal', async () => {
  for (const delta of [3600000, -7200000]) {
    const { f, response } = await withRelay(true);
    let up = 50;
    f.now += delta;
    let attempts = 0;
    f.respond = () => { attempts++; return { status: 503, body: '{}' }; };
    const active = f.reopen(() => up);
    assert.equal(active.usableRelayToken?.token, response.token);
    await tick();
    assert.equal(attempts, 1);
    up += 4 * 3600000 - Math.max(0, delta) - 1;
    assert.equal(active.usableRelayToken?.token, response.token);
    up++;
    assert.equal(active.usableRelayToken, null);
    assert.equal(active.nodeToken('east'), response.nodeTokens.east.token);
  }
});

test('clock adjustments never discard a relay grant and sleep counts toward its deadline', async () => {
  for (const shift of [-60000, -3 * 3600000, 3 * 3600000]) {
    const { f, saved } = await withRelay(true);
    const uptime = f.now;
    f.now += shift;
    const before = saved.value;
    assert.ok(f.reopen(() => uptime).usableRelayToken);
    assert.equal(saved.value, before);
  }
  const { f, saved } = await withRelay(true);
  let uptime = f.now;
  const active = f.reopen(() => uptime);
  assert.ok(active.nodeToken('east'));
  uptime += 13 * 3600000;
  assert.equal(active.nodeToken('east'), null);
  assert.equal(active.usableRelayToken, null);
  assert.equal(saved.value, null);
});

test('relay storage keeps groups and node grants across access rotation without copying login secrets', async () => {
  const { f, saved, response } = await withRelay();
  const login = JSON.parse(f.vault.value);
  assert.ok(!f.vault.value.includes('kr1.') && !f.vault.value.includes('kr2.'));
  assert.ok(!saved.value.includes(login.refreshToken) && !saved.value.includes(tokenBody.access_token));
  f.respond = () => ({ status: 200, body: JSON.stringify({ ...tokenBody, refresh_token: 'rotated' }) });
  await f.session.mainRelayCredential(tokenBody.access_token);
  assert.ok(JSON.parse(f.vault.value).refreshToken === 'rotated');
  const session = f.reopen();
  assert.ok(session.usableRelayToken?.token === response.token, 'lost the grant on rotation');
  assert.deepEqual(session.relayGroups, response.relayGroups);
  assert.ok(session.nodeToken('east') === response.nodeTokens.east.token);
  session.dropNodeToken('east', session.nodeCredential('east'));
  const again = f.reopen();
  assert.ok(again.nodeToken('east') === null && again.nodeToken('west') === response.nodeTokens.west.token);
  assert.ok(!/kr[12]\./.test(JSON.stringify([f.logged, f.states])));
});

test('a refused relay credential restored after restart is replaced for one immediate retry', async () => {
  const { f, response } = await withRelay();
  const session = f.reopen();
  const renewed = 'kr1.renewed';
  f.respond = ({ path }) => ({ status: 200, body: JSON.stringify(path === '/api/oauth/token'
    ? tokenBody : { ...response, token: renewed }) });
  const attempts = [];
  const connection = new HostConnection({
    async dialRelay(_origin, _host, token) {
      attempts.push(token === response.token ? 'restored' : token === renewed ? 'renewed' : 'unexpected');
      throw new HostClosedError(token === response.token ? 'forbidden' : 'offline');
    },
  }, {
    prepareRelayToken: refused => session.mainRelayCredential(refused, true),
  }, { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
  const key = await currentCryptoPrimitives().generateX25519KeyPair();
  const id = encodeBase64Url(key.publicKey);
  const error = await connection.connect({ id, hostKey: id, addresses: [], relay: { id, urls: [RELAY_URL] } }, key)
    .catch(error => error);
  assert.deepEqual(attempts, ['restored', 'renewed']);
  assert.equal(error.reason, 'offline');
  assert.ok(f.reopen().usableRelayToken?.token === renewed);
});

test('a restored node credential is unavailable at exactly thirty seconds left', async () => {
  const { f, saved } = await withRelay();
  const record = JSON.parse(saved.value);
  record.nodeTokens.east.expiresAt = f.now + 31000;
  saved.value = JSON.stringify(record);
  const session = f.reopen();
  assert.ok(session.nodeToken('east'));
  f.now += 1000;
  assert.ok(session.nodeToken('east') === null, 'node credential inside the safety margin');
});

test('relay storage drops expired, near-expiry, mismatched and broken records', async () => {
  for (const why of ['expired', 'short', 'boundary', 'login', 'account', 'server', 'broken', 'unsupported']) {
    const { f, saved, response } = await withRelay();
    const login = JSON.parse(f.vault.value);
    if (why === 'expired') f.now = response.expiresAt;
    if (why === 'short') f.now = response.expiresAt - 29999;
    if (why === 'boundary') f.now = response.expiresAt - 30000;
    if (why === 'login') login.refreshToken = 'different';
    if (why === 'account') login.reading.account.id = 'another';
    if (why === 'server') f.service.instanceConfig().origin = companyOrigin;
    if (why === 'broken') saved.value = '{';
    if (why === 'unsupported') saved.value = saved.value.replace('kr1.', 'bad.');
    f.vault.value = JSON.stringify(login);
    assert.ok(!f.reopen().hasRelayToken && saved.value === null, 'retained ' + why);
  }
});

test('relay storage clears on sign-out, switch, rejection and feature downgrade', async () => {
  for (const why of ['sign-out', 'switch', 'refused', 'downgrade', 'expiry']) {
    const { f, saved, response } = await withRelay();
    if (why === 'sign-out') await f.session.signOut();
    if (why === 'switch') f.session.reconfigure(new AccountService({}, Date.now,
      { ...defaultAccountInstanceConfig(), origin: companyOrigin }), { read: () => null });
    if (why === 'refused') f.session.refuseRelayCredential(response.token);
    if (why === 'downgrade') f.session.discardRelayToken();
    if (why === 'expiry') f.now = response.expiresAt;
    assert.ok(!f.session.usableRelayToken && saved.value === null, 'retained after ' + why);
  }
});

test('relay storage cannot be repopulated by a previous sign-in or a disabled exchange', async () => {
  for (const replace of [true, false]) {
    const { f, saved, response } = await withRelay();
    const hold = gate();
    f.respond = () => hold.promise;
    const renewing = f.session.renewRelayToken();
    await tick();
    f.respond = null;
    if (replace) {
      await f.session.signOut();
      await f.login();
    } else {
      f.session.discardRelayToken();
    }
    hold.resolve({ status: 200, body: JSON.stringify(response) });
    await renewing;
    assert.ok(!f.session.hasRelayToken && saved.value === null, 'late exchange repopulated the cache');
  }
});

test('relay storage faults never surface or change the sign-in', async () => {
  const { f, saved, response } = await withRelay();
  const before = f.vault.value;
  const fault = () => { throw new Error(response.token); };
  saved.read = fault;
  const session = f.reopen();
  assert.ok(!session.hasRelayToken);
  saved.write = fault;
  f.respond = request => ({ status: 200, body: JSON.stringify(request.path === '/api/oauth/token' ? tokenBody : response) });
  await session.renewRelayToken();
  assert.ok(session.hasRelayToken && !session.state.error && f.vault.value === before);
  assert.ok(!JSON.stringify([f.states, f.logged]).includes(response.token));
  assert.ok(!f.reopen().hasRelayToken);
});

test('a changed account is published and no longer busy when its record cannot be written', async () => {
  const f = setup();
  await f.login();
  f.vault.fail = true;
  f.respond = () => ({ status: 200, body: JSON.stringify({ ...reading, account: { ...reading.account, id: 'new' } }) });
  await f.session.check();
  assert.equal(f.session.state.reading.account.id, 'new');
  assert.equal(f.session.state.busy, false);
  assert.equal(f.session.state.error, 'storage');
});

test('a changed account reading and a failed cache removal cannot revive an old grant', async () => {
  const { f, saved } = await withRelay();
  saved.remove = () => { throw new Error('cannot unlink'); };
  f.respond = () => ({ status: 200, body: JSON.stringify({ ...reading, account: { ...reading.account, id: 'new' } }) });
  await f.session.check();
  assert.ok(!f.session.hasRelayToken, 'changed account retained an old grant');
  assert.ok(!saved.value, 'failed removal left a reusable record');
  assert.ok(!f.reopen().hasRelayToken);
});

test('The lock screen covers every page (24)', async () => {
  const f = platformSetup();
  await f.login();
  const context = {
    getPromptAction: () => ({
      showDialog: async () => { f.locked = true; return { index: 1 }; },
    }),
  };
  assert.equal(await f.platform.confirmAccountSignOut(context, true), false);
  assert.equal(f.session.state.status, 'signedIn');
});
