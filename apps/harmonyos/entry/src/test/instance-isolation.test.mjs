// End-to-end HarmonyOS multi-instance isolation & zero-official-egress verification tests:
// 1) Per-instance SecureAccountVault isolation (distinct paths, AssetStore aliases, AES-GCM AAD, purge)
// 2) AccountSession switching + self-hosted OIDC contract (exact 6 params, no refresh token,
//    15-min cap, /api/v1/me instanceId verification, 426 floor, cross-instance callback rejection)
// 3) Per-instance DeviceCache & AccountAvatarCache isolation
// 4) Zero outbound HTTP requests to official/public domains in AppUpdateStore, SiteIconStore,
//    RelayRegionStore, AccountComputers, ExternalLinkGuard, and AccountState under private company instances
// 5) YuyuInstanceText copy hygiene (zero @yuyu/kit imports, zero forbidden internal jargon)

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { CompanyServer, MINUTE, reply, REQUEST_ID } from '../../../yuyu_kit/src/test/company-server.mjs';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { MemoryFiles, MemorySafe } from '../../../yuyu_kit/src/test/team-files.mjs';
import { hexOf } from '../../../yuyu_kit/src/test/team-ids.mjs';
import { person, TeamWorld } from '../../../yuyu_kit/src/test/team-world.mjs';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import { AccountAvatarCache } from '../main/ets/state/AccountAvatarCache.ts';
import {
  formatInstanceTemplate,
  formatOfflineServerBody,
  formatRelativeConnectedAgo,
  resolveCompanyAccountPageState,
  resolveCompanyServerStatus,
  resolveFingerprintGroupsPerRow,
  resolveStep3SignInView,
  shouldStackDockButtons,
  yuyuInstanceCopy,
} from '../main/ets/yuyu/YuyuInstanceText.ts';

const COMPANY_A_ID = '550e8400-e29b-41d4-a716-446655440010';
const COMPANY_B_ID = '550e8400-e29b-41d4-a716-446655440020';
const COMPANY_A_ORIGIN = 'https://yuyu.shanque.example';
const COMPANY_B_ORIGIN = 'https://yuyu.other.example';

const cryptoHelper = {
  randomToken: (bytes) => randomBytes(bytes).toString('base64url'),
  challenge: async (verifier) => createHash('sha256').update(verifier).digest('base64url'),
};

const clientInfo = {
  kind: 'harmonyos',
  name: 'Harmony Mate',
  os: 'HarmonyOS 6.1',
  arch: 'arm64',
  version: '0.1.21',
};

function createSecureVaultClass() {
  const tags = {
    ALIAS: 1, SECRET: 2, RETURN_TYPE: 3, ACCESSIBILITY: 4, SYNC_TYPE: 5, WRAP_TYPE: 6, CONFLICT_RESOLUTION: 7,
  };
  const keyMap = new Map();
  const store = { failure: 0, added: [] };
  const aliasOf = (attrs) => {
    if (store.failure !== 0) {
      throw Object.assign(new Error('asset store'), { code: store.failure });
    }
    return Buffer.from(attrs.get(tags.ALIAS)).toString('utf8');
  };
  const asset = {
    Tag: tags,
    ReturnType: { ALL: 0 },
    Accessibility: { DEVICE_FIRST_UNLOCKED: 1 },
    SyncType: { NEVER: 0 },
    WrapType: { NEVER: 0 },
    ConflictResolution: { OVERWRITE: 0 },
    ErrorCode: { NOT_FOUND: 24000002 },
    querySync(attrs) {
      const alias = aliasOf(attrs);
      if (!keyMap.has(alias)) {
        throw Object.assign(new Error('not found'), { code: 24000002 });
      }
      return [new Map([[tags.SECRET, keyMap.get(alias)]])];
    },
    addSync(attrs) {
      const alias = aliasOf(attrs);
      if (keyMap.has(alias) && attrs.get(tags.CONFLICT_RESOLUTION) !== 0) {
        throw Object.assign(new Error('duplicated'), { code: 24000003 });
      }
      keyMap.set(alias, attrs.get(tags.SECRET));
      store.added.push({
        alias, accessibility: attrs.get(tags.ACCESSIBILITY), sync: attrs.get(tags.SYNC_TYPE), wrap: attrs.get(tags.WRAP_TYPE),
      });
    },
    removeSync(attrs) {
      const alias = aliasOf(attrs);
      if (!keyMap.has(alias)) {
        throw Object.assign(new Error('not found'), { code: 24000002 });
      }
      keyMap.delete(alias);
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
          cipher = encrypt
            ? createCipheriv('aes-256-gcm', key, parameters.iv.data)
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
  const fileIo = {
    OpenMode: { CREATE: 1, TRUNC: 2, READ_WRITE: 4 },
    accessSync: fs.existsSync,
    statSync: fs.statSync,
    readTextSync: (p) => fs.readFileSync(p, 'utf8'),
    openSync: (p) => ({ fd: fs.openSync(p, 'w') }),
    writeSync: (fd, text) => fs.writeSync(fd, text),
    fsyncSync: (fd) => fs.fsyncSync(fd),
    closeSync: (f) => fs.closeSync(f.fd),
    renameSync: (from, to) => fs.renameSync(from, to),
    mkdirSync: (p) => fs.mkdirSync(p),
    unlinkSync: (p) => fs.unlinkSync(p),
  };
  const source = readFileSync(new URL('../main/ets/state/AccountVault.ets', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export /gm, '');
  const Factory = new Function(
    'asset', 'cryptoFramework', 'fileIo', 'AccountError',
    'utf8Encode', 'utf8Decode', 'encodeBase64Url', 'decodeBase64Url',
    stripTypeScriptTypes(source) + '\nreturn { SecureAccountVault, SecureSessionVault };',
  );
  const classes = Factory(
    asset, cryptoFramework, fileIo, kit.AccountError,
    (t) => Buffer.from(t), (b) => Buffer.from(b).toString('utf8'),
    (b) => Buffer.from(b).toString('base64url'), (t) => Buffer.from(t, 'base64url'),
  );
  return { VaultClass: classes.SecureAccountVault, SessionVaultClass: classes.SecureSessionVault, keyMap, store };
}

test('SecureAccountVault isolates files, AssetStore keys, and AES-GCM AAD per server instance and purges cleanly', (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'yuyu-instance-vault-'));
  t.after(() => {
    assert.equal(dirname(dir), tmpdir());
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const { VaultClass, keyMap } = createSecureVaultClass();
  const scopeA = kit.computeInstanceScopeKey(COMPANY_A_ORIGIN, COMPANY_A_ID);
  const scopeB = kit.computeInstanceScopeKey(COMPANY_B_ORIGIN, COMPANY_B_ID);

  const officialVault = new VaultClass();
  officialVault.initialize(dir, 'official');
  const vaultA = new VaultClass();
  vaultA.initialize(dir, scopeA);
  const vaultB = new VaultClass();
  vaultB.initialize(dir, scopeB);

  officialVault.write('{"refreshToken":"official-secret"}');
  vaultA.write('{"accessToken":"company-a-secret"}');
  vaultB.write('{"accessToken":"company-b-secret"}');

  assert.equal(officialVault.read(), '{"refreshToken":"official-secret"}');
  assert.equal(vaultA.read(), '{"accessToken":"company-a-secret"}');
  assert.equal(vaultB.read(), '{"accessToken":"company-b-secret"}');

  // Distinct AssetStore key aliases created for each instance
  assert.equal(keyMap.has('kettu-account-key-v1'), true);
  assert.equal(keyMap.has(`yuyu-inst-account-key-${scopeA}`), true);
  assert.equal(keyMap.has(`yuyu-inst-account-key-${scopeB}`), true);

  // Even if ciphertext from Company A is copied into Company B's path, decryption MUST fail (distinct key + AAD)
  const pathA = join(dir, 'instances', scopeA, 'account-v1.sealed');
  const pathB = join(dir, 'instances', scopeB, 'account-v1.sealed');
  const origB = fs.readFileSync(pathB, 'utf8');
  fs.writeFileSync(pathB, fs.readFileSync(pathA, 'utf8'));
  assert.throws(() => vaultB.read(), (err) => err.code === 'storage');
  fs.writeFileSync(pathB, origB);
  assert.equal(vaultB.read(), '{"accessToken":"company-b-secret"}');

  // Purging Company A deletes ONLY Company A's vault & AssetStore key
  VaultClass.purgeScope(dir, scopeA);
  assert.equal(fs.existsSync(pathA), false);
  assert.equal(keyMap.has(`yuyu-inst-account-key-${scopeA}`), false);
  assert.equal(officialVault.read(), '{"refreshToken":"official-secret"}');
  assert.equal(vaultB.read(), '{"accessToken":"company-b-secret"}');
});

test('the secrets of a company sign-in are in Asset Store on this device alone, apart for each server', (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'yuyu-session-vault-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { VaultClass, SessionVaultClass, keyMap, store } = createSecureVaultClass();
  const scopeA = kit.computeInstanceScopeKey(COMPANY_A_ORIGIN, COMPANY_A_ID);
  const vaultA = new SessionVaultClass(scopeA);
  const vaultB = new SessionVaultClass(kit.computeInstanceScopeKey(COMPANY_B_ORIGIN, COMPANY_B_ID));
  assert.equal(vaultA.read('session'), null);

  vaultA.write('signIn', 'key-a');
  vaultA.write('session', 'token-a');
  vaultB.write('session', 'token-b');
  vaultA.write('session', 'token-a2');
  assert.deepEqual([vaultA.read('session'), vaultA.read('signIn')], ['token-a2', 'key-a']);
  assert.deepEqual([vaultB.read('session'), vaultB.read('signIn')], ['token-b', null]);
  for (const { alias, accessibility, sync, wrap } of store.added) {
    assert.deepEqual({ accessibility, sync, wrap }, { accessibility: 1, sync: 0, wrap: 0 }, alias);
  }

  // A store that is locked or damaged says nothing about what it keeps.
  store.failure = 24000005;
  for (const ask of [() => vaultA.read('session'), () => vaultA.write('session', 'x'), () => vaultA.remove('session')]) {
    assert.throws(ask, (error) => error.code === 'storage');
  }
  store.failure = 0;
  assert.equal(vaultA.read('session'), 'token-a2');

  vaultA.remove('signIn');
  vaultA.remove('signIn');
  assert.equal(vaultA.read('signIn'), null);
  vaultA.write('signIn', 'key-a');
  store.failure = 24000005;
  assert.throws(() => VaultClass.purgeScope(dir, scopeA), (error) => error.code === 'storage');
  store.failure = 0;
  VaultClass.purgeScope(dir, scopeA);
  assert.deepEqual([...keyMap.values()].map((secret) => Buffer.from(secret).toString('utf8')), ['token-b']);
});

test('AccountSession switches cleanly between Official and self-hosted instances without cross-reading', async () => {
  let nowMs = 1_750_000_000_000;
  const vaults = {
    official: { value: null, read() { return this.value; }, write(v) { this.value = v; } },
    companyA: { value: null, read() { return this.value; }, write(v) { this.value = v; } },
    companyB: { value: null, read() { return this.value; }, write(v) { this.value = v; } },
  };
  const calls = [];
  const makeTransport = (label, responder) => ({
    async request(path, method, headers, body) {
      const req = { label, path, method, headers, fields: Object.fromEntries(new URLSearchParams(body)) };
      calls.push(req);
      return responder(req);
    },
  });

  const officialService = new kit.AccountService(
    makeTransport('official', (req) => {
      if (req.path === '/api/oauth/token') {
        return { status: 200, body: JSON.stringify({ access_token: 'off-acc', refresh_token: 'off-ref', expires_in: 3600 }) };
      }
      if (req.path === '/api/v1/me') {
        return {
          status: 200,
          body: JSON.stringify({
            account: { id: 'off-user-1', email: 'off@example.invalid', name: 'Official User' },
            subscription: { status: 'active' },
          }),
        };
      }
      return { status: 200, body: '{}' };
    }),
    () => nowMs,
  );

  const companyAConfig = {
    mode: 'self-hosted',
    instanceId: COMPANY_A_ID,
    origin: COMPANY_A_ORIGIN,
    oidcStartPath: '/api/auth/oidc/start',
    tokenPath: '/api/oauth/token',
    revokePath: '/api/oauth/revoke',
    mePath: '/api/v1/me',
    minimumClientVersion: '0.1.20',
  };
  let companyAMeId = COMPANY_A_ID;
  const companyAService = new kit.AccountService(
    makeTransport('companyA', (req) => {
      if (req.path === '/api/oauth/token') {
        // Self-hosted returns access_token only (no refresh_token), test capping > 900s to 15 min
        return { status: 200, body: JSON.stringify({ access_token: 'corp-a-token', expires_in: 3600 }) };
      }
      if (req.path === '/api/v1/me') {
        return {
          status: 200,
          body: JSON.stringify({
            instanceId: companyAMeId,
            account: { id: 'corp-user-42', instanceAdmin: true },
          }),
        };
      }
      return { status: 200, body: '{}' };
    }),
    () => nowMs,
    companyAConfig,
  );

  const companyBConfig = {
    ...companyAConfig,
    instanceId: COMPANY_B_ID,
    origin: COMPANY_B_ORIGIN,
    minimumClientVersion: '9.9.9',
  };
  const companyBService = new kit.AccountService(
    makeTransport('companyB', () => ({ status: 426, body: JSON.stringify({ error: 'client_upgrade_required' }) })),
    () => nowMs,
    companyBConfig,
  );

  const states = [];
  const session = new kit.AccountSession(officialService, vaults.official, cryptoHelper, (s) => states.push(s), () => nowMs);

  // 1. Sign into Official Hosted
  let openedUrl = '';
  await session.signIn(clientInfo, async (u) => { openedUrl = u; });
  const offPending = JSON.parse(vaults.official.value).pending;
  assert.equal(await session.completeSignIn(`${kit.ACCOUNT_REDIRECT_URI}?state=${offPending.state}&code=off-code`), true);
  assert.equal(session.state.status, 'signedIn');
  assert.equal(session.state.reading.account.id, 'off-user-1');

  // 2. Switch to Company A -> clean signed-out state (zero cross-read from Official)
  session.reconfigure(companyAService, vaults.companyA);
  assert.equal(session.state.status, 'signedOut');
  assert.equal(session.state.mode, 'self-hosted');
  assert.equal(session.state.instanceId, COMPANY_A_ID);

  // Self-hosted OIDC start URL MUST emit exact 6 query parameters (no client_info, no lang)
  await session.signIn(clientInfo, async (u) => { openedUrl = u; });
  const startUrl = new URL(openedUrl);
  assert.equal(startUrl.origin, COMPANY_A_ORIGIN);
  assert.equal(startUrl.pathname, '/api/auth/oidc/start');
  assert.deepEqual(
    Array.from(startUrl.searchParams.keys()).sort(),
    ['client_id', 'client_version', 'code_challenge', 'code_challenge_method', 'redirect_uri', 'state'],
  );
  assert.equal(startUrl.searchParams.get('client_id'), 'yuyu-harmonyos');
  assert.equal(startUrl.searchParams.get('client_version'), '0.1.21');
  assert.equal(startUrl.searchParams.get('redirect_uri'), kit.ACCOUNT_REDIRECT_URI);

  // Complete Company A sign-in -> verifies 15-min cap, instanceAdmin, and no official calls made
  const aPending = JSON.parse(vaults.companyA.value).pending;
  const fromA = `iss=${encodeURIComponent(COMPANY_A_ORIGIN)}`;
  assert.equal(await session.completeSignIn(`${kit.ACCOUNT_REDIRECT_URI}?state=${aPending.state}&code=corp-code&${fromA}`), true);
  assert.equal(session.state.status, 'signedIn');
  assert.equal(session.state.reading.account.id, 'corp-user-42');
  assert.equal(session.state.reading.account.instanceAdmin, true);
  assert.equal(session.state.accessExpiresAt, nowMs + 900 * 1000);
  // Official-only methods blocked on self-hosted
  assert.equal(await session.relayToken(), null);
  assert.equal(await session.clients(), null);

  // 3. Switch to Company B (minimumClientVersion 9.9.9) -> clean signedOut, signIn blocked locally with client_upgrade_required
  session.reconfigure(companyBService, vaults.companyB);
  assert.equal(session.state.status, 'signedOut');
  assert.equal(session.state.reading, null);
  await session.signIn(clientInfo, async () => { assert.fail('must not launch browser below minimumClientVersion'); });
  assert.equal(session.state.error, 'client_upgrade_required');

  // 4. Switch back to Company A -> restores Company A session cleanly, and expires after 15m without refresh
  session.reconfigure(companyAService, vaults.companyA);
  assert.equal(session.state.status, 'signedIn');
  assert.equal(session.state.reading.account.id, 'corp-user-42');
  nowMs += 901 * 1000;
  await session.check();
  assert.equal(session.state.status, 'signedOut');
  assert.equal(session.state.error, 'expired');

  // 5. Switch back to Official -> Official session still completely intact!
  session.reconfigure(officialService, vaults.official);
  assert.equal(session.state.status, 'signedIn');
  assert.equal(session.state.reading.account.id, 'off-user-1');
});

test('DeviceCache and AccountAvatarCache isolate data per server instance', () => {
  const files = new Map();
  const memOps = {
    read: (p) => files.get(p),
    write: (p, text) => { files.set(p, text); },
    remove: (p) => { files.delete(p); },
    list: (dir) => Array.from(files.keys()).filter((k) => k.startsWith(dir + '/')),
    size: (p) => (files.get(p) ?? '').length,
  };

  const scopeA = kit.computeInstanceScopeKey(COMPANY_A_ORIGIN, COMPANY_A_ID);
  const scopeB = kit.computeInstanceScopeKey(COMPANY_B_ORIGIN, COMPANY_B_ID);
  const cacheOfficial = new DeviceCache('/cache/host-cache', memOps);
  const cacheA = new DeviceCache(`/cache/instances/${scopeA}/host-cache`, memOps);
  const cacheB = new DeviceCache(`/cache/instances/${scopeB}/host-cache`, memOps);

  cacheOfficial.saveLists('host-1', () => ({ savedAt: 1, sessions: [{ id: 's-off', hostId: 'host-1', title: 'Official' }] }));
  cacheOfficial.flush();
  cacheA.saveLists('host-1', () => ({ savedAt: 2, sessions: [{ id: 's-corp-a', hostId: 'host-1', title: 'Corp A' }] }));
  cacheA.flush();

  assert.equal(cacheOfficial.lists('host-1').sessions[0].id, 's-off');
  assert.equal(cacheA.lists('host-1').sessions[0].id, 's-corp-a');
  assert.equal(cacheB.lists('host-1'), undefined);

  // AccountAvatarCache resetForInstanceSwitch drops RAM without asking to purge the new instance's disk cache
  const released = [];
  const avatarCache = new AccountAvatarCache(4, (img) => released.push(img));
  avatarCache.syncAccount('off-user-1');
  const gen = avatarCache.beginLoad('off-user-1', 'https://code.anzhiyu.com/a.png');
  avatarCache.finishLoad('off-user-1', 'https://code.anzhiyu.com/a.png', gen, 'pm-official');
  avatarCache.resetForInstanceSwitch();
  assert.deepEqual(released, ['pm-official']);
  assert.deepEqual(avatarCache.syncAccount('corp-user-42'), { changed: true, shouldPurgeDisk: false });
});

test('AppUpdateStore, SiteIconStore, RelayRegionStore, and AccountState emit ZERO official requests under private instance', async () => {
  // 1. AppUpdateStore with private gate -> zero requests to harmonyos/latest.json or api.github.com
  const updateCalls = [];
  const updateSrc = readFileSync(new URL('../main/ets/state/AppUpdateStore.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');
  const updateFactory = new Function(
    'deviceInfo', 'http', 'hilog',
    'checkHarmonyAppUpdate', 'DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS', 'emptyHarmonyUpdateSnapshot',
    'resolveHarmonyUpdateSnapshot', 'shouldRunAutoUpdateCheck',
    'APPEARANCE_KEY_UPDATE_LAST_CHECK_MS', 'loadStoredNumberPref', 'writeAppearancePref',
    'getAppVersionName', 'AppStorage',
    stripTypeScriptTypes(updateSrc) + '\nreturn { AppUpdateStore };',
  );
  const { AppUpdateStore } = updateFactory(
    { abiList: 'arm64-v8a' },
    { createHttp: () => { throw new Error('must not create http'); }, RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'STRING' } },
    { warn() {} },
    kit.checkHarmonyAppUpdate,
    kit.DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS,
    kit.emptyHarmonyUpdateSnapshot,
    kit.resolveHarmonyUpdateSnapshot,
    kit.shouldRunAutoUpdateCheck,
    'lastCheck', () => 0, () => {}, () => '0.1.21',
    { setOrCreate() {} },
  );
  const updateStore = new AppUpdateStore({
    async get(url) {
      updateCalls.push(url);
      return { status: 200, body: '{}' };
    },
  });
  updateStore.setUpdateCheckAllowed(() => false);
  await updateStore.checkForUpdates(false, false);
  await updateStore.checkForUpdates(true, true);
  assert.equal(updateCalls.length, 0, 'private instance must never query harmonyos/latest.json or GitHub');

  // 2. SiteIconStore with private gate -> zero requests to www.google.com/s2/favicons
  const iconCalls = [];
  const siteIconSrc = readFileSync(new URL('../main/ets/state/SiteIconStore.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');
  const siteIconFactory = new Function(
    'http', 'fileIo', 'util',
    'SITE_ICON_KEPT_MS', 'SITE_ICON_MAX_BYTES', 'SITE_ICON_MAX_MEMORY', 'SITE_ICON_MISSING_MS',
    'siteIconCandidates', 'siteIconCandidatesForHost', 'siteIconRetryDelayMs', 'siteIconServiceUrlForSite',
    'linkIconCacheRoot',
    stripTypeScriptTypes(siteIconSrc) + '\nreturn { SiteIconStore };',
  );
  const { SiteIconStore } = siteIconFactory(
    {
      RequestMethod: { GET: 'GET' },
      HttpDataType: { ARRAY_BUFFER: 'AB' },
      createHttp: () => ({
        request: async (url) => { iconCalls.push(url); return { responseCode: 200 }; },
        destroy() {},
      }),
    },
    { accessSync: () => false },
    { Base64Helper: class { encodeToStringSync() { return ''; } } },
    kit.SITE_ICON_KEPT_MS, kit.SITE_ICON_MAX_BYTES, kit.SITE_ICON_MAX_MEMORY, kit.SITE_ICON_MISSING_MS,
    kit.siteIconCandidates, kit.siteIconCandidatesForHost, kit.siteIconRetryDelayMs, kit.siteIconServiceUrlForSite,
    () => '',
  );
  const iconStore = new SiteIconStore();
  iconStore.setExternalFetchAllowed(() => false);
  assert.equal(await iconStore.iconForUrl('https://github.com/yuyu-works/yuyu-code'), null);
  assert.equal(iconCalls.length, 0, 'private instance must never contact Google favicon service');

  // 3. RelayRegionStore with private gate -> zero requests to yuyu-code-relay.anzhiyu.com & empty STUN/official endpoints
  const relayCalls = [];
  const relaySrc = readFileSync(new URL('../main/ets/state/RelayRegionStore.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');
  const relayFactory = new Function(
    ...Object.keys(kit),
    'http', 'fileIo', 'preferences', 'accountSession', 'AppStorage', 'Date', 'setTimeout',
    'pinnedPing', 'pinnedHttpGet', 'systemDateTime',
    stripTypeScriptTypes(relaySrc) + '\nreturn { relayRegions };',
  );
  const { relayRegions } = relayFactory(
    ...Object.values(kit),
    {
      RequestMethod: { GET: 'GET' },
      HttpDataType: { STRING: 'STRING' },
      createHttp: () => ({
        request: async (url) => { relayCalls.push(url); return { responseCode: 200, result: '{}' }; },
        destroy() {},
      }),
    },
    { accessSync: () => false },
    { getPreferencesSync: () => ({ getSync: (_k, d) => d, putSync() {}, flush: async () => {} }) },
    { state: { status: 'signedIn', reading: { account: { id: 'u1' } } }, sessionGeneration: 1, hasRelayToken: false, relayToken: async () => null },
    { setOrCreate() {} },
    Date,
    () => 1,
    async (origin) => { relayCalls.push(origin); return 10; },
    async (origin) => { relayCalls.push(origin); return null; },
    { TimeType: { STARTUP: 0 }, getUptime: () => 1_000_000 },
  );
  relayRegions.setOfficialRelayAllowed(() => false);
  relayRegions.initialize('/unused', {});
  await relayRegions.tick();
  await relayRegions.refreshList();
  await relayRegions.measureAll();
  assert.equal(relayCalls.length, 0, 'private instance must never ping or fetch official relays');
  assert.deepEqual(relayRegions.stunServers(), []);
  assert.deepEqual(
    relayRegions.resolveEndpoints({ id: 'host1', urls: [kit.RELAY_URL] }),
    [],
    'official relay URL must be excluded from resolved endpoints under private policy',
  );

  // 4. AccountState with self-hosted binding -> zero requests to code.anzhiyu.com, blocks official web links
  const officialHttpCalls = [];
  const pinnedCalls = [];
  const accountSrc = readFileSync(new URL('../main/ets/state/AccountState.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');
  const acctBindings = {
    AccountService: kit.AccountService,
    AccountSession: kit.AccountSession,
    AccountError: kit.AccountError,
    ACCOUNT_ORIGIN: kit.ACCOUNT_ORIGIN,
    yuyuSiteUrl: kit.yuyuSiteUrl,
    yuyuShownName: kit.yuyuShownName,
    YUYU_HOST: kit.YUYU_HOST,
    YUYU_CONTACT_EMAIL: kit.YUYU_CONTACT_EMAIL,
    SecureAccountVault: class {
      initialize() {}
      read() { return null; }
      write() {}
    },
    SecureSessionVault: class {
      read() { return null; }
      write() {}
      remove() {}
    },
    SessionRenewal: kit.SessionRenewal,
    keepRunning: () => () => {},
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => 1_000_000 },
    DaemonRequests: class {},
    DaemonRequestStore: class { initialize() {} },
    getAppVersionName: () => '0.1.21',
    deviceInfo: { marketName: 'Phone', osFullName: '6.1', abiList: 'arm64' },
    i18n: { System: { getSystemLanguage: () => 'zh-Hans' } },
    loadAppearancePrefs: () => ({ language: 'zh-CN' }),
    AppStorage: { setOrCreate() {} },
    currentCryptoPrimitives: () => ({ randomBytes, sha256: async (b) => createHash('sha256').update(b).digest() }),
    encodeBase64Url: (b) => Buffer.from(b).toString('base64url'),
    utf8Encode: (t) => Buffer.from(t),
    hilog: { error() {} },
    http: {
      RequestMethod: { GET: 'GET', POST: 'POST', DELETE: 'DELETE' },
      HttpDataType: { STRING: 'STRING' },
      createHttp: () => ({
        request: async (url) => { officialHttpCalls.push(url); return { responseCode: 200, result: '{}' }; },
        destroy() {},
      }),
    },
  };
  const acctMod = new Function(
    ...Object.keys(acctBindings),
    stripTypeScriptTypes(accountSrc) +
      '\nreturn { applyAccountInstanceBinding, accountTransport, openAccountDevices, openAccountTeams, openAccountManage, accountMessage };',
  )(...Object.values(acctBindings));

  acctMod.applyAccountInstanceBinding({
    scopeKey: kit.computeInstanceScopeKey(COMPANY_A_ORIGIN, COMPANY_A_ID),
    config: {
      mode: 'self-hosted',
      instanceId: COMPANY_A_ID,
      origin: COMPANY_A_ORIGIN,
      oidcStartPath: '/api/auth/oidc/start',
      tokenPath: '/api/oauth/token',
      revokePath: '/api/oauth/revoke',
      mePath: '/api/v1/me',
      minimumClientVersion: '0.1.20',
    },
    isOutboundAllowed: (url) => !url.includes('anzhiyu.com'),
    pinnedRequest: async (path, method) => {
      pinnedCalls.push({ path, method });
      return { status: 200, body: '{}' };
    },
  });

  // The official service's own requests, such as redeeming a pairing code, go nowhere from a company server.
  await assert.rejects(
    acctMod.accountTransport.request('/api/v1/pairing-codes/redeem', 'POST', {}, '{}'),
    (e) => e.code === 'policy_blocked',
  );
  assert.deepEqual(officialHttpCalls, []);
  assert.deepEqual(pinnedCalls, []);
  await assert.rejects(acctMod.openAccountDevices({ openLink: async () => {} }, true), (e) => e.code === 'policy_blocked');
  await assert.rejects(acctMod.openAccountTeams({ openLink: async () => {} }, false), (e) => e.code === 'policy_blocked');
  await assert.rejects(acctMod.openAccountManage({ openLink: async () => {} }, true), (e) => e.code === 'policy_blocked');
  assert.equal(acctMod.accountMessage({ status: 'signedOut', busy: false, reading: null, error: 'account_disabled', reason: '', mode: 'self-hosted' }, true).includes('anzhiyu.com'), false);
});

test('YuyuInstanceText has zero @yuyu/kit imports and zero forbidden internal jargon', () => {
  const source = readFileSync(new URL('../main/ets/yuyu/YuyuInstanceText.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*import[\s\S]*@yuyu\/kit/m);

  const zhValues = Object.values(yuyuInstanceCopy('zh-CN')).join('\n');
  const enValues = Object.values(yuyuInstanceCopy('en')).join('\n');
  for (const forbidden of ['实例', '令牌', '回调', '策略版本', '出网', '受管', '个人区']) {
    assert.equal(zhValues.includes(forbidden), false, `ZH UI copy must not contain internal jargon: ${forbidden}`);
  }
  for (const forbidden of ['OIDC', 'PKCE', 'SPKI', 'egress', 'DEK', 'epoch']) {
    assert.equal(enValues.includes(forbidden), false, `EN UI copy must not contain internal jargon: ${forbidden}`);
  }
});

function generateSelfSignedDer(dir, prefix, dnsName) {
  const keyPath = join(dir, `${prefix}.key`);
  const certPath = join(dir, `${prefix}.der`);
  const cfgPath = join(dir, `${prefix}.cnf`);
  fs.writeFileSync(
    cfgPath,
    [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = v3_ext',
      'prompt = no',
      '[dn]',
      `CN = ${dnsName}`,
      `O = Fake Company ${prefix}`,
      '[v3_ext]',
      `subjectAltName = DNS:${dnsName}`,
    ].join('\n'),
  );
  execFileSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath, '-outform', 'DER',
      '-days', '365', '-config', cfgPath,
    ],
    { stdio: 'ignore' },
  );
  return new Uint8Array(fs.readFileSync(certPath));
}

function buildRawHttpResponse(status, headers, body) {
  const bodyBytes = new TextEncoder().encode(body);
  const lines = [`HTTP/1.1 ${status} OK`, `Content-Length: ${bodyBytes.length}`, 'Connection: close'];
  for (const [k, v] of Object.entries(headers)) {
    lines.push(`${k}: ${v}`);
  }
  const head = new TextEncoder().encode(lines.join('\r\n') + '\r\n\r\n');
  return kit.concatBytes([head, bodyBytes]);
}

function parseRawHttpRequest(bytes) {
  const text = new TextDecoder().decode(bytes);
  const split = text.indexOf('\r\n\r\n');
  assert.ok(split > 0, 'valid HTTP/1.1 request head');
  const headLines = text.slice(0, split).split('\r\n');
  const [method, rawPath] = headLines[0].split(' ');
  const headers = {};
  for (let i = 1; i < headLines.length; i++) {
    const colon = headLines[i].indexOf(':');
    if (colon > 0) {
      headers[headLines[i].slice(0, colon).trim().toLowerCase()] = headLines[i].slice(colon + 1).trim();
    }
  }
  return { method, rawPath, headers, body: text.slice(split + 4) };
}

test('End-to-end in-memory fake company server: real X.509 TLS verify, OIDC PKCE sign-in, /api/v1/me, revoke, and cert rotation block', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'yuyu-fake-c1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const origin = 'https://c1-fake.corp.example';
  const host = 'c1-fake.corp.example';
  const der1 = generateSelfSignedDer(dir, 'v1', host);
  const der2 = generateSelfSignedDer(dir, 'v2', host);
  let activeServerDer = der1;

  const issuedCodes = new Map();
  const activeTokens = new Set();
  const revokedTokens = [];
  let requestsAfterRotation = 0;
  let rotated = false;

  const dispatchServer = (rawReqBytes) => {
    if (rotated) requestsAfterRotation++;
    const req = parseRawHttpRequest(rawReqBytes);
    const reqUrl = new URL(req.rawPath, origin);
    if (req.method === 'GET' && reqUrl.pathname === '/api/v1/instance') {
      return buildRawHttpResponse(200, { 'Content-Type': 'application/json' }, JSON.stringify({
        schemaVersion: 1,
        instanceId: COMPANY_A_ID,
        mode: 'self-hosted',
        name: 'Local Fake Corp',
        identityProviders: [{ type: 'oidc', issuer: 'https://sso.corp.example', start: '/api/auth/oidc/start' }],
        endpoints: {
          account: origin,
          token: '/api/oauth/token',
          revoke: '/api/oauth/revoke',
          me: '/api/v1/me',
        },
        minimumClientVersion: '0.1.20',
        modules: ['account'],
        egress: 'internal',
        recovery: 'company-optional',
      }));
    }
    if (req.method === 'GET' && reqUrl.pathname === '/api/auth/oidc/start') {
      const params = reqUrl.searchParams;
      assert.equal(params.get('client_id'), 'yuyu-harmonyos');
      assert.equal(params.get('code_challenge_method'), 'S256');
      assert.equal(params.get('redirect_uri'), kit.ACCOUNT_REDIRECT_URI);
      const code = 'fake-oidc-code-123';
      issuedCodes.set(code, {
        challenge: params.get('code_challenge'),
        redirectUri: params.get('redirect_uri'),
      });
      const cb = `${params.get('redirect_uri')}?code=${code}&iss=${encodeURIComponent(origin)}` +
        `&state=${encodeURIComponent(params.get('state') ?? '')}`;
      return buildRawHttpResponse(302, { Location: cb }, '');
    }
    if (req.method === 'POST' && reqUrl.pathname === '/api/oauth/token') {
      const form = new URLSearchParams(req.body);
      const entry = issuedCodes.get(form.get('code'));
      assert.ok(entry, 'known auth code');
      assert.equal(form.get('grant_type'), 'authorization_code');
      assert.equal(form.get('client_id'), 'yuyu-harmonyos');
      const computed = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      assert.equal(computed, entry.challenge, 'PKCE S256 verifier must match');
      issuedCodes.delete(form.get('code'));
      const tok = 'c1-access-token-xyz';
      activeTokens.add(tok);
      return buildRawHttpResponse(
        200,
        { 'Content-Type': 'application/json' },
        JSON.stringify({ access_token: tok, token_type: 'Bearer', expires_in: 900 }),
      );
    }
    if (req.method === 'GET' && reqUrl.pathname === '/api/v1/me') {
      const auth = req.headers.authorization ?? '';
      const tok = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!activeTokens.has(tok)) {
        return buildRawHttpResponse(401, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'invalid_token' }));
      }
      return buildRawHttpResponse(
        200,
        { 'Content-Type': 'application/json' },
        JSON.stringify({ instanceId: COMPANY_A_ID, account: { id: 'emp-001', instanceAdmin: false, name: 'Lin Wei' } }),
      );
    }
    if (req.method === 'POST' && reqUrl.pathname === '/api/oauth/revoke') {
      const form = new URLSearchParams(req.body);
      const tok = form.get('token') ?? '';
      assert.equal(form.get('client_id'), 'yuyu-harmonyos');
      activeTokens.delete(tok);
      revokedTokens.push(tok);
      return buildRawHttpResponse(204, {}, '');
    }
    return buildRawHttpResponse(404, {}, '');
  };

  const pinnedInMemoryCall = async (method, path, headers, body, verifyBeforeSend) => {
    const target = kit.pinnedTarget(origin);
    assert.ok(target, 'valid pinned target');
    const reqBytes = kit.buildPinnedHttpRequest(
      target,
      method,
      path,
      headers,
      body.length > 0 ? new TextEncoder().encode(body) : new Uint8Array(0),
    );
    // Verify TLS peer DER certificate BEFORE transmitting a single HTTP request byte.
    await verifyBeforeSend(activeServerDer);
    const rawResp = dispatchServer(reqBytes);
    const head = kit.parsePinnedHttpResponseHead(rawResp);
    assert.ok(head, 'valid HTTP response');
    const bodyBytes = rawResp.subarray(head.bodyStart, head.bodyStart + (head.contentLength ?? 0));
    return { status: head.status, headers: head.headers, body: new TextDecoder().decode(bodyBytes) };
  };

  // Step 1-2: Probe real OpenSSL X.509 DER + GET /api/v1/instance
  let observedCert = null;
  const discResp = await pinnedInMemoryCall('GET', '/api/v1/instance', { Accept: 'application/json' }, '', async (der) => {
    observedCert = await kit.inspectCertificateDer(der);
    assert.ok(observedCert, 'real OpenSSL leaf DER must parse');
    assert.deepEqual(observedCert.sanDnsNames, [host]);
  });
  assert.equal(discResp.status, 200);
  const disc = kit.parseInstanceDiscovery(discResp.body, origin);
  assert.equal(disc.ok, true);

  // Without IT fingerprint, self-signed cert cannot be confirmed
  const evalEmpty = kit.evaluateCertificateTrust({
    certificate: observedCert,
    hostname: host,
    nowMs: Date.now(),
    trustedBySystem: false,
    previous: null,
    userEnteredFingerprint: '',
  });
  assert.equal(evalEmpty.canConfirmTrust, false);

  // With matching IT fingerprint, user confirms trust and saves company instance
  const evalMatched = kit.evaluateCertificateTrust({
    certificate: observedCert,
    hostname: host,
    nowMs: Date.now(),
    trustedBySystem: false,
    previous: null,
    userEnteredFingerprint: kit.formatFingerprintLines(observedCert.fingerprintSha256).join(' '),
  });
  assert.equal(evalMatched.canConfirmTrust, true);
  const trustedCert = kit.buildTrustedCertificateRecord(observedCert, evalMatched.resultingTrustMode, true, Date.now());
  const savedRecord = kit.buildCompanyInstanceRecord(disc.document, trustedCert, Date.now());
  const registry = new kit.InstanceRegistry();
  assert.equal(registry.upsertCompanyInstance(savedRecord).ok, true);
  assert.equal(registry.select(savedRecord.id).ok, true);

  // Step 3: Full OIDC PKCE browser sign-in over pinned wire protocol + scoped SecureAccountVault
  const { VaultClass } = createSecureVaultClass();
  const scopedVault = new VaultClass();
  scopedVault.initialize(dir, kit.storageScopeKeyForInstance(savedRecord));

  const pinnedTransport = {
    async request(path, method, headers, body) {
      const resp = await pinnedInMemoryCall(method, path, headers, body, async (der) => {
        const peerCert = await kit.inspectCertificateDer(der);
        assert.ok(peerCert);
        const match = kit.verifyObservedCertificateAgainstTrust(peerCert, trustedCert, host, Date.now());
        if (!match.ok) {
          throw new kit.AccountError(match.reason);
        }
      });
      return { status: resp.status, body: resp.body };
    },
  };

  const service = new kit.AccountService(pinnedTransport, () => Date.now(), {
    mode: 'self-hosted',
    instanceId: savedRecord.instanceId,
    origin: savedRecord.origin,
    oidcStartPath: savedRecord.oidcStartPath,
    tokenPath: savedRecord.tokenPath,
    revokePath: savedRecord.revokePath,
    mePath: savedRecord.mePath,
    minimumClientVersion: savedRecord.minimumClientVersion,
  });
  const session = new kit.AccountSession(service, scopedVault, cryptoHelper, () => {}, () => Date.now());
  session.initialize();

  let browserCallback = '';
  await session.signIn(clientInfo, async (startUrl) => {
    const u = new URL(startUrl);
    const startResp = await pinnedInMemoryCall('GET', u.pathname + u.search, {}, '', async (der) => {
      const peerCert = await kit.inspectCertificateDer(der);
      assert.equal(kit.verifyObservedCertificateAgainstTrust(peerCert, trustedCert, host, Date.now()).ok, true);
    });
    assert.equal(startResp.status, 302);
    browserCallback = startResp.headers.location;
  });
  assert.equal(session.state.status, 'signingIn');
  assert.equal(await session.completeSignIn(browserCallback), true);
  assert.equal(session.state.status, 'signedIn');
  assert.equal(session.state.reading.account.id, 'emp-001');
  assert.equal(session.state.reading.account.name, 'Lin Wei');
  assert.equal(session.state.reading.instanceId, COMPANY_A_ID);

  // Verify email-shaped display names from /api/v1/me are rejected
  const emailNameService = new kit.AccountService(
    {
      async request() {
        return {
          status: 200,
          body: JSON.stringify({ instanceId: COMPANY_A_ID, account: { id: 'emp-002', instanceAdmin: false, name: 'lin@corp.example' } }),
        };
      },
    },
    () => Date.now(),
    {
      mode: 'self-hosted',
      instanceId: savedRecord.instanceId,
      origin: savedRecord.origin,
      oidcStartPath: savedRecord.oidcStartPath,
      tokenPath: savedRecord.tokenPath,
      revokePath: savedRecord.revokePath,
      mePath: savedRecord.mePath,
      minimumClientVersion: savedRecord.minimumClientVersion,
    },
  );
  const emailMe = await emailNameService.me('tok', 'zh-CN');
  assert.equal(emailMe.account.name, null);

  // Verify callback error codes (group_not_allowed, provider_failed) propagate cleanly
  const errVault = { value: null, read() { return this.value; }, write(v) { this.value = v; } };
  const errSession = new kit.AccountSession(service, errVault, cryptoHelper, () => {}, () => Date.now());
  errSession.initialize();
  await errSession.signIn(clientInfo, async () => {});
  const errPending = JSON.parse(errVault.value).pending;
  assert.equal(
    await errSession.completeSignIn(
      `${kit.ACCOUNT_REDIRECT_URI}?state=${errPending.state}&error=group_not_allowed&iss=${encodeURIComponent(origin)}`),
    true,
  );
  assert.equal(errSession.state.status, 'signedOut');
  assert.equal(errSession.state.error, 'group_not_allowed');

  // Step 4: Rotate server certificate -> pinned client MUST refuse BEFORE sending Authorization header
  activeServerDer = der2;
  rotated = true;
  await assert.rejects(
    pinnedTransport.request('/api/v1/me', 'GET', { Authorization: 'Bearer c1-access-token-xyz' }, ''),
    (e) => e.code === 'certificate_changed',
  );
  assert.equal(requestsAfterRotation, 0, 'ZERO HTTP bytes may reach the server after certificate change');

  // Step 5: Restore cert1 and leave self-hosted instance -> revokes token, clears vault, transitions to expired (never fake signedIn)
  activeServerDer = der1;
  rotated = false;
  await session.expireAndRevokeSelfHostedOnLeave();
  assert.equal(session.state.status, 'signedOut');
  assert.equal(session.state.error, 'expired');
  assert.deepEqual(revokedTokens, ['c1-access-token-xyz']);

  // Re-opening the same company vault after leaving MUST stay signedOut with expired status (never stale signedIn)
  const reopened = new kit.AccountSession(service, scopedVault, cryptoHelper, () => {}, () => Date.now());
  reopened.initialize();
  assert.equal(reopened.state.status, 'signedOut');
  assert.equal(reopened.state.error, 'expired');
});

/**
 * The app's own InstanceStore and AccountState wired together over fake system interfaces, recording what each
 * server receives. `official` and `company` answer requests and may be replaced per test.
 */
function createWiredInstances(TEAM_INSTANCES = true) {
  const { VaultClass, SessionVaultClass, keyMap } = createSecureVaultClass();
  const wired = {
    assets: keyMap,
    logged: [],
    suspendDelays: 0,
    prefs: new Map(),
    /** What pages are told about the servers. */
    stored: new Map(),
    prefsUnreadable: false,
    hostScope: '',
    laterMs: 0,
    /** By a clock that moves only when a test moves it. */
    timers: new Set(),
    bundle: () => ({ appInfo: { metadataArray: [] } }),
    pinnedRequests: [],
    hostedRequests: [],
    probeQueue: [],
    openedLinks: [],
    gates: { ownRelay: () => true, officialRelay: () => true, updateCheck: () => true },
    official: async () => ({ status: 200, body: '{}' }),
    company: async (request) => {
      if (request.path === '/api/v1/instance') {
        const instanceId = request.origin === COMPANY_A_ORIGIN ? COMPANY_A_ID : COMPANY_B_ID;
        return { status: 200, body: discoveryBody(request.origin, instanceId) };
      }
      if (request.path === '/api/oauth/token') {
        return { status: 200, body: JSON.stringify({ access_token: `tok-${wired.pinnedRequests.length}`, expires_in: 900 }) };
      }
      if (request.path === '/api/v1/me') {
        return {
          status: 200,
          body: JSON.stringify({ instanceId: COMPANY_A_ID, account: { id: 'emp-1', instanceAdmin: false, name: 'Lin' } }),
        };
      }
      return request.path === '/api/oauth/revoke' ? { status: 204, body: '' } : { status: 404, body: '{}' };
    },
  };

  const managedSrc = readFileSync(new URL('../main/ets/state/ManagedPolicySource.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');
  const managedSource = new Function(
    'bundleManager', 'parseManagedDevicePolicyJson',
    stripTypeScriptTypes(managedSrc) + '\nreturn { readManagedDevicePolicy, unmanagedPolicyResult, validManagedPolicyResult };',
  )(
    {
      BundleFlag: { GET_BUNDLE_INFO_WITH_APPLICATION: 1, GET_BUNDLE_INFO_WITH_METADATA: 32 },
      getBundleInfoForSelfSync: () => wired.bundle(),
    },
    kit.parseManagedDevicePolicyJson,
  );
  wired.readManagedPolicy = managedSource.readManagedDevicePolicy;
  const clock = { now: () => Date.now() + wired.laterMs };

  const acctSrc = readFileSync(new URL('../main/ets/state/AccountState.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');
  const acctBindings = {
    Date: clock,
    AccountService: kit.AccountService,
    AccountSession: kit.AccountSession,
    AccountError: kit.AccountError,
    ACCOUNT_ORIGIN: kit.ACCOUNT_ORIGIN,
    yuyuSiteUrl: kit.yuyuSiteUrl,
    yuyuShownName: kit.yuyuShownName,
    YUYU_HOST: kit.YUYU_HOST,
    YUYU_CONTACT_EMAIL: kit.YUYU_CONTACT_EMAIL,
    SecureAccountVault: VaultClass,
    SecureSessionVault: SessionVaultClass,
    SessionRenewal: kit.SessionRenewal,
    keepRunning: () => {
      wired.suspendDelays++;
      return () => { wired.suspendDelays--; };
    },
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => clock.now() },
    setTimeout: (run, delayMs) => {
      const timer = { run, delayMs };
      wired.timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => { wired.timers.delete(timer); },
    DaemonRequests: class {},
    DaemonRequestStore: class { initialize() {} },
    getAppVersionName: () => '0.1.21',
    deviceInfo: { marketName: 'Phone', osFullName: '6.1', abiList: 'arm64' },
    i18n: { System: { getSystemLanguage: () => 'zh-Hans' } },
    loadAppearancePrefs: () => ({ language: 'zh-CN' }),
    AppStorage: { setOrCreate() {} },
    currentCryptoPrimitives: () => ({ randomBytes, sha256: async (b) => createHash('sha256').update(b).digest() }),
    encodeBase64Url: (b) => Buffer.from(b).toString('base64url'),
    utf8Encode: (t) => Buffer.from(t),
    hilog: { error() {}, warn: (_domain, _tag, _format, line) => { wired.logged.push(line); } },
    http: {
      RequestMethod: { GET: 'GET', POST: 'POST', DELETE: 'DELETE' },
      HttpDataType: { STRING: 'STRING' },
      createHttp: () => ({
        request: async (url, options) => {
          const request = {
            origin: new URL(url).origin, path: new URL(url).pathname, method: options.method, body: options.extraData ?? '',
          };
          wired.hostedRequests.push(request);
          const reply = await wired.official(request);
          return { responseCode: reply.status, result: reply.body };
        },
        destroy() {},
      }),
    },
  };
  wired.account = new Function(
    ...Object.keys(acctBindings),
    stripTypeScriptTypes(acctSrc) +
      '\nreturn { accountSession, accountScopeKey, observeAccountState, initializeAccount, ' +
      'applyAccountInstanceBinding, leaveActiveSelfHostedAccount, ' +
      'isActiveAccountSelfHosted, refreshAccount, signInAccount, openAccountDevices, openAccountManage };',
  )(...Object.values(acctBindings));

  const instSrc = readFileSync(new URL('../main/ets/state/InstanceStore.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');
  wired.PinnedCertificateError = class extends Error {
    constructor(reason, observed) {
      super(reason);
      this.reason = reason;
      this.observed = observed;
    }
  };
  const instBindings = {
    ...kit,
    PinnedCertificateError: wired.PinnedCertificateError,
    Date: clock,
    TEAM_INSTANCES,
    preferences: {
      removePreferencesFromCacheSync: () => {},
      getPreferencesSync: () => {
        if (wired.prefsUnreadable) throw new Error('unreadable');
        return {
          hasSync: k => !wired.missingRegistry && wired.prefs.has(k),
          getSync: (k, def) => !wired.missingRegistry && wired.prefs.has(k) ? wired.prefs.get(k) : def,
          putSync: (k, v) => { wired.prefs.set(k, v); },
          flush: async () => {},
        };
      },
    },
    fileIo: {
      accessSync: fs.existsSync,
      listFileSync: fs.readdirSync,
      statSync: fs.statSync,
      readTextSync: path => fs.readFileSync(path, 'utf8'),
    },
    pinnedInstanceHttpRequest: async (origin, cert, method, path, headers, body) => {
      const request = { origin, fp: cert.fingerprintSha256, method, path, headers, body };
      wired.pinnedRequests.push(request);
      const reply = await wired.company(request);
      return { status: reply.status, body: reply.body, headers: reply.headers ?? {} };
    },
    probeInstanceServer: async (origin) => {
      if (wired.probeQueue.length > 0) return wired.probeQueue.shift()(origin);
      return { ok: false, error: 'network', httpStatus: 0, certificate: null, trustedBySystem: false, discovery: null };
    },
    accountAvatarStore: { setUrlAllowed() {}, onInstanceSwitched() {}, async pendingDiskWrites() {} },
    resetAccountComputersForInstanceSwitch: () => {},
    setOfficialDiscoveryAllowed: () => {},
    setOwnRelayAllowed: (fn) => { wired.gates.ownRelay = fn; },
    accountSession: wired.account.accountSession,
    applyAccountInstanceBinding: wired.account.applyAccountInstanceBinding,
    leaveActiveSelfHostedAccount: wired.account.leaveActiveSelfHostedAccount,
    SecureAccountVault: VaultClass,
    appUpdateStore: { setUpdateCheckAllowed(fn) { wired.gates.updateCheck = fn; }, resetForInstanceSwitch() {} },
    getAppVersionName: () => '0.1.21',
    botAvatarImageStore: { clearMemory() {}, async pendingDiskWrites() {} },
    purgeInstanceCache: () => {},
    purgeInstanceShares: async (scope, clear) => {
      await wired.purgeShares?.(scope);
      await clear(scope, []);
    },
    purgeInstanceDrafts: scope => wired.purgeDrafts?.(scope),
    setDeviceCacheScope: () => {},
    LiveHost: { purgeScopeHosts: async () => {} },
    setHostStorageScope: (scope) => { wired.hostScope = scope; },
    unmanagedPolicyResult: managedSource.unmanagedPolicyResult,
    validManagedPolicyResult: managedSource.validManagedPolicyResult,
    ownRelayDiscoveryStore: { switchScope() {}, purgeScope: async () => {} },
    relayRegions: {
      setOfficialRelayAllowed(fn) { wired.gates.officialRelay = fn; },
      setOwnRelayAllowed() {}, accountChanged() {}, onInstanceSwitched() {},
      refreshCompanyRelays() { this.companyRelays?.refresh(); },
    },
    siteIcons: { setExternalFetchAllowed() {}, clear() {} },
    AppStorage: { setOrCreate: (key, value) => { wired.stored.set(key, value); } },
  };
  wired.relays = instBindings.relayRegions;
  wired.InstanceStore = new Function(
    ...Object.keys(instBindings),
    stripTypeScriptTypes(instSrc) + '\nreturn { InstanceStore };',
  )(...Object.values(instBindings)).InstanceStore;
  return wired;
}

/** What a company server that renews no sign-ins says of itself. */
function discoveryBody(origin, instanceId, overrides = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    instanceId,
    mode: 'self-hosted',
    name: 'Shanque Corp',
    identityProviders: [{ type: 'oidc', issuer: 'https://sso.shanque.example', start: '/api/auth/oidc/start' }],
    endpoints: { account: origin, token: '/api/oauth/token', revoke: '/api/oauth/revoke', me: '/api/v1/me' },
    minimumClientVersion: '0.1.20',
    modules: ['account'],
    egress: 'internal',
    recovery: 'company-optional',
    ...overrides,
  });
}

async function companyProbe(dir, name, origin, instanceId, overrides = {}) {
  const certificate = await kit.inspectCertificateDer(generateSelfSignedDer(dir, name, new URL(origin).hostname));
  const parsed = kit.parseInstanceDiscovery(discoveryBody(origin, instanceId, overrides), origin);
  assert.equal(parsed.ok, true);
  return { ok: true, error: '', httpStatus: 200, certificate, trustedBySystem: false, discovery: parsed.document };
}

async function addCompany(wired, store, probe, origin) {
  wired.probeQueue.push(() => probe);
  const outcome = await store.probeCompanyServer(origin);
  assert.equal(outcome.ok, true);
  const confirmed = store.confirmAndSelectCompanyServer(outcome, probe.certificate.fingerprintSha256);
  assert.equal(confirmed.ok, true);
  return confirmed.record;
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

/** A reply the test sends when it is ready, so that it can act while the request is still out. */
function heldReply() {
  let send = () => {};
  const reply = new Promise((resolve) => { send = resolve; });
  return { reply, send };
}

const officialMe = {
  status: 200,
  body: JSON.stringify({ account: { id: 'user-1', email: 'lin@mail.example', name: 'Lin' }, subscription: { status: 'active' } }),
};

function officialTokens(serial, expiresIn = 3600) {
  return {
    status: 200,
    body: JSON.stringify({ access_token: `access-${serial}`, refresh_token: `refresh-${serial}`, expires_in: expiresIn }),
  };
}

const formField = (request, name) => new URLSearchParams(request.body).get(name);

/** Puts a company server that renews sign-ins behind the pinned connection, at the time of the app. */
function renewingServer(wired) {
  const now = () => Date.now() + wired.laterMs;
  const server = new CompanyServer({ get up() { return now(); }, get now() { return now(); } }, COMPANY_A_ID, COMPANY_A_ORIGIN);
  wired.company = ({ path, method, headers, body }) => server.request(path, method, headers, body);
  return server;
}

async function wiredWithCompany(t, prefix) {
  const dir = fs.mkdtempSync(join(tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wired = createWiredInstances();
  const store = new wired.InstanceStore();
  store.initialize({ preferencesDir: dir }, dir, null);
  wired.account.initializeAccount(dir);
  const probe = await companyProbe(dir, prefix, COMPANY_A_ORIGIN, COMPANY_A_ID);
  const company = await addCompany(wired, store, probe, COMPANY_A_ORIGIN);
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  await settle();
  wired.pinnedRequests.length = 0;
  wired.hostedRequests.length = 0;
  return { dir, wired, store, company, probe, session: wired.account.accountSession };
}

/** Opens the sign-in page and hands back the callback the browser would return with. */
async function openSignIn(session) {
  let opened = '';
  await session.signIn(clientInfo, async (url) => { opened = url; });
  assert.equal(session.state.status, 'signingIn');
  const { origin, searchParams } = new URL(opened);
  return `${kit.ACCOUNT_REDIRECT_URI}?state=${searchParams.get('state')}&code=ok-code&iss=${encodeURIComponent(origin)}`;
}

test('a token refresh that returns after a server switch stays with the official service', async (t) => {
  const { wired, store, company, session } = await wiredWithCompany(t, 'yuyu-late-refresh-');
  wired.official = async (request) => (request.path === '/api/v1/me' ? officialMe : officialTokens(1, 0));
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  assert.equal(session.state.status, 'signedIn');

  const spent = [];
  const revoked = [];
  let nextToken = async () => officialTokens(9);
  wired.official = async (request) => {
    if (request.path === '/api/oauth/token') {
      spent.push(formField(request, 'refresh_token'));
      return nextToken();
    }
    if (request.path === '/api/oauth/revoke') {
      revoked.push(formField(request, 'token'));
      return { status: 204, body: '' };
    }
    return officialMe;
  };

  // The reply arrives while the company server is active.
  const away = heldReply();
  nextToken = () => away.reply;
  const leaving = wired.account.refreshAccount();
  await settle();
  assert.deepEqual(spent, ['refresh-1']);
  assert.equal(store.switchInstance(company.id).ok, true);
  away.send(officialTokens(2, 0));
  await leaving;
  await settle();
  assert.deepEqual(wired.pinnedRequests, [], 'the company server must not receive any request');
  assert.notEqual(session.state.status, 'signedIn', 'the company account must not take over the official sign-in');
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.equal(session.state.status, 'signedIn');

  // The reply arrives after switching back: the spent token is not sent a second time.
  const back = heldReply();
  nextToken = () => back.reply;
  const first = wired.account.refreshAccount();
  await settle();
  assert.deepEqual(spent, ['refresh-1', 'refresh-2'], 'switching back continues with the rotated token');
  assert.equal(store.switchInstance(company.id).ok, true);
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  const second = wired.account.refreshAccount();
  await settle();
  back.send(officialTokens(3, 0));
  await first;
  await second;
  await settle();
  assert.equal(session.state.status, 'signedIn');
  nextToken = async () => officialTokens(4, 0);
  await wired.account.refreshAccount();
  assert.deepEqual(spent, ['refresh-1', 'refresh-2', 'refresh-3'], 'each refresh token is spent once');
  assert.deepEqual(revoked, []);
  assert.deepEqual(wired.pinnedRequests, []);
  assert.equal(session.state.status, 'signedIn');

  // Signed out while the reply was out, then switched away: the new token goes back to the official service alone.
  const late = heldReply();
  nextToken = () => late.reply;
  const unfinished = wired.account.refreshAccount();
  await settle();
  await session.signOut();
  assert.equal(store.switchInstance(company.id).ok, true);
  late.send(officialTokens(5));
  await unfinished;
  await settle();
  assert.deepEqual(revoked, ['refresh-4', 'refresh-5']);
  assert.deepEqual(wired.pinnedRequests, []);
});

test('a sign-in that returns after a server switch stays with the server it was for', async (t) => {
  const { wired, store, company, session } = await wiredWithCompany(t, 'yuyu-late-sign-in-');
  const officialRevoked = [];
  let nextToken = async () => officialTokens(1);
  wired.official = async (request) => {
    if (request.path === '/api/oauth/token') return nextToken();
    if (request.path === '/api/oauth/revoke') {
      officialRevoked.push(formField(request, 'token'));
      return { status: 204, body: '' };
    }
    return officialMe;
  };

  // Cancelled first, then switched away: the unused token goes back to the official service alone.
  const cancelled = heldReply();
  nextToken = () => cancelled.reply;
  const abandoned = session.completeSignIn(await openSignIn(session));
  await settle();
  assert.equal(session.cancel(), true);
  assert.equal(store.switchInstance(company.id).ok, true);
  cancelled.send(officialTokens(1));
  await abandoned;
  assert.deepEqual(officialRevoked, ['refresh-1']);
  assert.deepEqual(wired.pinnedRequests, []);
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.equal(session.state.status, 'signedOut');

  // Switched away without cancelling: the sign-in is there on the way back.
  const away = heldReply();
  nextToken = () => away.reply;
  const official = session.completeSignIn(await openSignIn(session));
  await settle();
  assert.equal(store.switchInstance(company.id).ok, true);
  away.send(officialTokens(2));
  await official;
  await settle();
  assert.deepEqual(wired.pinnedRequests, [], 'the company server must not receive any request');
  assert.notEqual(session.state.status, 'signedIn', 'the company account must not take over the official sign-in');
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.equal(session.state.status, 'signedIn');
  assert.equal(session.state.reading.account.id, 'user-1');
  assert.deepEqual(officialRevoked, ['refresh-1']);

  // The other way round: leaving a company server signs out there, so its late token is revoked there alone.
  assert.equal(store.switchInstance(company.id).ok, true);
  wired.pinnedRequests.length = 0;
  wired.hostedRequests.length = 0;
  const companyReply = heldReply();
  const answer = wired.company;
  wired.company = (request) => (request.path === '/api/oauth/token' ? companyReply.reply : answer(request));
  const atCompany = session.completeSignIn(await openSignIn(session));
  await settle();
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  companyReply.send({ status: 200, body: JSON.stringify({ access_token: 'company-late', expires_in: 900 }) });
  await atCompany;
  await settle();
  assert.deepEqual(wired.hostedRequests, [], 'the official service must not receive any request');
  assert.deepEqual(
    wired.pinnedRequests.map((request) => [request.origin, request.path, formField(request, 'token')]),
    [
      [COMPANY_A_ORIGIN, '/api/v1/instance', null],
      [COMPANY_A_ORIGIN, '/api/oauth/token', null],
      [COMPANY_A_ORIGIN, '/api/oauth/revoke', 'company-late'],
    ],
  );
  assert.equal(session.state.status, 'signedIn');
  assert.equal(session.state.reading.account.id, 'user-1');
});

test('a sign-in is settled by the server it began at, whichever is in use when the answer comes', async (t) => {
  const { wired, store, company, session } = await wiredWithCompany(t, 'yuyu-answers-');
  wired.official = async (request) => (request.path === '/api/v1/me' ? officialMe : officialTokens(1));
  const named = (answer, origin) => answer.replace(/iss=.*/, `iss=${encodeURIComponent(origin)}`);
  const exchanges = () => [...wired.hostedRequests, ...wired.pinnedRequests]
    .filter(({ path }) => path === '/api/oauth/token').map(({ origin }) => origin);
  const switchTo = async (id) => {
    assert.equal(store.switchInstance(id).ok, true);
    await settle();
  };

  const official = await openSignIn(session);
  assert.match(official, /iss=https%3A%2F%2Fcode\.anzhiyu\.com$/);
  await switchTo(company.id);
  assert.equal(await session.completeSignIn(named(official, COMPANY_A_ORIGIN)), false);
  assert.equal(await session.completeSignIn(official), false);
  await switchTo(kit.OFFICIAL_INSTANCE_ID);
  assert.equal(session.state.status, 'signingIn');
  assert.equal(await session.completeSignIn(named(official, COMPANY_A_ORIGIN)), true);
  assert.deepEqual([session.state.status, session.state.error], ['signedOut', 'wrong_server']);
  assert.equal(await session.completeSignIn(official), false);
  assert.deepEqual(wired.logged, ['A sign-in came back from another server']);

  // Leaving a company server ends what began there.
  await switchTo(company.id);
  const atCompany = await openSignIn(session);
  await switchTo(kit.OFFICIAL_INSTANCE_ID);
  assert.equal(await session.completeSignIn(named(atCompany, kit.ACCOUNT_ORIGIN)), false);
  assert.equal(await session.completeSignIn(atCompany), false);
  await switchTo(company.id);
  assert.equal(await session.completeSignIn(atCompany), false);
  assert.deepEqual(exchanges(), []);

  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  assert.equal(session.state.status, 'signedIn');
  await switchTo(kit.OFFICIAL_INSTANCE_ID);
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  assert.equal(session.state.status, 'signedIn');
  assert.equal(exchanges().length, 2);
  assert.equal(wired.logged.length, 1);
});

test('a relay update during device revocation preserves the pending removal across restart', async t => {
  const { wired, dir, store, company, session, probe } = await wiredWithCompany(t, 'yuyu-remove-policy-');
  const server = renewingServer(wired);
  assert.equal(store.switchInstance(company.id).ok, true);
  let opened = '';
  await session.signIn(clientInfo, async url => { opened = url; });
  assert.equal(await session.completeSignIn(server.browse(opened)), true);
  const check = heldReply();
  wired.probeQueue.push(() => check.reply);
  const checking = store.recheckActiveCompanyServer();
  const late = heldReply();
  const companyRequest = wired.company;
  wired.company = () => late.reply;
  const signed = session.service.signer().catch(error => error.code);
  await settle();
  wired.company = companyRequest;
  const relay = 'https://new.corp.example';
  const discovery = kit.parseInstanceDiscovery(discoveryBody(COMPANY_A_ORIGIN, COMPANY_A_ID, {
    policy: { version: 2, allowedRelayOrigins: [relay] },
  }), COMPANY_A_ORIGIN).document;
  const saved = () => JSON.parse(wired.prefs.get('registryJson'));
  let answer;
  store.onServerLeaving = async () => {
    late.send({ status: 200, body: discoveryBody(COMPANY_A_ORIGIN, COMPANY_A_ID, {
      policy: { version: 2, allowedRelayOrigins: [relay] },
    }) });
    answer = await signed;
    check.send({ ...probe, discovery });
    await checking;
  };
  store.onServerRemoved = async () => { throw new Error('locked'); };
  assert.equal(await store.removeCompanyServer(company.id), true);
  assert.deepEqual(saved().pendingRemovals, [company.id]);
  assert.equal(answer.instanceId, COMPANY_A_ID, 'the device can still check its revocation receipt');
  const again = restart(wired, dir);
  assert.equal(again.switchInstance(company.id).ok, false);
  const cleared = [];
  again.onServerRemoved = async scope => { cleared.push(scope); };
  await again.retryRemovals();
  assert.deepEqual(cleared, [company.id]);
});

test('relay changes on the active server cannot undo removal of a different installation', async t => {
  const { wired, store, company, session, dir } = await wiredWithCompany(t, 'yuyu-remove-other-');
  const probe = await companyProbe(dir, 'unrelated', COMPANY_B_ORIGIN, COMPANY_B_ID);
  const other = await addCompany(wired, store, probe, COMPANY_B_ORIGIN);
  const server = renewingServer(wired);
  assert.equal(store.switchInstance(company.id).ok, true);
  const relay = 'https://removed.example';
  server.says = { policy: { version: 1, allowedRelayOrigins: [relay] } };
  let opened = '';
  await session.signIn(clientInfo, async url => { opened = url; });
  assert.equal(await session.completeSignIn(server.browse(opened)), true);
  assert.ok(wired.gates.ownRelay(relay));
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const flush = store.prefs.flush;
  store.prefs.flush = async () => {
    store.prefs.flush = flush;
    entered.resolve();
    await resume.promise;
  };
  const removing = store.removeCompanyServer(other.id);
  await entered.promise;
  server.says = { policy: { version: 1, allowedRelayOrigins: [] } };
  await session.service.signer();
  assert.equal(wired.gates.ownRelay(relay), false);
  resume.resolve();
  assert.equal(await removing, true);
  const disk = wired.prefs.get('registryJson');
  assert.ok(!disk.includes(COMPANY_B_ORIGIN));
  assert.ok(!disk.includes(relay));
});

test('account discovery and manual rechecks order relay lists by request, even when the list is empty', async t => {
  const { wired, store, company, session, probe } = await wiredWithCompany(t, 'yuyu-ordered-relays-');
  const server = renewingServer(wired);
  const a = 'https://a.corp.example';
  const b = 'https://b.corp.example';
  const list = (...origins) => ({ policy: { version: 1, allowedRelayOrigins: origins } });
  const answer = (...origins) => discoveryBody(COMPANY_A_ORIGIN, COMPANY_A_ID, list(...origins));
  const checkResult = (...origins) => ({
    ...probe, discovery: kit.parseInstanceDiscovery(answer(...origins), COMPANY_A_ORIGIN).document,
  });
  server.says = list(a, b);
  assert.equal(store.switchInstance(company.id).ok, true);
  let opened = '';
  await session.signIn(clientInfo, async url => { opened = url; });
  assert.equal(await session.completeSignIn(server.browse(opened)), true);
  const companyRequest = wired.company;
  for (const allowed of [[a], [], []]) {
    const early = heldReply();
    wired.company = () => early.reply;
    const signing = session.service.signer();
    await settle();
    wired.company = companyRequest;
    wired.probeQueue.push(() => checkResult(...allowed));
    await store.recheckActiveCompanyServer();
    assert.equal(wired.gates.ownRelay(b), false);
    early.send({ status: 200, body: answer(a, b) });
    await signing;
    assert.equal(wired.gates.ownRelay(b), false);
    assert.equal(wired.gates.ownRelay(a), allowed.includes(a));
  }
  // An earlier answer landing first must not invalidate the newer check in flight.
  const first = heldReply();
  wired.company = () => first.reply;
  const signing = session.service.signer();
  await settle();
  wired.company = companyRequest;
  const second = heldReply();
  wired.probeQueue.push(() => second.reply);
  const checking = store.recheckActiveCompanyServer();
  first.send({ status: 200, body: answer(b) });
  await signing;
  assert.equal(wired.gates.ownRelay(b), true);
  second.send(checkResult(a));
  await checking;
  assert.equal(wired.gates.ownRelay(b), false);
  assert.equal(wired.gates.ownRelay(a), true);
});

test('certificate confirmation participates in the same request order as account discovery', async t => {
  const { wired, store, company, session, probe } = await wiredWithCompany(t, 'yuyu-cert-relays-');
  const server = renewingServer(wired);
  const a = 'https://a.corp.example';
  const b = 'https://b.corp.example';
  const list = (...origins) => ({ policy: { version: 1, allowedRelayOrigins: origins } });
  const body = (...origins) => discoveryBody(COMPANY_A_ORIGIN, COMPANY_A_ID, list(...origins));
  const check = (...origins) => {
    wired.probeQueue.push(() => ({ ...probe, discovery: kit.parseInstanceDiscovery(body(...origins), COMPANY_A_ORIGIN).document }));
    return store.probeCompanyServer(COMPANY_A_ORIGIN);
  };
  server.says = list(a, b);
  assert.equal(store.switchInstance(company.id).ok, true);
  let opened = '';
  await session.signIn(clientInfo, async url => { opened = url; });
  assert.equal(await session.completeSignIn(server.browse(opened)), true);
  const pending = await check(a, b);
  server.says = list(a);
  await session.service.signer();
  assert.equal(wired.gates.ownRelay(b), false);
  store.acknowledgeUnchangedCertificate(pending);
  assert.equal(wired.gates.ownRelay(b), false);

  const late = heldReply();
  const companyRequest = wired.company;
  wired.company = () => late.reply;
  const signing = session.service.signer();
  await settle();
  wired.company = companyRequest;
  assert.ok(store.acknowledgeUnchangedCertificate(await check()));
  late.send({ status: 200, body: body(a, b) });
  await signing;
  assert.equal(wired.gates.ownRelay(a), false);
  assert.equal(wired.gates.ownRelay(b), false);

  const earlier = await check(a, b);
  server.says = list(a);
  await session.service.signer();
  store.confirmAndSelectCompanyServer(earlier, probe.certificate.fingerprintSha256);
  assert.equal(wired.gates.ownRelay(b), false);
});

test('company relay decisions have a distinct explanation in both languages', () => {
  assert.equal(yuyuInstanceCopy('zh-CN').ownRelayDenied, '公司没有允许这个中继。');
  assert.equal(yuyuInstanceCopy('en').ownRelayDenied, 'Your company hasn’t allowed this relay.');
});

for (const source of ['recheck', 'account', 'certificate check']) {
  test('an omitted policy withdraws previously permitted relays during ' + source, async t => {
    const { wired, store, company, session, probe } = await wiredWithCompany(t, 'yuyu-withdrawn-policy-');
    const server = renewingServer(wired);
    const origin = 'https://own.corp.example';
    const permitted = { policy: { version: 2, allowedRelayOrigins: [origin] } };
    server.says = permitted;
    assert.ok(store.switchInstance(company.id).ok);
    let opened = '';
    await session.signIn(clientInfo, async url => { opened = url; });
    assert.ok(await session.completeSignIn(server.browse(opened)));
    const access = wired.relays.companyRelays;
    const closed = [];
    const dialer = { dialRelay: async url => ({
      close() { closed.push(url); }, onClose() {}, onFrame() {}, async send() {},
    }) };
    await access.dial(dialer, origin, 'before');
    const late = heldReply();
    wired.probeQueue.push(() => late.reply);
    const earlier = store.recheckActiveCompanyServer();
    await settle();
    if (source === 'recheck') {
      wired.probeQueue.push(() => probe);
      await store.recheckActiveCompanyServer();
    } else if (source === 'certificate check') {
      wired.probeQueue.push(() => probe);
      const answer = await store.probeCompanyServer(COMPANY_A_ORIGIN);
      assert.equal(answer.trust.changeStatus, 'unchanged');
      assert.ok(answer.policy.policyBlocked);
    } else {
      server.says = {};
      await session.service.signer();
    }
    assert.deepEqual(closed, [origin]);
    assert.equal(wired.gates.ownRelay(origin), false);
    assert.equal(store.activeInstance().policy.policyVersion, 2);
    await assert.rejects(access.dial(dialer, origin, 'after'));
    late.send({ ...probe, discovery: kit.parseInstanceDiscovery(
      discoveryBody(COMPANY_A_ORIGIN, COMPANY_A_ID, permitted), COMPANY_A_ORIGIN).document });
    await earlier;
    assert.equal(access.allows(origin), false);
    if (source === 'certificate check') {
      // The preview may withdraw a relay but cannot grant it before confirmation.
      wired.probeQueue.push(() => ({ ...probe, discovery: kit.parseInstanceDiscovery(
        discoveryBody(COMPANY_A_ORIGIN, COMPANY_A_ID, permitted), COMPANY_A_ORIGIN).document }));
      const renewed = await store.probeCompanyServer(COMPANY_A_ORIGIN);
      assert.equal(access.allows(origin), false);
      assert.equal(store.acknowledgeUnchangedCertificate(renewed), true);
      assert.equal(access.allows(origin), true);
    }
    server.says = permitted;
    await session.service.signer();
    assert.equal(access.allows(origin), true);
    assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
    assert.equal(wired.gates.ownRelay(origin), true);
  });
}

test('company relay policy precedes the first signed-in reconnect and takes back only withdrawn sockets', async (t) => {
  const { wired, store, company, session, probe } = await wiredWithCompany(t, 'yuyu-relay-rules-');
  const server = renewingServer(wired);
  const a = 'https://a.corp.example';
  const b = 'https://b.corp.example';
  assert.equal(wired.relays.companyRelays, undefined);
  assert.equal(store.switchInstance(company.id).ok, true);
  const readings = [];
  wired.account.observeAccountState(state => {
    if (state.status === 'signedIn') readings.push([wired.gates.ownRelay(a), wired.gates.ownRelay(b)]);
  });
  const list = (...origins) => ({ policy: { version: 1, allowedRelayOrigins: origins } });
  server.says = list(a, b);
  const closed = [];
  const dialer = { dialRelay: async origin => ({
    close() { closed.push(origin); }, onClose() {}, onFrame() {}, async send() {},
  }) };
  const access = wired.relays.companyRelays;
  const previous = 'https://old.corp.example';
  await access.dial(dialer, previous, 'old');
  let opened = '';
  await session.signIn(clientInfo, async url => { opened = url; });
  assert.equal(await session.completeSignIn(server.browse(opened)), true);
  assert.deepEqual(readings[0], [true, true]);
  assert.deepEqual(closed.splice(0), [previous]);
  await access.dial(dialer, a, 'a');
  await access.dial(dialer, b, 'b');
  const recheck = heldReply();
  wired.probeQueue.push(() => recheck.reply);
  const oldProbe = store.recheckActiveCompanyServer();
  const late = heldReply();
  const companyRequest = wired.company;
  wired.company = () => late.reply;
  const before = session.service.signer();
  await settle();
  wired.company = companyRequest;
  server.says = list(a);
  await session.service.signer();
  assert.deepEqual(closed, [b]);
  late.send({ status: 200, body: discoveryBody(COMPANY_A_ORIGIN, COMPANY_A_ID, list(a, b)) });
  await before;
  recheck.send({ ...probe, discovery: kit.parseInstanceDiscovery(
    discoveryBody(COMPANY_A_ORIGIN, COMPANY_A_ID, list(a, b)), COMPANY_A_ORIGIN).document });
  await oldProbe;
  assert.equal(wired.gates.ownRelay(b), false);
  server.says = {};
  await session.service.signer();
  assert.deepEqual(closed, [b, a]);
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.equal(wired.relays.companyRelays, undefined);
  assert.equal(wired.gates.ownRelay(b), true);
  assert.equal(store.switchInstance(company.id).ok, true);
  await assert.rejects(access.dial(dialer, a, 'stale'));
});

test('a company sign-in that is renewed keeps to its server and leaves no secret behind', async (t) => {
  const { dir, wired, store, company, session } = await wiredWithCompany(t, 'yuyu-renewed-');
  const server = renewingServer(wired);
  const secrets = () => [...wired.assets].filter(([alias]) => /-(session|sign-in)-/.test(alias));
  const kept = () => JSON.parse(Buffer.from(secrets()[0][1]).toString('utf8'));
  const signIn = async () => {
    let opened = '';
    await session.signIn(clientInfo, async (url) => { opened = url; });
    assert.deepEqual(secrets().map(([alias]) => alias), [`yuyu-inst-sign-in-${company.id}`]);
    assert.equal(await session.completeSignIn(server.browse(opened)), true);
    await settle();
    assert.equal(session.state.status, 'signedIn');
    assert.deepEqual(secrets().map(([alias]) => alias), [`yuyu-inst-session-${company.id}`]);
  };
  const assertGone = async (what) => {
    await settle();
    assert.deepEqual(secrets(), [], what);
    assert.equal(server.sessions.at(-1).over, 'signed_out', what);
    assert.equal(wired.timers.size, 0, what);
  };

  assert.equal(store.switchInstance(company.id).ok, true);
  await signIn();
  const first = kept().refreshToken;
  wired.laterMs += 13 * MINUTE;
  session.setForeground(true);
  await settle();
  assert.equal(server.renewals().length, 1);
  assert.notEqual(kept().refreshToken, first);
  assert.equal(wired.suspendDelays, 0);

  // A renewal that fails by itself says nothing yet: the access it had still counts.
  wired.laterMs += 13 * MINUTE;
  const answer = wired.company;
  wired.company = async () => { throw new Error('connect ETIMEDOUT'); };
  session.wake();
  await settle();
  assert.equal(store.serverReachability, 'reachable');
  wired.company = async () => reply(503, { error: 'server_error' });
  session.wake();
  await settle();
  assert.equal(store.serverReachability, 'reachable');
  assert.deepEqual(wired.logged, [`Company sign-in renewal: 503 server_error, request ${REQUEST_ID}`]);
  assert.deepEqual([session.state.status, session.state.accessTrouble], ['signedIn', '']);
  wired.company = answer;
  session.wake();
  await settle();
  assert.equal(server.renewals().length, 2);

  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  await assertGone('switched to the official service');
  assert.equal(store.switchInstance(company.id).ok, true);
  await signIn();
  assert.equal(await session.signOut(), true);
  await assertGone('signed out');
  await signIn();
  assert.equal(await store.removeCompanyServer(company.id), true);
  await assertGone('removed the server');

  assert.deepEqual(wired.hostedRequests, [], 'the official service must not receive any request');
  const elsewhere = [...wired.prefs.values(), ...wired.logged].join() +
    fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((file) => file.isFile())
      .map((file) => fs.readFileSync(join(file.parentPath, file.name), 'utf8')).join();
  assert.doesNotMatch(elsewhere, /yc[ar]_/);
});

test('a changed certificate holds up a renewed sign-in, which goes on once the certificate is confirmed', async (t) => {
  const { wired, store, company, probe, session } = await wiredWithCompany(t, 'yuyu-renewed-cert-');
  const server = renewingServer(wired);
  assert.equal(store.switchInstance(company.id).ok, true);
  let opened = '';
  await session.signIn(clientInfo, async (url) => { opened = url; });
  assert.equal(await session.completeSignIn(server.browse(opened)), true);
  wired.laterMs += 20 * MINUTE;

  const answer = wired.company;
  wired.company = async () => { throw new wired.PinnedCertificateError('certificate_changed', null); };
  session.setForeground(true);
  await settle();
  assert.notEqual(store.certAlert, null);
  assert.deepEqual([session.state.status, session.state.accessTrouble], ['signedIn', 'certificate_changed']);
  wired.company = answer;
  wired.pinnedRequests.length = 0;
  await wired.account.refreshAccount();
  assert.deepEqual(wired.pinnedRequests, [], 'nothing may be sent before the certificate is confirmed');

  wired.probeQueue.push(() => probe);
  assert.equal(store.acknowledgeUnchangedCertificate(await store.probeCompanyServer(COMPANY_A_ORIGIN)), true);
  await settle();
  assert.deepEqual([session.state.status, session.state.accessTrouble], ['signedIn', '']);
  assert.equal(server.sessions.length, 1);
});

/** Starts the app again over the same stored data. */
function restart(wired, dir, managed = null) {
  const store = new wired.InstanceStore();
  store.initialize({ preferencesDir: dir }, dir, managed);
  return store;
}

/** The teams of the app: what pages are told of them, and what the device keeps. */
function wireTeams(wired, store, parts = {}, { files, safe } = { files: new MemoryFiles(), safe: new MemorySafe() }, demo = false) {
  const told = new Map();
  const { initializeTeams, setTeamsInFront, TEAM_STATE_KEY, teamDesk, openTeam, showComputers, backToMyComputers } = load('state/TeamState.ets', {
    ...kit, ...wired.account, TEAM_INSTANCES: true, instanceStore: store,
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => performance.now() },
    AppTeamFiles: function () { return files; }, SystemTeamSafe: function () { return safe; },
    AppStorage: { setOrCreate: (key, value) => { told.set(key, value); } },
    hilog: { warn: (_domain, _tag, _format, line) => { wired.logged.push(line); } },
    setTimeout: (run, delayMs) => setTimeout(run, delayMs).unref(), clearTimeout, ...parts,
  });
  initializeTeams('/data', demo);
  setTeamsInFront(true);
  return {
    files, safe, told, desk: teamDesk(), teamDesk, setTeamsInFront, openTeam, showComputers, backToMyComputers,
    /** Every team as `server name connection`, with a star when the server is in use. */
    get list() {
      return (told.get(TEAM_STATE_KEY)?.servers ?? []).flatMap(({ serverId, isInUse, teams }) =>
        teams.map(({ name, connection }) => `${serverId}${isInUse ? '*' : ''} ${name} ${connection}`));
    },
  };
}

async function until(check) {
  for (let i = 0; !check(); i++) {
    assert.ok(i < 5000, `It never happened: ${check}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const aboutTeams = ({ path }) => path.startsWith('/api/v1/teams');

/** Somebody with a team on a company server, and somebody else with one on the official service, which is in use. */
async function wiredWithTeams(t, prefix) {
  const wiring = await wiredWithCompany(t, prefix);
  const { wired, store, company, session } = wiring;
  const teams = wireTeams(wired, store);
  const [payments, books] = await Promise.all([
    TeamWorld.start(person('林晓'), { instanceId: COMPANY_A_ID }), TeamWorld.start(person('何佳'), { mode: 'hosted' }),
  ]);
  books.name = '读书会';
  const keyOf = (world) => Buffer.from(world.receiptKey).toString('base64');
  const server = renewingServer(wired);
  server.accountId = payments.owner.id;
  server.says = { receiptPk: keyOf(payments) };
  server.answer = (request) => aboutTeams(request) ? payments.sender(payments.owner)(request) : null;
  wired.official = async (request) => {
    if (aboutTeams(request)) return books.sender(books.owner)(request);
    if (request.path === kit.INSTANCE_DISCOVERY_PATH) {
      return { status: 200, body: discoveryBody(kit.ACCOUNT_ORIGIN, books.instanceId, {
        mode: 'hosted', egress: 'hosted', recovery: 'members-only', identityProviders: [{ type: 'email' }],
        receiptPk: keyOf(books),
      }) };
    }
    return request.path === '/api/v1/me'
      ? { status: 200, body: officialMe.body.replace('user-1', books.owner.id) } : officialTokens(1);
  };
  const signIn = async () => {
    let opened = '';
    await session.signIn(clientInfo, async (url) => { opened = url; });
    assert.equal(await session.completeSignIn(server.browse(opened)), true);
  };
  assert.equal(store.switchInstance(company.id).ok, true);
  await signIn();
  await until(() => teams.list[0] === `${company.id}* 支付组 online`);
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  await until(() => teams.list[0] === 'official* 读书会 online');
  return { ...wiring, teams, payments, books, signIn };
}

test('the teams of a server stay with it and with the sign-in to it', async (t) => {
  const { wired, store, company, session, teams, payments, books, signIn } = await wiredWithTeams(t, 'yuyu-teams-');
  await teams.desk.refresh();
  assert.equal(teams.list.length, 2);
  // Neither server heard of the other's team, or of anybody but its own account.
  const namesOther = (requests, { teamId }) => requests.some(({ path }) => path.includes(teamId));
  assert.ok(namesOther(wired.pinnedRequests, payments) && namesOther(wired.hostedRequests, books));
  assert.ok(!namesOther(wired.pinnedRequests, books) && !namesOther(wired.hostedRequests, payments));

  // Leaving the company server ended the sign-in there, and what was saved stays to read.
  assert.equal(store.switchInstance(company.id).ok, true);
  await until(() => teams.list[1] === `${company.id}* 支付组 signed-out`);
  assert.equal(teams.desk.state().servers[1].teams[0].content.people.length, 1);
  await signIn();
  await until(() => teams.list[1] === `${company.id}* 支付组 online`);
  await session.signOut();
  await until(() => teams.list[1] === `${company.id}* 支付组 signed-out`);
  await signIn();
  await until(() => teams.list[1] === `${company.id}* 支付组 online`);

  const kept = () => [teams.files.find('/record.json').length, teams.safe.keys.size];
  assert.deepEqual(kept(), [2, 2]);
  assert.equal(await store.removeCompanyServer(company.id), true);
  assert.deepEqual(kept(), [1, 1]);
  await until(() => teams.list.join() === 'official* 读书会 online');
  assert.deepEqual(wired.logged.filter((line) => line.startsWith('Teams')), []);
});

/** The same with the company server in use, where this phone was let into the team. */
async function wiredInTeam(t, prefix) {
  const wiring = await wiredWithTeams(t, prefix);
  const { store, company, teams, payments, signIn } = wiring;
  const { desk } = teams;
  const { computer, teamId } = payments;
  assert.equal(store.switchInstance(company.id).ok, true);
  await signIn();
  await until(() => teams.list[1] === `${company.id}* 支付组 online`);
  const team = () => desk.state().servers[1].teams[0];
  assert.equal(await desk.ask(teamId), null);
  const { requestId } = team().asking;
  await payments.check(requestId, computer);
  await desk.checkRequest(teamId);
  await desk.pick(teamId, computer.id);
  await desk.answer(teamId, requestId, true);
  await payments.approve(requestId, computer, 2);
  await desk.checkRequest(teamId);
  const id = team().deviceId;
  assert.equal(team().approval, 'approved');
  const isIn = () => payments.team.state.devices.get(hexOf(id)).revoked === false;
  return { ...wiring, isIn };
}

/** Which server pages show as being removed, and how many servers there are. */
function goingAndLeft({ stored }) {
  const { instances, leavingId } = stored.get('yuyu_instance_state');
  return [leavingId, instances.length];
}

test('this phone leaves the teams of a server before that is removed and the sign-in ends', async (t) => {
  const { wired, store, company, teams, isIn } = await wiredInTeam(t, 'yuyu-teams-leave-');
  wired.pinnedRequests.length = 0;
  const removing = store.removeCompanyServer(company.id);
  assert.deepEqual(goingAndLeft(wired), [company.id, 2]);
  assert.equal(await removing, true);
  assert.deepEqual([goingAndLeft(wired), isIn()], [['', 1], false]);
  const paths = wired.pinnedRequests.map(({ path }) => path);
  const [left, signedOut] = [/\/chain$/, /\/oauth\/revoke$/].map((of) => paths.findIndex((path) => of.test(path)));
  assert.ok(left >= 0 && signedOut > left, paths.join());
  assert.deepEqual([teams.files.find('/record.json').length, teams.safe.keys.size], [1, 1]);
  await until(() => teams.list.join() === 'official* 读书会 online');
});

test('a server that may not be used any more by then is asked for nothing and stays', async (t) => {
  const { wired, store, company, isIn } = await wiredInTeam(t, 'yuyu-teams-locked-');
  const removing = store.removeCompanyServer(company.id);
  store.managedCorrupted = true;
  assert.equal(await removing, false);
  assert.deepEqual([goingAndLeft(wired), isIn()], [['', 2], true]);
  // Nobody is asked where it is clear from the start.
  wired.pinnedRequests.length = 0;
  assert.equal(await store.removeCompanyServer(company.id), false);
  assert.deepEqual(wired.pinnedRequests, []);
});

test('this phone leaves no team for a server that stays, or for one that is not in use', async (t) => {
  const { store, company } = await wiredWithTeams(t, 'yuyu-teams-stay-');
  const left = [];
  store.onServerLeaving = async (scope) => { left.push(scope); };
  assert.equal(store.switchInstance(company.id).ok, true);
  assert.equal(store.registry.setManagedLock(COMPANY_A_ID), true);
  assert.equal(await store.removeCompanyServer(company.id), false);
  assert.equal(store.registry.setManagedLock(null), true);
  store.managedCorrupted = true;
  assert.equal(await store.removeCompanyServer(company.id), false);
  store.managedCorrupted = false;
  assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.equal(await store.removeCompanyServer(company.id), true);
  assert.deepEqual(left, []);
});

test('removing a server that is not in use takes its teams off the list', async (t) => {
  const { wired, store, company, teams } = await wiredWithTeams(t, 'yuyu-teams-other-');
  wired.pinnedRequests.length = 0;
  assert.equal(await store.removeCompanyServer(company.id), true);
  assert.deepEqual([teams.files.find('/record.json').length, teams.safe.keys.size], [1, 1]);
  assert.deepEqual(wired.pinnedRequests, []);
  await until(() => teams.list.join() === 'official* 读书会 online');
});

test('a removed server is retried at startup without touching the personal account or saved code', async (t) => {
  const { wired, dir, store, company, teams } = await wiredWithTeams(t, 'yuyu-remove-start-');
  const scope = kit.storageScopeKeyForInstance(company);
  const code = join(dir, 'instances', scope, 'checkout', 'main.ts');
  fs.mkdirSync(dirname(code), { recursive: true });
  fs.writeFileSync(code, 'keep');
  const saved = () => JSON.parse(wired.prefs.get('registryJson'));
  teams.safe.isLocked = true;
  assert.equal(await store.removeCompanyServer(company.id), true);
  assert.deepEqual(saved().instances.map((item) => item.id), [kit.OFFICIAL_INSTANCE_ID]);
  assert.deepEqual(saved().pendingRemovals, [scope]);
  assert.equal(teams.safe.keys.size, 2);
  teams.safe.isLocked = false;
  wireTeams(wired, restart(wired, dir), {}, teams, true);
  await settle();
  assert.deepEqual(saved().pendingRemovals, [scope]);
  assert.equal(teams.safe.keys.size, 2);
  const again = restart(wired, dir);
  wireTeams(wired, again, {}, teams);
  await until(() => !saved().pendingRemovals?.length);
  assert.deepEqual([teams.safe.keys.size, teams.files.find('/record.json').length], [1, 1]);
  const personal = Buffer.from(kit.OFFICIAL_INSTANCE_ID).toString('hex');
  assert.equal(teams.files.find('/record.json')[0].startsWith(`teams/${personal}/`), true);
  assert.equal(fs.readFileSync(code, 'utf8'), 'keep');
});

test('re-adding a server waits for its cleanup and cannot reopen it after a failed attempt', async (t) => {
  const { wired, store, company, teams, probe } = await wiredWithTeams(t, 'yuyu-remove-again-');
  const scope = kit.storageScopeKeyForInstance(company);
  const probeAgain = async () => {
    wired.probeQueue.push(() => probe);
    return store.probeCompanyServer(COMPANY_A_ORIGIN);
  };
  const previous = await probeAgain();
  const confirm = (outcome) => store.confirmAndSelectCompanyServer(outcome, probe.certificate.fingerprintSha256);
  const paused = heldReply();
  let waiting = false;
  teams.files.waits = (step) => {
    if (!step.startsWith('remove ')) return null;
    waiting = true;
    return paused.reply;
  };
  const removing = store.removeCompanyServer(company.id);
  await until(() => waiting);
  assert.equal(confirm(previous).ok, false);
  assert.deepEqual(JSON.parse(wired.prefs.get('registryJson')).pendingRemovals, [scope]);
  teams.files.fails = (step) => step.startsWith('remove ');
  paused.send();
  await removing;
  const blocked = await probeAgain();
  assert.equal(blocked.ok && confirm(blocked).ok, false);
  assert.equal(store.activeInstance().id, kit.OFFICIAL_INSTANCE_ID);
  teams.files.fails = () => false;
  await addCompany(wired, store, probe, COMPANY_A_ORIGIN);
  assert.equal(teams.files.find('/record.json').length, 1);
  assert.deepEqual(JSON.parse(wired.prefs.get('registryJson')).pendingRemovals ?? [], []);
});

test('a cold preferences miss cannot replace a pending removal with an empty registry', async t => {
  const { wired, dir, store, company } = await wiredWithCompany(t, 'yuyu-cold-miss-');
  store.onServerRemoved = async () => { throw new Error('locked'); };
  assert.equal(await store.removeCompanyServer(company.id), true);
  const saved = wired.prefs.get('registryJson');
  fs.writeFileSync(join(dir, 'yuyu-instances'),
    '<preferences version="1.0"><string key="registryJson">' + saved + '</string></preferences>');
  wired.missingRegistry = true;
  const again = restart(wired, dir);
  assert.equal(again.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false);
  assert.equal(wired.prefs.get('registryJson'), saved);
  wired.missingRegistry = false;
  assert.equal(again.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.deepEqual(JSON.parse(wired.prefs.get('registryJson')).pendingRemovals, [company.id]);
  const cleared = [];
  again.onServerRemoved = async scope => { cleared.push(scope); };
  await again.retryRemovals();
  assert.deepEqual(cleared, [company.id]);
});

test('only an empty store or the legacy choice can start without a registry, including after retry', t => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'yuyu-first-choice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wired = createWiredInstances();
  wired.prefsUnreadable = true;
  const fresh = restart(wired, dir);
  wired.prefsUnreadable = false;
  assert.equal(fresh.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  wired.prefs.clear();
  const path = join(dir, 'yuyu-instances');
  fs.writeFileSync(path, '<?xml version="1.0" encoding="UTF-8"?>\n<preferences version="1.0"/>');
  assert.equal(restart(wired, dir).isOnboardingPending(), true);
  wired.prefs.set('serverChosen', true);
  fs.writeFileSync(path, '<preferences version="1.0"><boolean key="serverChosen" value="true"/></preferences>');
  assert.equal(restart(wired, dir).isOnboardingPending(), false);
  fs.writeFileSync(path + '.bak', 'unreadable');
  assert.equal(restart(wired, dir).switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false);
  assert.equal(wired.prefs.has('registryJson'), false);
});

test('a failed registry flush does not discard a server or start deleting its files', async (t) => {
  const { wired, dir, store, company } = await wiredWithCompany(t, 'yuyu-remove-flush-');
  assert.equal(store.switchInstance(company.id).ok, true);
  let leaves = 0;
  store.onServerLeaving = async () => { leaves++; };
  let purges = 0;
  store.onServerRemoved = async () => { purges++; };
  store.prefs.flush = async () => { throw new Error('no space'); };
  assert.equal(await store.removeCompanyServer(company.id), false);
  assert.equal(leaves, 0);
  assert.equal(store.activeInstance().id, company.id);
  assert.equal(purges, 0);
  assert.equal(store.listInstances().length, 2);
  assert.equal(restart(wired, dir).listInstances().length, 2);
});

test('a persisted removal cannot be undone by a switch during revocation or a failed final flush', async (t) => {
  const { wired, dir, store, company } = await wiredWithCompany(t, 'yuyu-remove-final-');
  assert.equal(store.switchInstance(company.id).ok, true);
  const saved = () => JSON.parse(wired.prefs.get('registryJson'));
  const during = [];
  const flush = store.prefs.flush;
  store.prefs.flush = async () => {
    during.push(store.switchInstance(company.id).ok);
    await flush();
  };
  store.onServerLeaving = async () => {
    during.push(store.activeInstance().id, saved().pendingRemovals, store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok);
  };
  store.onServerRemoved = async () => { store.prefs.flush = async () => { throw new Error('no space'); }; };
  assert.equal(await store.removeCompanyServer(company.id), true);
  assert.deepEqual(during, [false, company.id, [company.id], false]);
  assert.deepEqual(saved().pendingRemovals, [company.id]);
  const again = restart(wired, dir);
  const cleared = [];
  again.onServerRemoved = async (scope) => { cleared.push(scope); };
  await again.retryRemovals();
  assert.deepEqual(cleared, [company.id]);
  assert.deepEqual(saved().pendingRemovals ?? [], []);
});

test('a cold start cannot overwrite an unreadable removal list and retries it once readable', async (t) => {
  const { wired, dir, store, company, probe } = await wiredWithCompany(t, 'yuyu-remove-read-');
  wired.probeQueue.push(() => probe);
  const stale = await store.probeCompanyServer(COMPANY_A_ORIGIN);
  store.onServerRemoved = async () => { throw new Error('busy'); };
  assert.equal(await store.removeCompanyServer(company.id), true);
  const saved = wired.prefs.get('registryJson');
  assert.deepEqual(JSON.parse(saved).pendingRemovals, [company.id]);
  for (const raw of [saved.slice(0, -2), false, JSON.stringify({ ...JSON.parse(saved), pendingRemovals: {} }),
    JSON.stringify({ ...JSON.parse(saved), pendingRemovals: [company.id, 123] })]) {
    wired.prefs.set('registryJson', raw);
    const damaged = restart(wired, dir);
    damaged.markServerChosen();
    assert.equal(damaged.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false);
    assert.equal(damaged.confirmAndSelectCompanyServer(stale, probe.certificate.fingerprintSha256).ok, false);
    assert.equal((await damaged.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'cleanup_pending');
    await damaged.retryRemovals();
    assert.equal(wired.prefs.get('registryJson'), raw);
  }
  wired.prefs.set('registryJson', saved);
  wired.prefsUnreadable = true;
  const again = restart(wired, dir);
  assert.equal(again.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false);
  wired.prefsUnreadable = false;
  const cleared = [];
  let locked = true;
  again.onServerRemoved = async (scope) => {
    cleared.push(scope);
    if (locked) throw new Error('busy');
  };
  assert.equal(again.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.deepEqual(JSON.parse(wired.prefs.get('registryJson')).pendingRemovals, [company.id]);
  assert.equal(again.confirmAndSelectCompanyServer(stale, probe.certificate.fingerprintSha256).ok, false);
  wired.probeQueue.push(() => probe);
  assert.equal((await again.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'cleanup_pending');
  locked = false;
  assert.equal((await addCompany(wired, again, probe, COMPANY_A_ORIGIN)).id, company.id);
  assert.deepEqual(cleared, [company.id, company.id]);
});

test('removing one installation clears all its addresses before reuse while keeping code and other accounts', async (t) => {
  const { wired, dir, store, company, probe } = await wiredWithCompany(t, 'yuyu-remove-moved-');
  const movedOrigin = 'https://moved.shanque.example';
  const movedProbe = await companyProbe(dir, 'moved', movedOrigin, COMPANY_A_ID);
  const moved = await addCompany(wired, store, movedProbe, movedOrigin);
  const otherProbe = await companyProbe(dir, 'unrelated', COMPANY_B_ORIGIN, COMPANY_B_ID);
  const other = await addCompany(wired, store, otherProbe, COMPANY_B_ORIGIN);
  const current = restart(wired, dir);
  assert.equal(current.switchInstance(company.id).ok, true);
  const leaving = [];
  const removed = [];
  current.onServerLeaving = async (scope) => { leaving.push(scope); };
  current.onServerRemoved = async (scope) => {
    removed.push(scope);
    if (scope === company.id) throw new Error('still busy');
  };
  const folder = (id) => join(dir, 'instances', id);
  for (const id of [company.id, moved.id, other.id]) {
    fs.mkdirSync(join(folder(id), 'checkout'), { recursive: true });
    fs.writeFileSync(join(folder(id), 'checkout', 'main.ts'), id);
    fs.writeFileSync(join(folder(id), 'account-v1.sealed.tmp'), id);
  }
  assert.equal(await current.removeCompanyServer(moved.id), true);
  assert.deepEqual([...leaving], [company.id]);
  assert.deepEqual(new Set(removed), new Set([company.id, moved.id]));
  assert.deepEqual(current.listInstances().map((item) => item.id), [kit.OFFICIAL_INSTANCE_ID, other.id]);
  assert.equal(current.activeInstance().id, kit.OFFICIAL_INSTANCE_ID);
  assert.deepEqual(JSON.parse(wired.prefs.get('registryJson')).pendingRemovals, [company.id]);
  for (const id of [company.id, moved.id, other.id]) {
    assert.equal(fs.readFileSync(join(folder(id), 'checkout', 'main.ts'), 'utf8'), id);
    assert.equal(fs.existsSync(join(folder(id), 'account-v1.sealed.tmp')), id === other.id);
  }
  const again = restart(wired, dir);
  let locked = true;
  again.onServerRemoved = async (scope) => {
    removed.push(scope);
    if (locked) throw new Error('still busy');
  };
  wired.probeQueue.push(() => movedProbe);
  assert.equal((await again.probeCompanyServer(movedOrigin)).error, 'cleanup_pending');
  locked = false;
  assert.equal((await addCompany(wired, again, probe, COMPANY_A_ORIGIN)).id, company.id);
  assert.deepEqual(removed.slice(2), [company.id, company.id]);
  assert.deepEqual(JSON.parse(wired.prefs.get('registryJson')).pendingRemovals ?? [], []);
});

test('unavailable offline shares keep the company pending until cleanup can finish', async t => {
  const { wired, dir, store, company } = await wiredWithCompany(t, 'yuyu-remove-shares-');
  store.onServerRemoved = async () => {};
  wired.purgeShares = async () => { throw new Error('unreadable'); };
  assert.equal(await store.removeCompanyServer(company.id), true);
  const saved = () => JSON.parse(wired.prefs.get('registryJson'));
  assert.deepEqual(saved().pendingRemovals, [company.id]);
  const again = restart(wired, dir);
  const cleared = [];
  wired.purgeShares = async scope => { cleared.push(scope); };
  again.onServerRemoved = async () => {};
  await again.retryRemovals();
  assert.deepEqual(cleared, [company.id]);
  assert.deepEqual(saved().pendingRemovals ?? [], []);
});

test('a failed company draft cleanup stays pending before the same installation can return', async t => {
  const { wired, dir, store, company, probe } = await wiredWithCompany(t, 'yuyu-remove-drafts-');
  const cleared = [];
  let locked = true;
  wired.purgeDrafts = async scope => {
    cleared.push(scope);
    if (locked) throw new Error('draft storage locked');
  };
  store.onServerRemoved = async () => {};
  assert.equal(await store.removeCompanyServer(company.id), true);
  assert.deepEqual(JSON.parse(wired.prefs.get('registryJson')).pendingRemovals, [company.id]);
  const again = restart(wired, dir);
  again.onServerRemoved = async () => {};
  wired.probeQueue.push(() => probe);
  assert.equal((await again.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'cleanup_pending');
  locked = false;
  assert.equal((await addCompany(wired, again, probe, COMPANY_A_ORIGIN)).id, company.id);
  assert.deepEqual(cleared, [company.id, company.id, company.id]);
});

test('a managed address protects its installation even when another address is removable by itself', async (t) => {
  const { wired, dir, store, company } = await wiredWithCompany(t, 'yuyu-remove-managed-');
  const origin = 'https://moved.shanque.example';
  const moved = await addCompany(wired, store, await companyProbe(dir, 'moved', origin, COMPANY_A_ID), origin);
  assert.equal(store.registry.setManagedLock(null, moved.origin), true);
  assert.equal(await store.removeCompanyServer(company.id), false);
  assert.equal(store.listInstances().length, 3);
});

test('a saved server hidden by policy and the personal service never authorize cleanup', async (t) => {
  const { wired, dir, company } = await wiredWithCompany(t, 'yuyu-remove-hidden-');
  const saved = JSON.parse(wired.prefs.get('registryJson'));
  saved.pendingRemovals = [company.id, kit.OFFICIAL_INSTANCE_ID, '../etc', kit.RECOVERY_INSTANCE_ID];
  wired.prefs.set('registryJson', JSON.stringify(saved));
  const store = restart(wired, dir, { kind: 'corrupted' });
  const cleared = [];
  store.onServerRemoved = async (scope) => { cleared.push(scope); };
  await store.retryRemovals();
  assert.deepEqual(cleared, []);
  assert.equal(store.listInstances().length, 2);
});

test('teams are open only on servers that may be used, and once the sign-in is known', async (t) => {
  const { wired, store, company, teams } = await wiredWithTeams(t, 'yuyu-teams-gate-');
  // While the company server is in use, its company may rule out personal use.
  assert.equal(store.switchInstance(company.id).ok, true);
  await until(() => teams.list.length === 2 && teams.list[1].startsWith(`${company.id}*`));
  store.managedPolicy = { disallowPersonalSpace: true };
  store.refreshPolicy();
  await until(() => teams.list.length === 1 && teams.list[0].startsWith(company.id));
  store.managedPolicy = null;
  store.refreshPolicy();
  await until(() => teams.list.length === 2);
  // The company's settings for this device cannot be read, so every server is closed.
  store.managedCorrupted = true;
  store.refreshPolicy();
  await until(() => teams.list.length === 0);

  store.managedCorrupted = false;
  store.refreshPolicy();
  const session = { state: { status: 'loading', reading: null, error: '' } };
  const starting = wireTeams(wired, store, { accountSession: session }, teams);
  await settle();
  assert.deepEqual(starting.desk.state().servers, []);
  session.state = { status: 'signedOut', reading: null, error: 'expired' };
  await starting.desk.follow();
  assert.equal(starting.desk.state().servers.length, 2);
});

test('a managed server lock hides cached teams of other company servers without changing the choice', async t => {
  const { wired, dir, store, company, teams, payments } = await wiredWithTeams(t, 'yuyu-teams-managed-');
  const probe = await companyProbe(dir, 'locked-b', COMPANY_B_ORIGIN, COMPANY_B_ID);
  const current = await addCompany(wired, store, probe, COMPANY_B_ORIGIN);
  const cached = () => teams.desk.state().servers.some(row =>
    row.serverId === company.id && row.teams.some(team => team.teamId === payments.teamId));
  assert.equal(cached(), true);
  const choices = [];
  teams.desk.choose = async (...pair) => { choices.push(pair); };
  assert.equal(store.registry.setManagedLock(current.id), true);
  store.refreshPolicy();
  assert.equal(cached(), false);
  assert.equal(teams.openTeam(company.id, payments.teamId), 'managed_locked');
  assert.deepEqual(choices, []);
  assert.equal(store.activeInstance().id, current.id);

  assert.equal(store.registry.setManagedLock(null), true);
  store.refreshPolicy();
  assert.equal(cached(), true);
  store.switchInstance = () => ({ ok: false, error: 'managed_locked' });
  assert.equal(teams.openTeam(company.id, payments.teamId), 'managed_locked');
  assert.deepEqual(choices, []);
  assert.equal(store.activeInstance().id, current.id);
});

test('a team opens on whatever server it is on, and the way back ends at the computers', async (t) => {
  const { store, company, teams, payments, books } = await wiredWithTeams(t, 'yuyu-teams-open-');
  const at = (server, team) => () =>
    store.activeInstance().id === server && teams.desk.state().openTeam === (team?.teamId ?? '')
    && teams.desk.state().servers.find(({ serverId }) => serverId === server).isInUse;
  teams.openTeam(kit.OFFICIAL_INSTANCE_ID, books.teamId);
  await until(at(kit.OFFICIAL_INSTANCE_ID, books));
  teams.showComputers();
  await until(at(kit.OFFICIAL_INSTANCE_ID));
  teams.openTeam(kit.OFFICIAL_INSTANCE_ID, books.teamId);
  await until(at(kit.OFFICIAL_INSTANCE_ID, books));
  teams.openTeam(company.id, payments.teamId);
  await until(at(company.id, payments));
  // Books is what was open on the official service last, and is not what comes now.
  assert.equal(teams.backToMyComputers(), true);
  await until(at(kit.OFFICIAL_INSTANCE_ID));

  teams.openTeam(company.id, payments.teamId);
  await until(at(company.id, payments));
  store.managedPolicy = { disallowPersonalSpace: true };
  store.refreshPolicy();
  assert.equal(teams.backToMyComputers(), false);
  assert.equal(store.activeInstance().id, company.id);
});

test('hosted eligibility opens only this account’s official teams and keeps them on withdrawal', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'yuyu-hosted-teams-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wired = createWiredInstances(false);
  const store = new wired.InstanceStore();
  store.initialize({ preferencesDir: dir }, dir, null);
  wired.account.initializeAccount(dir);
  const session = wired.account.accountSession;
  const books = await TeamWorld.start(person('Reader'), { mode: 'hosted' });
  books.name = 'Books';
  let allowed = false, now = 0;
  wired.official = async request => {
    if (aboutTeams(request)) return allowed ? books.sender(books.owner)(request) : { status: 404, body: '' };
    if (request.path === kit.INSTANCE_DISCOVERY_PATH) {
      return { status: 200, body: discoveryBody(kit.ACCOUNT_ORIGIN, books.instanceId, {
        mode: 'hosted', egress: 'hosted', recovery: 'members-only', identityProviders: [{ type: 'email' }],
        receiptPk: Buffer.from(books.receiptKey).toString('base64'),
      }) };
    }
    return request.path === '/api/v1/me'
      ? { status: 200, body: officialMe.body.replace('user-1', books.owner.id) } : officialTokens(1);
  };
  const teams = wireTeams(wired, store, {
    TEAM_INSTANCES: false, HOSTED_TEAMS: true,
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => now },
    loadStoredBooleanPref: (key, otherwise) => wired.prefs.get(key) ?? otherwise,
    writeAppearancePref: (key, value) => wired.prefs.set(key, value),
    deleteAppearancePref: key => wired.prefs.delete(key),
  });
  const reads = [];
  teams.files.fails = step => { reads.push(step); return false; };
  const count = () => wired.hostedRequests.filter(r => r.path === '/api/v1/teams').length;
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  await until(() => count() === 1);
  await settle();
  assert.deepEqual([teams.teamDesk(), reads, teams.safe.keys.size, teams.list], [null, [], 0, []]);
  allowed = true;
  now += 30 * MINUTE;
  teams.setTeamsInFront(false);
  teams.setTeamsInFront(true);
  await until(() => teams.list[0] === 'official* Books online');
  assert.equal(count(), 2);
  const paths = [...teams.files.all.keys()];
  assert.ok(paths.length > 0);
  allowed = false;
  now += 30 * MINUTE;
  teams.setTeamsInFront(false);
  teams.setTeamsInFront(true);
  await until(() => teams.teamDesk() === null);
  assert.equal(count(), 3);
  assert.deepEqual(teams.list, []);
  assert.ok(paths.every(path => teams.files.all.has(path)));
});

test('with teams switched off nothing about them is asked, read, kept or shown', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'yuyu-teams-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wired = createWiredInstances(false);
  const old = '{"version":1,"pendingRemovals":["inst_aaaaaaaaaaaaaaaaaaaaaaaa"]}';
  wired.prefs.set('registryJson', old);
  const store = new wired.InstanceStore();
  store.initialize({ preferencesDir: dir }, dir, null);
  wired.account.initializeAccount(dir);
  wired.official = async (request) => (request.path === '/api/v1/me' ? officialMe : officialTokens(1));
  const teams = wireTeams(wired, store, { TEAM_INSTANCES: false, HOSTED_TEAMS: false });
  const steps = [];
  teams.files.fails = (step) => { steps.push(step); return false; };
  const { accountSession: session } = wired.account;
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  await settle();
  assert.equal(session.state.status, 'signedIn');
  // Going back to the computers is about servers as well, and works without teams.
  assert.equal(teams.backToMyComputers(), true);
  await store.retryRemovals();
  assert.deepEqual([...wired.prefs], [['registryJson', old]]);
  assert.equal(wired.relays.companyRelays, undefined);
  assert.equal(wired.gates.ownRelay('https://personal.example'), true);
  assert.equal(wired.hostedRequests.some(request => request.path === '/api/v1/instance'), false);
  assert.deepEqual(wired.pinnedRequests, []);
  assert.equal(store.activeInstance().id, kit.OFFICIAL_INSTANCE_ID);
  assert.deepEqual([teams.desk, wired.hostedRequests.filter(aboutTeams), steps, [...teams.told]], [null, [], [], []]);
});

test('a damaged server list keeps every server closed until the user picks one', async (t) => {
  const { dir, wired, store, company, probe, session } = await wiredWithCompany(t, 'yuyu-recovery-');
  wired.official = async (request) => (request.path === '/api/v1/me' ? officialMe : officialTokens(1));
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  const other = await companyProbe(dir, 'recovery-b', COMPANY_B_ORIGIN, COMPANY_B_ID);
  const active = await addCompany(wired, store, other, COMPANY_B_ORIGIN);
  const intact = JSON.parse(wired.prefs.get('registryJson'));
  assert.equal(intact.activeId, active.id);

  const assertClosed = (current, when) => {
    assert.equal(current.isRegistryRecoveryPending(), true, when);
    assert.equal(current.activePolicy().allowOfficialAccount, false, when);
    assert.equal(wired.gates.officialRelay(), false, `${when}: official relay`);
    assert.equal(wired.gates.updateCheck(), false, `${when}: update check`);
    assert.notEqual(wired.hostScope, kit.OFFICIAL_INSTANCE_ID, `${when}: the user's own computers stay closed`);
    assert.notEqual(session.state.status, 'signedIn', when);
  };

  const lostRecord = { ...intact, instances: intact.instances.filter((item) => item.id !== active.id) };
  const noChoice = { ...intact };
  delete noChoice.activeId;
  for (const [damage, saved] of [
    ['record in use lost', JSON.stringify(lostRecord)],
    ['no server marked as in use', JSON.stringify(noChoice)],
    ['cut off', JSON.stringify(intact).slice(0, 40)],
    ['emptied', ''],
    ['another type', 42],
  ]) {
    wired.prefs.set('registryJson', saved);
    const current = restart(wired, dir);
    assertClosed(current, `${damage}, at start`);
    // Reading the computers paired earlier reports a server as chosen; nobody chose one here.
    current.markServerChosen();
    assertClosed(current, `${damage}, after reading the paired computers`);
    assertClosed(restart(wired, dir), `${damage}, after a restart`);
  }

  // Changes to the list that is left are saved without picking a server.
  wired.prefs.set('registryJson', JSON.stringify(lostRecord));
  let current = restart(wired, dir);
  wired.probeQueue.push(() => probe);
  const again = await current.probeCompanyServer(COMPANY_A_ORIGIN);
  assert.equal(current.acknowledgeUnchangedCertificate(again), true);
  assertClosed(current, 'after checking a certificate');
  current = restart(wired, dir);
  assertClosed(current, 'after checking a certificate and a restart');
  assert.equal(await current.removeCompanyServer(company.id), true);
  assertClosed(current, 'after removing a server');
  current = restart(wired, dir);
  assertClosed(current, 'after removing a server and a restart');

  // The storage itself cannot be read.
  wired.prefsUnreadable = true;
  current = restart(wired, dir);
  current.markServerChosen();
  assertClosed(current, 'with unreadable storage');
  wired.prefsUnreadable = false;

  // Picking the official service opens it at once, with the sign-in that was there.
  current = restart(wired, dir);
  assert.equal(current.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.equal(current.isRegistryRecoveryPending(), false);
  assert.equal(wired.gates.officialRelay(), true);
  assert.equal(wired.gates.updateCheck(), true);
  assert.equal(wired.hostScope, kit.OFFICIAL_INSTANCE_ID);
  assert.equal(session.state.status, 'signedIn');
  await session.signOut();
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  assert.equal(session.state.status, 'signedIn');
  current = restart(wired, dir);
  assert.equal(current.isRegistryRecoveryPending(), false);
  assert.equal(current.activeInstance().id, kit.OFFICIAL_INSTANCE_ID);
});

/** The app package as the system describes it, carrying `value` as the company's settings for this device. */
const managedBundle = (value) => () => ({
  appInfo: { metadataArray: [{ moduleName: 'entry', metadata: [{ name: 'yuyu.managed_policy', value }] }] },
});
const managedSettings = (fields) => managedBundle(JSON.stringify({ schemaVersion: 1, policyVersion: 3, ...fields }));

test('company settings for this device close every server unless they can be read and kept', async (t) => {
  const { dir, wired, company, probe } = await wiredWithCompany(t, 'yuyu-managed-');
  const start = (bundle) => {
    wired.bundle = bundle;
    return restart(wired, dir, wired.readManagedPolicy());
  };
  const official = (store) => ({
    account: kit.isOutboundUrlAllowed(`${kit.ACCOUNT_ORIGIN}/api/v1/me`, 'account_api', store.activePolicy()).allowed,
    relay: wired.gates.officialRelay(),
    updates: wired.gates.updateCheck(),
  });
  const open = { account: true, relay: true, updates: true };
  const closed = { account: false, relay: false, updates: false };

  for (const [label, bundle] of [
    ['no settings', () => ({ appInfo: { metadataArray: [] } })],
    ['only other entries', () => ({ appInfo: { metadataArray: [{ moduleName: 'entry', metadata: [{ name: 'x', value: '1' }] }] } })],
  ]) {
    const store = start(bundle);
    assert.equal(store.isManagedLocked(), false, label);
    assert.deepEqual(official(store), open, label);
  }

  const wrongKinds = {
    disallowPersonalSpace: null,
    allowPublicEgress: 'no',
    allowPublicUpdates: 0,
    allowOfficialMarketplace: 'false',
    allowOfficialRelay: [],
    allowCloudSync: 1,
    allowPublicSharing: {},
    allowExternalAvatars: 'x',
    allowSiteIcons: null,
    allowNativePluginDownloads: 'x',
    expiresAt: 4_102_444_800_000,
    minimumClientVersion: '1.2',
    requiredCapabilities: 'cert-pinning',
    allowedModelEndpoints: {},
    allowedGitHosts: [1],
    retentionDays: 30,
    lockedInstanceOrigin: 'http://yuyu.shanque.example',
    lockedInstanceId: 'yuyu.shanque.example',
    lockedInstanceName: ' ',
    lockedCertificateSha256: 'ab:cd',
  };
  for (const [label, bundle] of [
    ['the read fails', () => { throw new Error('busy'); }],
    ['the system leaves the app out', () => ({})],
    ['an entry without a value', managedBundle(undefined)],
    ['an empty entry', managedBundle('')],
    ['not JSON', managedBundle('{')],
    ['no schema version', managedSettings({ schemaVersion: undefined })],
    ['a newer schema', managedSettings({ schemaVersion: 2 })],
    ['no policy version', managedSettings({ policyVersion: undefined })],
    ['policy version 0', managedSettings({ policyVersion: 0 })],
    ...Object.entries(wrongKinds).map(([field, value]) => [`${field} of the wrong kind`, managedSettings({ [field]: value })]),
  ]) {
    const store = start(bundle);
    assert.equal(store.isManagedCorrupted(), true, label);
    assert.deepEqual(official(store), closed, label);
    assert.notEqual(wired.hostScope, kit.OFFICIAL_INSTANCE_ID, label);
    assert.equal(store.policyForInstance(company).policyBlocked, true, label);
    assert.equal(store.switchInstance(company.id).ok, false, label);
    assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false, label);
    assert.equal((await store.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'managed_locked', label);
  }

  // Each limit holds when it is the only one, for the official service and for a company server.
  const intact = wired.prefs.get('registryJson');
  for (const [fields, expected, companyBlocked] of [
    [{}, open, false],
    [{ requiredCapabilities: ['cert-pinning', 'min-client-version'], minimumClientVersion: '0.1.0', expiresAt: '2100-01-01T00:00:00Z' }, open, false],
    [{ allowOfficialRelay: false }, { ...open, relay: false }, false],
    [{ allowPublicUpdates: false }, { ...open, updates: false }, false],
    [{ allowPublicEgress: false }, closed, false],
    [{ disallowPersonalSpace: true }, closed, false],
    [{ requiredCapabilities: ['a-later-limit'] }, closed, true],
    [{ requiredCapabilities: ['tls-pinning'] }, closed, true],
    [{ expiresAt: '2020-01-01T00:00:00Z' }, closed, true],
    // An app that is too old may still look for the update it needs.
    [{ minimumClientVersion: '99.0.0' }, { ...closed, updates: true }, true],
  ]) {
    const label = JSON.stringify(fields);
    wired.prefs.set('registryJson', intact);
    const store = start(managedSettings(fields));
    assert.equal(store.isManagedCorrupted(), false, label);
    assert.deepEqual(official(store), expected, label);
    assert.equal(store.policyForInstance(company).policyBlocked, companyBlocked, label);
    wired.probeQueue.push(() => probe);
    const outcome = await store.probeCompanyServer(COMPANY_A_ORIGIN);
    assert.equal(store.confirmAndSelectCompanyServer(outcome, probe.certificate.fingerprintSha256).ok, !companyBlocked, label);
    if (fields.disallowPersonalSpace) {
      assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false, label);
    } else if (!companyBlocked) {
      assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true, label);
    }
  }

  // A device meant for one server takes no other, whether it is named by its address or by its number.
  const other = await companyProbe(dir, 'managed-b', COMPANY_B_ORIGIN, COMPANY_B_ID);
  for (const fields of [{ lockedInstanceId: COMPANY_B_ID }, { lockedInstanceOrigin: COMPANY_B_ORIGIN }]) {
    const label = JSON.stringify(fields);
    const store = start(managedSettings(fields));
    assert.equal(store.isManagedLocked(), true, label);
    assert.deepEqual(official(store), closed, label);
    assert.equal(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false, label);
    assert.equal(store.switchInstance(company.id).ok, false, label);
    wired.probeQueue.length = 0;
    wired.probeQueue.push(() => probe);
    assert.equal((await store.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'managed_locked', label);
    wired.probeQueue.length = 0;
    const saved = await addCompany(wired, store, other, COMPANY_B_ORIGIN);
    assert.equal(store.activeInstance().id, saved.id, label);
    assert.equal(await store.removeCompanyServer(saved.id), false, label);
    // The lock ends with the settings that set it.
    const lifted = start(managedSettings({}));
    assert.equal(lifted.isManagedLocked(), false, label);
    // Re-adding this server in the next case needs the same cleanup owner as the app.
    wireTeams(wired, lifted);
    assert.equal(await lifted.removeCompanyServer(saved.id), true, label);
    assert.deepEqual(JSON.parse(wired.prefs.get('registryJson')).pendingRemovals ?? [], [], label);
    assert.deepEqual(official(lifted), open, label);
  }

  // Reading them again, once that works, opens the app without a restart.
  const store = start(() => { throw new Error('busy'); });
  wired.bundle = managedSettings({});
  assert.equal(store.recheckManagedPolicy(wired.readManagedPolicy()), true);
  assert.deepEqual(official(store), open);
  assert.equal(wired.hostScope, kit.OFFICIAL_INSTANCE_ID);
});

test('settings that run out while in use stop sign-ins, and signing out still reaches the server', async (t) => {
  const { dir, wired, store, session } = await wiredWithCompany(t, 'yuyu-expiry-');
  const probe = await companyProbe(dir, 'expiry', COMPANY_B_ORIGIN, COMPANY_B_ID, {
    policy: { policyVersion: 1, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() },
  });
  await addCompany(wired, store, probe, COMPANY_B_ORIGIN);
  const answer = wired.company;
  wired.company = async (request) => (request.path === '/api/v1/me'
    ? { status: 200, body: JSON.stringify({ instanceId: COMPANY_B_ID, account: { id: 'emp-1', instanceAdmin: false, name: 'Lin' } }) }
    : answer(request));
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  assert.equal(session.state.status, 'signedIn');

  wired.laterMs = 6 * 60_000;
  wired.pinnedRequests.length = 0;
  await wired.account.refreshAccount();
  assert.deepEqual(wired.pinnedRequests, []);
  await session.signOut();
  assert.deepEqual(wired.pinnedRequests.map((request) => request.path), ['/api/oauth/revoke']);
  assert.equal(session.state.error, '');

  const opened = [];
  await wired.account.signInAccount({ openLink: async (url) => { opened.push(url); } }, 'en');
  assert.deepEqual(opened, []);
  assert.equal(session.state.error, 'policy_blocked');

  // A server whose certificate is in doubt gets nothing at all.
  wired.laterMs = 0;
  assert.equal(await session.completeSignIn(await openSignIn(session)), true);
  store.reportRuntimeCertificateChange(store.activeInstance(), null, 'certificate_changed');
  wired.pinnedRequests.length = 0;
  await session.signOut();
  assert.deepEqual(wired.pinnedRequests, []);
});

test('the official account pages stay closed while no server may be used', async (t) => {
  const { dir, wired, store } = await wiredWithCompany(t, 'yuyu-pages-');
  const opened = [];
  const context = { openLink: async (url) => { opened.push(url); } };
  await wired.account.openAccountDevices(context, true);
  await wired.account.openAccountManage(context, true);
  assert.equal(opened.length, 2);
  assert.equal(store.activeInstance().id, kit.OFFICIAL_INSTANCE_ID);

  const intact = wired.prefs.get('registryJson');
  for (const [label, saved, bundle] of [
    ['a damaged server list', '{', managedSettings({})],
    ['unreadable company settings', intact, managedBundle('{')],
    ['no public network', intact, managedSettings({ allowPublicEgress: false })],
  ]) {
    wired.prefs.set('registryJson', saved);
    wired.bundle = bundle;
    restart(wired, dir, wired.readManagedPolicy());
    await assert.rejects(wired.account.openAccountDevices(context, true), (e) => e.code === 'policy_blocked', label);
    await assert.rejects(wired.account.openAccountManage(context, true), (e) => e.code === 'policy_blocked', label);
  }
  assert.equal(opened.length, 2);
});

test('a company server on a port of its own can be checked and saved', async (t) => {
  const { dir, wired, store } = await wiredWithCompany(t, 'yuyu-port-');
  const origin = 'https://yuyu.other.example:8443';
  const probe = await companyProbe(dir, 'port', origin, COMPANY_B_ID);
  const saved = await addCompany(wired, store, probe, origin);
  assert.equal(saved.origin, origin);
  wired.probeQueue.push(() => probe);
  assert.equal(store.acknowledgeUnchangedCertificate(await store.probeCompanyServer(origin)), true);

  // The name still has to match.
  const wrongName = await companyProbe(dir, 'port-wrong', 'https://yuyu.elsewhere.example', COMPANY_B_ID);
  wired.probeQueue.push(() => ({ ...probe, certificate: wrongName.certificate }));
  const mismatch = await store.probeCompanyServer(origin);
  assert.equal(
    store.confirmAndSelectCompanyServer(mismatch, wrongName.certificate.fingerprintSha256).error, 'hostname_mismatch',
  );
});

test('InstanceStore + AccountState actually send POST /api/oauth/revoke on switchInstance and removeCompanyServer', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'yuyu-revoke-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wired = createWiredInstances();
  const { InstanceStore, account: acctMod, pinnedRequests, probeQueue } = wired;

  const store = new InstanceStore();
  // Initialize InstanceStore BEFORE initializeAccount (mirroring EntryAbility order) — must NOT emit transient 'storage' error!
  store.initialize({ preferencesDir: dir }, dir, null);
  assert.notEqual(acctMod.accountSession.state.error, 'storage', 'init before initializeAccount must not emit transient storage error');
  acctMod.initializeAccount(dir);

  const certA = await kit.inspectCertificateDer(generateSelfSignedDer(dir, 'storeA', 'yuyu.shanque.example'));
  const docA = kit.parseInstanceDiscovery(JSON.stringify({
    schemaVersion: 1,
    instanceId: COMPANY_A_ID,
    mode: 'self-hosted',
    name: 'Shanque Corp',
    identityProviders: [{ type: 'oidc', issuer: 'https://sso.shanque.example', start: '/api/auth/oidc/start' }],
    endpoints: { account: COMPANY_A_ORIGIN, token: '/api/oauth/token', revoke: '/api/oauth/revoke', me: '/api/v1/me' },
    minimumClientVersion: '0.1.20',
    modules: ['account'],
    egress: 'internal',
    recovery: 'company-optional',
    policy: { policyVersion: 1, allowedRelayOrigins: ['https://relay.shanque.example'] },
  }), COMPANY_A_ORIGIN);
  assert.equal(docA.ok, true);

  probeQueue.push(() => ({
    ok: true, error: '', httpStatus: 200, certificate: certA, trustedBySystem: false, discovery: docA.document,
  }));
  const probed = await store.probeCompanyServer(COMPANY_A_ORIGIN);
  assert.equal(probed.ok, true);
  const confirmed = store.confirmAndSelectCompanyServer(probed, certA.fingerprintSha256);
  assert.equal(confirmed.ok, true);
  assert.equal(wired.gates.ownRelay('https://relay.shanque.example'), true);
  assert.equal(wired.gates.ownRelay('https://other-relay.example'), false);

  // Sign in to Company A
  const signInCompanyA = async () => {
    let startUrl = '';
    await acctMod.accountSession.signIn(clientInfo, async (u) => { startUrl = u; });
    const { origin, searchParams } = new URL(startUrl);
    const back = new URLSearchParams({ state: searchParams.get('state'), code: 'ok-code', iss: origin });
    assert.equal(await acctMod.accountSession.completeSignIn(`${kit.ACCOUNT_REDIRECT_URI}?${back}`), true);
    assert.equal(acctMod.accountSession.state.status, 'signedIn');
  };

  await signInCompanyA();
  // 1. Switch to Official -> Company A MUST receive POST /api/oauth/revoke!
  const sw = store.switchInstance(kit.OFFICIAL_INSTANCE_ID);
  assert.equal(sw.ok, true);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const revokesAfterSwitch = pinnedRequests.filter((r) => r.origin === COMPANY_A_ORIGIN && r.path === '/api/oauth/revoke');
  assert.equal(revokesAfterSwitch.length, 1, 'switchInstance MUST deliver POST /api/oauth/revoke to departing company server');

  // Switching back to Company A shows expired state (never fake signedIn)
  assert.equal(store.switchInstance(confirmed.record.id).ok, true);
  assert.equal(acctMod.accountSession.state.status, 'signedOut');
  assert.equal(acctMod.accountSession.state.error, 'expired');

  // 2. Sign in again, then switch Company A -> Company B -> revoke goes ONLY to A (never B!)
  const certB = await kit.inspectCertificateDer(generateSelfSignedDer(dir, 'storeB', 'yuyu.other.example'));
  const docB = kit.parseInstanceDiscovery(JSON.stringify({
    schemaVersion: 1,
    instanceId: COMPANY_B_ID,
    mode: 'self-hosted',
    name: 'Other Corp',
    identityProviders: [{ type: 'oidc', issuer: 'https://sso.other.example', start: '/api/auth/oidc/start' }],
    endpoints: { account: COMPANY_B_ORIGIN, token: '/api/oauth/token', revoke: '/api/oauth/revoke', me: '/api/v1/me' },
    minimumClientVersion: '0.1.20',
    modules: ['account'],
    egress: 'internal',
    recovery: 'members-only',
  }), COMPANY_B_ORIGIN);
  assert.equal(docB.ok, true);
  probeQueue.push(() => ({
    ok: true, error: '', httpStatus: 200, certificate: certB, trustedBySystem: false, discovery: docB.document,
  }));
  const probedB = await store.probeCompanyServer(COMPANY_B_ORIGIN);
  assert.equal(probedB.ok, true);
  await signInCompanyA();
  const confirmedB = store.confirmAndSelectCompanyServer(probedB, certB.fingerprintSha256);
  assert.equal(confirmedB.ok, true);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(
    pinnedRequests.filter((r) => r.origin === COMPANY_A_ORIGIN && r.path === '/api/oauth/revoke').length,
    2,
    'switching Company A -> Company B MUST send revoke to Company A',
  );
  assert.equal(
    pinnedRequests.filter((r) => r.origin === COMPANY_B_ORIGIN && r.path === '/api/oauth/revoke').length,
    0,
    'switching Company A -> Company B MUST NEVER send A revoke to Company B',
  );

  // 3. Switch back to A, sign in, then removeCompanyServer -> Company A MUST receive POST /api/oauth/revoke!
  assert.equal(store.switchInstance(confirmed.record.id).ok, true);
  await signInCompanyA();
  const removed = await store.removeCompanyServer(confirmed.record.id);
  assert.equal(removed, true);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const revokesAfterRemove = pinnedRequests.filter((r) => r.origin === COMPANY_A_ORIGIN && r.path === '/api/oauth/revoke');
  assert.equal(revokesAfterRemove.length, 3, 'removeCompanyServer MUST deliver POST /api/oauth/revoke to removed company server');

  // 4. probeCompanyServer preserves origin_mismatch, timeout, server_error, invalid_config, and fresh-device managed lock
  probeQueue.push(() => ({ ok: false, error: 'origin_mismatch', httpStatus: 200, certificate: certA, trustedBySystem: true, discovery: null }));
  assert.equal((await store.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'origin_mismatch');
  probeQueue.push(() => ({ ok: false, error: 'timeout', httpStatus: 0, certificate: null, trustedBySystem: false, discovery: null }));
  assert.equal((await store.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'timeout');
  probeQueue.push(() => ({ ok: false, error: 'server_error', httpStatus: 503, certificate: certA, trustedBySystem: true, discovery: null }));
  assert.equal((await store.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'server_error');
  assert.equal((await store.probeCompanyServer('{"url":"bad"}')).error, 'invalid_config');

  // 5. Cold-start managed lock on fresh device + legacy official vault -> stays locked out of Official (zero public egress)
  fs.writeFileSync(join(dir, 'account-v1.sealed'), 'legacy-official-vault');
  const managedStore = new InstanceStore();
  managedStore.initialize({ preferencesDir: dir }, dir, {
    kind: 'valid',
    policy: { policyVersion: 1, lockedInstanceOrigin: COMPANY_A_ORIGIN },
    reason: '',
  });
  assert.equal(managedStore.isManagedLocked(), true);
  assert.equal(managedStore.activePolicy().allowOfficialAccount, false);
  assert.equal(managedStore.activePolicy().allowOfficialRelay, false);
  assert.equal(managedStore.activePolicy().allowPublicUpdateCheck, false);
  assert.equal((await managedStore.probeCompanyServer(COMPANY_B_ORIGIN)).error, 'managed_locked');

  // 6. Corrupted read-only managed config fails closed on cold start (zero public egress, blocks probe/switch)
  const corruptedStore = new InstanceStore();
  corruptedStore.initialize({ preferencesDir: dir }, dir, { kind: 'corrupted', policy: null, reason: 'invalid_managed_policy' });
  assert.equal(corruptedStore.isManagedCorrupted(), true);
  assert.equal(corruptedStore.activePolicy().policyBlocked, true);
  assert.equal(corruptedStore.activePolicy().allowOfficialAccount, false);
  assert.equal(corruptedStore.activePolicy().allowPublicUpdateCheck, false);
  assert.equal((await corruptedStore.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'managed_locked');

  // 7. Corrupted stored registry on cold start with legacy official vault -> enters recovery lock (zero public egress)
  wired.prefs = new Map([['registryJson', '{"version":1,"activeId":"inst_missing","instances":[]}'], ['serverChosen', true]]);
  const recoveryStore = new InstanceStore();
  recoveryStore.initialize({ preferencesDir: dir }, dir, null);
  assert.equal(recoveryStore.isRegistryRecoveryPending(), true);
  assert.equal(recoveryStore.activePolicy().policyBlocked, true);
  assert.equal(recoveryStore.activePolicy().allowOfficialRelay, false);
  assert.equal(recoveryStore.activePolicy().allowPublicUpdateCheck, false);
  // Explicit user selection of Official clears recovery lock
  assert.equal(recoveryStore.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, true);
  assert.equal(recoveryStore.isRegistryRecoveryPending(), false);
  assert.equal(recoveryStore.activePolicy().allowPublicUpdateCheck, true);
});

test('Zero unguarded openLink calls remain in UI pages/components and AccountComputers enforces own_relay policy', async () => {
  // 1. Static guard: every openLink call outside AccountState.ets & ExternalLinkGuard.ets must go through openGuardedExternalLink
  const scanDir = (relDir) => {
    const abs = new URL(relDir, import.meta.url);
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    const violations = [];
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.ets')) continue;
      const content = fs.readFileSync(new URL(e.name, abs), 'utf8');
      if (/\.openLink\s*\(/.test(content)) {
        violations.push(`${relDir}${e.name}`);
      }
    }
    return violations;
  };
  assert.deepEqual(scanDir('../main/ets/components/'), [], 'components must use openGuardedExternalLink instead of raw openLink');
  assert.deepEqual(scanDir('../main/ets/pages/'), [], 'pages must use openGuardedExternalLink instead of raw openLink');

  // 2. Runtime guard: AccountComputers skips own_relay origins rejected by allowedRelayOrigins policy
  const fetchedOrigins = [];
  const compSrc = readFileSync(new URL('../main/ets/state/AccountComputers.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');
  const published = [];
  const compBindings = {
    ...kit,
    http: {
      RequestMethod: { GET: 'GET' },
      HttpDataType: { STRING: 'STRING' },
      createHttp: () => ({
        request: async (url) => {
          fetchedOrigins.push(url);
          return { responseCode: 200, result: JSON.stringify({ hosts: [] }) };
        },
        destroy() {},
      }),
    },
    pinnedHttpGet: async (origin) => {
      fetchedOrigins.push(origin);
      return { status: 200, body: JSON.stringify({ hosts: [] }), headers: {} };
    },
    accountSession: { state: { status: 'signedOut', reading: null }, sessionGeneration: 1 },
    ownRelayDiscoveryStore: {
      listEntries: () => [
        { id: 'r1', url: 'https://allowed-relay.corp.example', label: 'Allowed', name: 'Allowed', pin: '', pinned: false, keyTail: '1234', addedAt: 1 },
        { id: 'r2', url: 'https://blocked-relay.corp.example', label: 'Blocked', name: 'Blocked', pin: '', pinned: false, keyTail: '5678', addedAt: 2 },
      ],
      getSummary: () => ({ configured: false, url: '', label: '', pin: '', pinned: false, keyTail: '' }),
      loadAccessKeyFor: async () => 'own-key-secret',
    },
    relayRegions: { relayOn: false, discoveryEndpoints: () => [], officialPinOf: () => undefined },
    AppStorage: { get: () => undefined, setOrCreate(_key, state) { published.push(state); } },
  };
  const compMod = new Function(
    ...Object.keys(compBindings),
    stripTypeScriptTypes(compSrc) + '\nreturn { setOwnRelayAllowed, refreshOwnRelayComputers };',
  )(...Object.values(compBindings));

  compMod.setOwnRelayAllowed((origin) => origin === 'https://allowed-relay.corp.example');
  await compMod.refreshOwnRelayComputers([]);
  assert.deepEqual(fetchedOrigins, ['https://allowed-relay.corp.example/v1/hosts']);
  assert.equal(published.at(-1).status, 'ready');
  assert.equal(published.at(-1).entries[1].status, 'companyBlocked');
  compMod.setOwnRelayAllowed(() => false);
  await compMod.refreshOwnRelayComputers([]);
  assert.equal(published.at(-1).status, 'companyBlocked');
  assert.equal(fetchedOrigins.length, 1);

  // 3. Runtime guard: ExternalLinkGuard blocks public URLs (never calls openLink) and opens blocked-link sheet
  const openedLinks = [];
  const blockedSheetUrls = [];
  const guardSrc = readFileSync(new URL('../main/ets/state/ExternalLinkGuard.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');
  const companyPolicy = kit.evaluateInstancePolicy(
    kit.buildCompanyInstanceRecord(
      kit.parseInstanceDiscovery(JSON.stringify({
        schemaVersion: 1,
        instanceId: COMPANY_A_ID,
        mode: 'self-hosted',
        name: 'Shanque Corp',
        identityProviders: [{ type: 'oidc', issuer: 'https://sso.shanque.example', start: '/api/auth/oidc/start' }],
        endpoints: { account: COMPANY_A_ORIGIN, token: '/api/oauth/token', revoke: '/api/oauth/revoke', me: '/api/v1/me' },
        minimumClientVersion: '0.1.20',
        modules: ['account'],
        egress: 'internal',
        recovery: 'company-optional',
      }), COMPANY_A_ORIGIN).document,
      {
        fingerprintSha256: 'a'.repeat(64),
        spkiPin: 'B'.repeat(43),
        issuer: 'Shanque CA',
        subject: 'yuyu.shanque.example',
        sans: ['yuyu.shanque.example'],
        notBeforeMs: 1_700_000_000_000,
        notAfterMs: 1_900_000_000_000,
        trustMode: 'pinned',
        trustedAtMs: 1_750_000_000_000,
        verifiedOutOfBand: true,
      },
      1_750_000_000_000,
    ),
    '0.1.21',
    1_750_000_000_000,
  );
  const guardMod = new Function(
    'pasteboard', 'i18n', 'askBlockedPublicLink', 'showAppToast', 'loadAppearancePrefs', 'instanceStore', 'yuyuInstanceCopy',
    stripTypeScriptTypes(guardSrc) + '\nreturn { openGuardedExternalLink };',
  )(
    { getSystemPasteboard: () => ({ setData: async () => {} }), createData: () => ({}), MIMETYPE_TEXT_PLAIN: 'text/plain' },
    { System: { getSystemLanguage: () => 'zh-CN' } },
    (url) => { blockedSheetUrls.push(url); return true; },
    () => {},
    () => ({ language: 'zh-CN' }),
    {
      isUrlAllowed: (url, ctx) => kit.isOutboundUrlAllowed(url, ctx, companyPolicy).allowed,
      activePolicy: () => companyPolicy,
    },
    yuyuInstanceCopy,
  );
  const fakeCtx = { openLink: async (u) => { openedLinks.push(u); } };
  assert.equal(guardMod.openGuardedExternalLink(fakeCtx, 'https://code.anzhiyu.com/docs/relay/', 'zh-CN'), false);
  assert.equal(guardMod.openGuardedExternalLink(fakeCtx, 'https://github.com/yuyu-works/yuyu-code', 'en'), false);
  assert.equal(guardMod.openGuardedExternalLink(fakeCtx, `${COMPANY_A_ORIGIN}/help`, 'zh-CN'), true);
  assert.equal(guardMod.openGuardedExternalLink(fakeCtx, 'https://sso.shanque.example/reset', 'zh-CN'), true);
  assert.deepEqual(blockedSheetUrls, ['https://code.anzhiyu.com/docs/relay/', 'https://github.com/yuyu-works/yuyu-code']);
  assert.deepEqual(openedLinks, [`${COMPANY_A_ORIGIN}/help`, 'https://sso.shanque.example/reset']);
});

test('sanitizeSelfHostedDisplayName checks @ before 100-char truncation', async () => {
  const longEmail = `${'a'.repeat(105)}@corp.example`;
  const svc = new kit.AccountService(
    {
      async request() {
        return {
          status: 200,
          body: JSON.stringify({
            instanceId: COMPANY_A_ID,
            account: { id: 'emp-long', instanceAdmin: false, name: longEmail },
          }),
        };
      },
    },
    () => Date.now(),
    {
      mode: 'self-hosted',
      instanceId: COMPANY_A_ID,
      origin: COMPANY_A_ORIGIN,
      oidcStartPath: '/api/auth/oidc/start',
      tokenPath: '/api/oauth/token',
      revokePath: '/api/oauth/revoke',
      mePath: '/api/v1/me',
      minimumClientVersion: '0.1.20',
    },
  );
  const reading = await svc.me('tok', 'zh-CN');
  assert.equal(reading.account.name, null, 'email longer than 100 chars must be rejected, not truncated to 100 a-chars');
});

test('Company status, AccountPage, Step 3 sign-in view, and responsive fingerprint/dock helpers cover all review states', () => {
  // Blocker 3: live status resolution for ComputerPickerSheet & InstanceServerPage
  const signedInStatus = resolveCompanyServerStatus({
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    deviceOffline: false, isActive: true, accountStatus: 'signedIn', accountError: '',
  }, 'zh-CN');
  assert.equal(signedInStatus.text, yuyuInstanceCopy('zh-CN').serverStatusNoTeams);
  assert.equal(signedInStatus.isAlert, false);

  const expiredStatus = resolveCompanyServerStatus({
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    deviceOffline: false, isActive: true, accountStatus: 'signedOut', accountError: 'expired',
  }, 'en');
  assert.equal(expiredStatus.text, yuyuInstanceCopy('en').serverStatusSignInExpired);
  assert.equal(expiredStatus.isAlert, true);

  const disabledStatus = resolveCompanyServerStatus({
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    deviceOffline: false, isActive: true, accountStatus: 'signedOut', accountError: 'account_disabled',
  }, 'en');
  assert.equal(disabledStatus.text, yuyuInstanceCopy('en').serverStatusAccountDisabled);
  assert.equal(disabledStatus.isAlert, true);

  const offlineStatus = resolveCompanyServerStatus({
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    deviceOffline: false, serverReachability: 'offline', isActive: true, accountStatus: 'signedIn', accountError: '',
  }, 'zh-CN');
  assert.equal(offlineStatus.text, yuyuInstanceCopy('zh-CN').serverStatusOffline);
  assert.equal(offlineStatus.isAlert, true);

  const now = 1_800_000_000_000;
  const offlineWithAgoZh = resolveCompanyServerStatus({
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    deviceOffline: false, serverReachability: 'offline', isActive: true, accountStatus: 'signedIn', accountError: '',
    lastConnectedAtMs: now - 2 * 60 * 60 * 1000, nowMs: now,
  }, 'zh-CN');
  assert.equal(offlineWithAgoZh.text, '连不上 · 2 小时前');
  const offlineWithAgoEn = resolveCompanyServerStatus({
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    deviceOffline: false, serverReachability: 'offline', isActive: true, accountStatus: 'signedIn', accountError: '',
    lastConnectedAtMs: now - 2 * 60 * 60 * 1000, nowMs: now,
  }, 'en');
  assert.equal(offlineWithAgoEn.text, 'Can’t connect · 2 hr ago');

  // Relative offline body & CJK-ASCII spacing helper
  assert.equal(formatRelativeConnectedAgo(now - 10_000, now, 'zh-CN'), '刚刚');
  assert.equal(formatRelativeConnectedAgo(now - 5 * 60_000, now, 'en'), '5 min ago');
  assert.match(formatOfflineServerBody(now - 2 * 60 * 60 * 1000, now, 'zh-CN'), /^上次连上是 2 小时前。.*不会改走公网/);
  assert.match(formatOfflineServerBody(now - 2 * 60 * 60 * 1000, now, 'en'), /^Last connected 2 hr ago\. .*public internet/);
  assert.equal(formatInstanceTemplate('{server}的证书过期了', 'server', '山雀内网'), '山雀内网的证书过期了');
  assert.equal(formatInstanceTemplate('{server}的证书过期了', 'server', 'yuyu.shanque.example'), 'yuyu.shanque.example 的证书过期了');
  assert.equal(formatInstanceTemplate('连不上{server}', 'server', 'yuyu.shanque.example'), '连不上 yuyu.shanque.example');
  assert.equal(formatInstanceTemplate('你在{server}的账号停用了', 'server', 'Shanque'), '你在 Shanque 的账号停用了');

  // AccountPage hides Sign Out button and renders clear status when not signed in
  const acctSignedOut = resolveCompanyAccountPageState({
    serverName: 'Shanque', loginHost: 'sso.shanque.example',
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    accountStatus: 'signedOut', accountError: '', hasProfile: false,
    minimumVersion: '0.1.20', currentVersion: '0.1.21',
  }, 'zh-CN');
  assert.equal(acctSignedOut.showSignOutButton, false);
  assert.equal(acctSignedOut.primaryActionKind, 'signIn');

  const acctDisabled = resolveCompanyAccountPageState({
    serverName: 'Shanque', loginHost: 'sso.shanque.example',
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    accountStatus: 'signedOut', accountError: 'account_disabled', hasProfile: false,
    minimumVersion: '0.1.20', currentVersion: '0.1.21',
  }, 'zh-CN');
  assert.equal(acctDisabled.showSignOutButton, false);
  assert.equal(acctDisabled.primaryActionKind, 'none');
  assert.equal(acctDisabled.tone, 'danger');

  const acctSignedIn = resolveCompanyAccountPageState({
    serverName: 'Shanque', loginHost: 'sso.shanque.example',
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false,
    accountStatus: 'signedIn', accountError: '', hasProfile: true,
    minimumVersion: '0.1.20', currentVersion: '0.1.21',
  }, 'zh-CN');
  assert.equal(acctSignedIn.showSignOutButton, true);

  // Blocker 7: Step 3 maps access_denied (signedOut + empty error after sign-in launched) to neutral cancelled state, NEVER green success
  const cancelledStep3 = resolveStep3SignInView({
    accountStatus: 'signedOut', accountError: '', signInTimedOut: false, signInAttempted: true,
    personalAllowed: true, updatesAllowed: true, serverName: 'Shanque', loginHost: 'sso.shanque.example',
    minimumVersion: '0.1.20', currentVersion: '0.1.21', hasBrowserUrl: false, fallbackErrorMessage: '',
  }, 'zh-CN');
  assert.equal(cancelledStep3.iconKind, 'neutral');
  assert.equal(cancelledStep3.title, yuyuInstanceCopy('zh-CN').signInCancelledTitle);
  assert.equal(cancelledStep3.secondaryAction, 'backToVerify');

  const disabledStep3 = resolveStep3SignInView({
    accountStatus: 'signedOut', accountError: 'account_disabled', signInTimedOut: false, signInAttempted: true,
    personalAllowed: true, updatesAllowed: true, serverName: 'Shanque', loginHost: 'sso.shanque.example',
    minimumVersion: '0.1.20', currentVersion: '0.1.21', hasBrowserUrl: false, fallbackErrorMessage: '',
  }, 'zh-CN');
  assert.equal(disabledStep3.primaryAction, 'backToMyComputer');
  assert.equal(disabledStep3.iconKind, 'danger');

  const disabledManagedStep3 = resolveStep3SignInView({
    accountStatus: 'signedOut', accountError: 'account_disabled', signInTimedOut: false, signInAttempted: true,
    personalAllowed: false, updatesAllowed: false, serverName: 'Shanque', loginHost: 'sso.shanque.example',
    minimumVersion: '0.1.20', currentVersion: '0.1.21', hasBrowserUrl: false, fallbackErrorMessage: '',
  }, 'zh-CN');
  assert.equal(disabledManagedStep3.primaryAction, 'done');

  const providerErrStep3 = resolveStep3SignInView({
    accountStatus: 'signedOut', accountError: 'provider_failed', signInTimedOut: false, signInAttempted: true,
    personalAllowed: true, updatesAllowed: true, serverName: 'Shanque', loginHost: 'sso.shanque.example',
    minimumVersion: '0.1.20', currentVersion: '0.1.21', hasBrowserUrl: false, fallbackErrorMessage: '',
  }, 'zh-CN');
  assert.equal(providerErrStep3.title, yuyuInstanceCopy('zh-CN').signInFailedTitle);

  const wrongServerStep3 = resolveStep3SignInView({
    accountStatus: 'signedOut', accountError: 'wrong_server', signInTimedOut: false, signInAttempted: true,
    personalAllowed: true, updatesAllowed: true, serverName: 'Shanque', loginHost: 'sso.shanque.example',
    minimumVersion: '0.1.20', currentVersion: '0.1.21', hasBrowserUrl: false, fallbackErrorMessage: '',
  }, 'zh-CN');
  assert.deepEqual([wrongServerStep3.title, wrongServerStep3.body, wrongServerStep3.primaryAction],
    ['没登录成功', '再试一次。', 'tryAgain']);

  const timeoutStep3 = resolveStep3SignInView({
    accountStatus: 'signedOut', accountError: '', signInTimedOut: true, signInAttempted: true,
    personalAllowed: true, updatesAllowed: true, serverName: 'Shanque', loginHost: 'sso.shanque.example',
    minimumVersion: '0.1.20', currentVersion: '0.1.21', hasBrowserUrl: false, fallbackErrorMessage: '',
  }, 'zh-CN');
  assert.equal(timeoutStep3.title, yuyuInstanceCopy('zh-CN').signInTimedOutTitle);
  assert.equal(timeoutStep3.iconKind, 'warning');

  const browserErrStep3 = resolveStep3SignInView({
    accountStatus: 'signedOut', accountError: 'browser', signInTimedOut: false, signInAttempted: true,
    personalAllowed: true, updatesAllowed: true, serverName: 'Shanque', loginHost: 'sso.shanque.example',
    minimumVersion: '0.1.20', currentVersion: '0.1.21', hasBrowserUrl: true, fallbackErrorMessage: '',
  }, 'en');
  assert.equal(browserErrStep3.showCopyUrlButton, true);

  // Suggestion 1: 600-750 vp foldable stays 4 groups/row; 320 vp stacks dock buttons
  assert.equal(resolveFingerprintGroupsPerRow(320, 2), 4);
  assert.equal(resolveFingerprintGroupsPerRow(390, 2), 4);
  assert.equal(resolveFingerprintGroupsPerRow(540, 2), 8);
  assert.equal(resolveFingerprintGroupsPerRow(600, 2), 4);
  assert.equal(resolveFingerprintGroupsPerRow(750, 2), 4);
  assert.equal(resolveFingerprintGroupsPerRow(820, 2), 8);
  assert.equal(resolveFingerprintGroupsPerRow(900, 3), 4);
  assert.equal(shouldStackDockButtons(320, 2), true);
  assert.equal(shouldStackDockButtons(360, 2), true);
  assert.equal(shouldStackDockButtons(390, 2), false);
  assert.equal(shouldStackDockButtons(390, 4), true);
});

test('a persistent registry cut lets the user choose personal without reopening a company or losing the original', async t => {
  const { wired, dir, store, company } = await wiredWithCompany(t, 'yuyu-repair-personal-');
  assert.ok(store.switchInstance(company.id).ok);
  const broken = wired.prefs.get('registryJson').slice(0, 40);
  wired.prefs.set('registryJson', broken);
  const current = restart(wired, dir);
  await current.retryRemovals();
  current.markServerChosen();
  assert.equal(current.gate(), 'recovery');
  assert.equal(wired.hostScope, kit.RECOVERY_INSTANCE_ID);
  assert.equal(wired.prefs.get('registryJson'), broken);
  assert.equal(current.switchInstance(company.id).ok, false);
  assert.ok(current.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok);
  assert.equal(wired.hostScope, kit.OFFICIAL_INSTANCE_ID);
  const again = restart(wired, dir);
  assert.equal(again.gate(), '');
  assert.equal(again.activeInstance().id, kit.OFFICIAL_INSTANCE_ID);
  assert.ok([...wired.prefs.values()].includes(broken));
});

test('an empty legacy registry can be repaired by checking the company again in a separate scope', async t => {
  const { wired, dir, company, probe } = await wiredWithCompany(t, 'yuyu-repair-company-');
  wired.prefs = new Map([['registryJson', ''], ['serverChosen', true]]);
  const former = join(dir, 'instances', company.id);
  fs.mkdirSync(former, { recursive: true });
  const file = join(former, 'account-v1.sealed.tmp');
  fs.writeFileSync(file, 'kept');
  const current = restart(wired, dir);
  assert.equal(current.gate(), 'recovery');
  wired.probeQueue.push(() => probe);
  const checked = await current.probeCompanyServer(COMPANY_A_ORIGIN);
  assert.ok(checked.ok);
  assert.equal(current.gate(), 'recovery');
  assert.equal(wired.hostScope, kit.RECOVERY_INSTANCE_ID);
  assert.equal(wired.prefs.get('registryJson'), '');
  const result = current.confirmAndSelectCompanyServer(checked, probe.certificate.fingerprintSha256);
  assert.ok(result.ok);
  assert.equal(result.record.id, company.id);
  const scope = current.activeScopeKey();
  assert.notEqual(scope, company.id);
  assert.equal(wired.account.accountScopeKey(), scope);
  assert.equal(wired.hostScope, scope);
  const again = restart(wired, dir);
  assert.equal(again.activeScopeKey(), scope);
  assert.equal(again.activeInstance().instanceId, COMPANY_A_ID);
  assert.ok([...wired.prefs.values()].includes(''));
  assert.equal(fs.readFileSync(file, 'utf8'), 'kept');
  const leaving = [];
  const removed = [];
  again.onServerLeaving = async id => { leaving.push(id); };
  again.onServerRemoved = async id => { removed.push(id); };
  assert.ok(await again.removeCompanyServer(company.id));
  assert.deepEqual(leaving, [scope]);
  assert.deepEqual(new Set(removed), new Set([company.id, scope]));
  assert.equal(fs.existsSync(file), false);
  assert.equal(restart(wired, dir).activeScopeKey(), kit.OFFICIAL_INSTANCE_ID);
});

test('registry recovery obeys the device lock and rechecks pending addresses before reuse', async t => {
  const { wired, dir, store, company, probe } = await wiredWithCompany(t, 'yuyu-repair-pending-');
  store.onServerRemoved = async () => { throw new Error('locked'); };
  assert.ok(await store.removeCompanyServer(company.id));
  const broken = wired.prefs.get('registryJson').slice(0, 40);
  wired.prefs.set('registryJson', broken);
  wired.bundle = managedSettings({ lockedInstanceOrigin: COMPANY_A_ORIGIN });
  const current = restart(wired, dir, wired.readManagedPolicy());
  assert.equal(current.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false);
  const cleared = [];
  let locked = true;
  current.onServerRemoved = async scope => {
    cleared.push(scope);
    if (locked) throw new Error('busy');
  };
  assert.equal((await current.probeCompanyServer(COMPANY_B_ORIGIN)).error, 'managed_locked');
  wired.probeQueue.push(() => probe);
  assert.equal((await current.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'cleanup_pending');
  assert.deepEqual(cleared, [company.id]);
  locked = false;
  await addCompany(wired, current, probe, COMPANY_A_ORIGIN);
  assert.deepEqual(cleared, [company.id, company.id]);
  assert.ok([...wired.prefs.values()].includes(broken));
  assert.equal(restart(wired, dir, wired.readManagedPolicy()).switchInstance(kit.OFFICIAL_INSTANCE_ID).ok, false);
});

test('a registry copy gives old addresses only to removal, never to sign-in', async t => {
  const { wired, dir, store, company } = await wiredWithCompany(t, 'yuyu-repair-addresses-');
  const other = await addCompany(wired, store,
    await companyProbe(dir, 'unrelated', COMPANY_B_ORIGIN, COMPANY_B_ID), COMPANY_B_ORIGIN);
  wired.prefs.set('registryJson', '');
  const current = restart(wired, dir);
  assert.ok(current.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok);
  assert.deepEqual(current.listInstances().map(item => item.id), [kit.OFFICIAL_INSTANCE_ID]);
  const origin = 'https://moved.shanque.example';
  const moved = await addCompany(wired, current, await companyProbe(dir, 'moved', origin, COMPANY_A_ID), origin);
  const scope = current.activeScopeKey();
  assert.notEqual(scope, moved.id);
  const again = restart(wired, dir);
  const removed = [];
  again.onServerRemoved = async id => { removed.push(id); };
  assert.ok(await again.removeCompanyServer(moved.id));
  assert.deepEqual(new Set(removed), new Set([scope, company.id, moved.id]));
  assert.ok(!removed.includes(other.id));
});

test('an isolated company with only its new directory pending still matches a fresh probe by address', async t => {
  const { wired, dir, company, probe } = await wiredWithCompany(t, 'yuyu-repair-retry-');
  wired.prefs.set('registryJson', '');
  const current = restart(wired, dir);
  await addCompany(wired, current, probe, COMPANY_A_ORIGIN);
  const scope = current.activeScopeKey();
  assert.notEqual(scope, company.id);
  current.onServerRemoved = async id => { if (id === scope) throw new Error('busy'); };
  assert.ok(await current.removeCompanyServer(company.id));
  const key = 'registryJson.' + wired.prefs.get('registryRepair');
  const saved = JSON.parse(wired.prefs.get(key));
  assert.deepEqual(saved.pendingRemovals, [scope]);
  assert.equal(saved.removalInstallations[scope], COMPANY_A_ID);
  // The older retry format names only directories. A probe still knows the origin and installation.
  delete saved.removalInstallations;
  const byDirectory = JSON.stringify(saved);
  assert.ok(new kit.InstanceRegistry().restoreFromJson(byDirectory));
  wired.prefs.set(key, byDirectory);
  wired.prefs.set('registryCopy', byDirectory);
  const again = restart(wired, dir);
  const attempts = [];
  let locked = true;
  again.onServerRemoved = async id => {
    attempts.push(id);
    if (locked) throw new Error('busy');
  };
  wired.probeQueue.push(() => probe);
  assert.equal((await again.probeCompanyServer(COMPANY_A_ORIGIN)).error, 'cleanup_pending');
  assert.deepEqual(attempts, [scope]);
  locked = false;
  await addCompany(wired, again, probe, COMPANY_A_ORIGIN);
  assert.deepEqual(attempts, [scope, scope]);
  assert.equal(again.activeScopeKey(), scope);
});

test('an official-only selection keeps the original registry keys', async t => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'yuyu-official-only-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wired = createWiredInstances();
  const store = restart(wired, dir);
  store.markServerChosen();
  assert.ok(store.switchInstance(kit.OFFICIAL_INSTANCE_ID).ok);
  assert.deepEqual([...wired.prefs.keys()].sort(), ['registryJson', 'serverChosen']);
  assert.equal(store.hasCompanyStorage(), false);
});
