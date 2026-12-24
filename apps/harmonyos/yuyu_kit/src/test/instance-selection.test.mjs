import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompanyInstanceRecord,
  canonicalizeCompanyServerOrigin,
  compareStableVersion,
  computeInstanceScopeKey,
  createOfficialInstanceRecord,
  encodeBase64,
  generateTeamDevice,
  InstanceRegistry,
  isClientVersionBelowMinimum,
  MAX_SAVED_COMPANY_INSTANCES,
  OFFICIAL_INSTANCE_ID,
  OFFICIAL_INSTANCE_ORIGIN,
  parseCompanyServerInput,
  parseInstanceDiscovery,
  shortInstanceCode,
  storageScopeKeyForInstance,
  TEAM_INSTANCES,
} from '../main/ets/index.ts';

const INSTANCE_UUID_A = '550e8400-e29b-41d4-a716-446655440001';
const INSTANCE_UUID_B = '550e8400-e29b-41d4-a716-446655440002';
const COMPANY_ORIGIN_A = 'https://yuyu.shanque.example';
const COMPANY_ORIGIN_B = 'https://code.othercorp.example:8443';

function sampleCertRecord(seed = 'a') {
  return {
    fingerprintSha256: seed.repeat(64),
    spkiPin: 'A'.repeat(43),
    issuer: 'Shanque Internal Root CA',
    subject: 'yuyu.shanque.example',
    sans: ['yuyu.shanque.example'],
    notBeforeMs: 1_700_000_000_000,
    notAfterMs: 1_900_000_000_000,
    trustMode: 'pinned',
    trustedAtMs: 1_750_000_000_000,
    verifiedOutOfBand: true,
  };
}

function sampleDiscoveryJson(overrides = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    instanceId: INSTANCE_UUID_A,
    mode: 'self-hosted',
    name: '山雀内网',
    identityProviders: [
      {
        type: 'oidc',
        issuer: 'https://login.shanque.example',
        start: '/api/auth/oidc/start',
      },
    ],
    endpoints: {
      account: COMPANY_ORIGIN_A,
      token: '/api/oauth/token',
      revoke: '/api/oauth/revoke',
      me: '/api/v1/me',
    },
    minimumClientVersion: '0.1.20',
    modules: ['account'],
    egress: 'internal',
    recovery: 'company-optional',
    ...overrides,
  });
}

test('canonicalizeCompanyServerOrigin normalizes valid HTTPS origins and rejects unsafe or official URLs', () => {
  assert.deepEqual(canonicalizeCompanyServerOrigin('  HTTPS://Yuyu.Shanque.Example:443/  '), {
    ok: true,
    origin: 'https://yuyu.shanque.example',
    host: 'yuyu.shanque.example',
    port: 443,
  });
  assert.deepEqual(canonicalizeCompanyServerOrigin('https://code.corp.internal:8443'), {
    ok: true,
    origin: 'https://code.corp.internal:8443',
    host: 'code.corp.internal',
    port: 8443,
  });
  assert.deepEqual(canonicalizeCompanyServerOrigin('https://[fd00::1]:9443'), {
    ok: true,
    origin: 'https://[fd00::1]:9443',
    host: 'fd00::1',
    port: 9443,
  });

  assert.equal(canonicalizeCompanyServerOrigin('').error, 'empty');
  assert.equal(canonicalizeCompanyServerOrigin('http://yuyu.shanque.example').error, 'not_https');
  assert.equal(canonicalizeCompanyServerOrigin('ftp://yuyu.shanque.example').error, 'not_https');
  assert.equal(canonicalizeCompanyServerOrigin('not-a-url').error, 'invalid_url');
  assert.equal(canonicalizeCompanyServerOrigin('hello world').error, 'invalid_url');
  assert.deepEqual(canonicalizeCompanyServerOrigin('yuyu.shanque.example'), {
    ok: true,
    origin: 'https://yuyu.shanque.example',
    host: 'yuyu.shanque.example',
    port: 443,
  });
  assert.deepEqual(canonicalizeCompanyServerOrigin('yuyu.shanque.example:8443'), {
    ok: true,
    origin: 'https://yuyu.shanque.example:8443',
    host: 'yuyu.shanque.example',
    port: 8443,
  });
  assert.equal(canonicalizeCompanyServerOrigin('https://user:pass@yuyu.shanque.example').error, 'has_credentials');
  assert.equal(canonicalizeCompanyServerOrigin('https://yuyu.shanque.example/api/v1/instance').error, 'has_path_or_query');
  assert.equal(canonicalizeCompanyServerOrigin('https://yuyu.shanque.example?foo=bar').error, 'has_path_or_query');
  assert.equal(canonicalizeCompanyServerOrigin('https://yuyu.shanque.example#frag').error, 'has_path_or_query');

  for (const official of [
    'https://code.anzhiyu.com',
    'https://yuyu-code-relay.anzhiyu.com',
    'https://yuyu-code-download.anzhiyu.com',
    'https://sub.code.anzhiyu.com',
    'https://kettu.sh',
  ]) {
    const res = canonicalizeCompanyServerOrigin(official);
    assert.equal(res.ok, false, `expected official domain rejected: ${official}`);
    assert.equal(res.error, 'official_domain');
  }
});

test('TEAM_INSTANCES feature flag defaults to false before backend rollout', () => {
  assert.equal(TEAM_INSTANCES, false);
});

test('parseCompanyServerInput extracts origin and strips fingerprints from external yuyu:// deep links', () => {
  assert.deepEqual(parseCompanyServerInput('https://yuyu.shanque.example'), {
    originRaw: 'https://yuyu.shanque.example',
    suggestedFingerprint: '',
    suggestedName: '',
    fromDeepLink: false,
    badConfig: false,
  });

  const fromJson = parseCompanyServerInput(JSON.stringify({
    url: 'https://yuyu.shanque.example',
    fingerprint: 'aa:bb:cc',
    name: '山雀内网',
  }));
  assert.equal(fromJson.originRaw, 'https://yuyu.shanque.example');
  assert.equal(fromJson.suggestedFingerprint, 'aa:bb:cc');
  assert.equal(fromJson.suggestedName, '山雀内网');
  assert.equal(fromJson.fromDeepLink, false);
  assert.equal(fromJson.badConfig, false);

  // Malformed or incomplete pasted JSON setup text flags badConfig for errorBadConfigText
  assert.equal(parseCompanyServerInput('{"url":"bad"}').badConfig, true);
  assert.equal(parseCompanyServerInput('{"foo":"bar"}').badConfig, true);
  assert.equal(parseCompanyServerInput('{"url":"https://yuyu.shanque.example"').badConfig, true);

  const fromQr = parseCompanyServerInput('yuyu://server?url=https%3A%2F%2Fyuyu.shanque.example&fingerprint=abcd1234&sha256=deadbeef&name=%E5%B1%B1%E9%9B%80');
  assert.equal(fromQr.originRaw, 'https://yuyu.shanque.example');
  assert.equal(fromQr.suggestedFingerprint, '');
  assert.equal(fromQr.suggestedName, '山雀');
  assert.equal(fromQr.fromDeepLink, true);
  assert.equal(fromQr.badConfig, false);
});

test('parseInstanceDiscovery validates discovery contract and rejects malformed, cross-origin, or invalid policy docs', () => {
  const ok = parseInstanceDiscovery(sampleDiscoveryJson(), COMPANY_ORIGIN_A);
  assert.equal(ok.ok, true);
  assert.equal(ok.document.instanceId, INSTANCE_UUID_A);
  assert.equal(ok.document.mode, 'self-hosted');
  assert.equal(ok.document.egress, 'internal');
  assert.equal(ok.document.recovery, 'company-optional');
  assert.equal(ok.document.minimumClientVersion, '0.1.20');
  assert.equal(ok.document.identityProviders[0].start, '/api/auth/oidc/start');

  // Renews sign-ins only when it says so, in the one way this app knows
  assert.equal(ok.document.renewsSignIns, false);
  for (const [session, renews] of [[{ renewal: 'idp' }, true], [{ renewal: 'other' }, false], [{}, false], [null, false]]) {
    const { document } = parseInstanceDiscovery(sampleDiscoveryJson({ session }), COMPANY_ORIGIN_A);
    assert.equal(document.renewsSignIns, renews);
  }

  // Reject wrong schemaVersion
  assert.equal(parseInstanceDiscovery(sampleDiscoveryJson({ schemaVersion: 2 }), COMPANY_ORIGIN_A).error, 'unsupported_schema');
  // Accept extended policy field names (policyVersion, allowPublicUpdates, allowOfficialMarketplace, allowSiteIcons, disallowPersonalSpace)
  const withSharedPolicy = parseInstanceDiscovery(
    sampleDiscoveryJson({
      policy: {
        policyVersion: 5,
        minimumClientVersion: '0.2.5',
        disallowPersonalSpace: true,
        allowPublicUpdates: false,
        allowOfficialMarketplace: false,
        allowSiteIcons: false,
        requiredCapabilities: ['egress-internal', 'cert-pinning', 'min-client-version'],
      },
    }),
    COMPANY_ORIGIN_A,
  );
  assert.equal(withSharedPolicy.ok, true);
  assert.equal(withSharedPolicy.document.policy.policyVersion, 5);
  assert.equal(withSharedPolicy.document.minimumClientVersion, '0.2.5');
  assert.equal(withSharedPolicy.document.policy.allowPersonalMode, false);
  assert.equal(withSharedPolicy.document.policy.allowPublicUpdateCheck, false);
  assert.equal(withSharedPolicy.document.policy.allowPublicMarketplace, false);
  assert.equal(withSharedPolicy.document.policy.allowExternalSiteIcons, false);
  // Reject non-UUID instanceId
  assert.equal(parseInstanceDiscovery(sampleDiscoveryJson({ instanceId: 'not-a-uuid' }), COMPANY_ORIGIN_A).error, 'invalid_instance_id');
  // Reject cross-origin endpoints.account (anti-spoof)
  assert.equal(
    parseInstanceDiscovery(
      sampleDiscoveryJson({
        endpoints: {
          account: 'https://attacker.example',
          token: '/api/oauth/token',
          revoke: '/api/oauth/revoke',
          me: '/api/v1/me',
        },
      }),
      COMPANY_ORIGIN_A,
    ).error,
    'origin_mismatch',
  );
  // Reject unsafe path traversal or full URL in token path
  assert.equal(
    parseInstanceDiscovery(
      sampleDiscoveryJson({
        endpoints: {
          account: COMPANY_ORIGIN_A,
          token: 'https://evil.example/token',
          revoke: '/api/oauth/revoke',
          me: '/api/v1/me',
        },
      }),
      COMPANY_ORIGIN_A,
    ).error,
    'invalid_endpoints',
  );
  // Product invariant: hosted mode CANNOT advertise company-optional recovery
  assert.equal(
    parseInstanceDiscovery(
      sampleDiscoveryJson({
        mode: 'hosted',
        egress: 'hosted',
        recovery: 'company-optional',
        endpoints: {
          account: OFFICIAL_INSTANCE_ORIGIN,
          token: '/api/oauth/token',
          revoke: '/api/oauth/revoke',
          me: '/api/v1/me',
        },
      }),
      OFFICIAL_INSTANCE_ORIGIN,
    ).error,
    'hosted_company_recovery_forbidden',
  );
  // Self-hosted must include OIDC provider with HTTPS issuer
  assert.equal(parseInstanceDiscovery(sampleDiscoveryJson({ identityProviders: [] }), COMPANY_ORIGIN_A).error, 'invalid_providers');
  assert.equal(
    parseInstanceDiscovery(
      sampleDiscoveryJson({
        identityProviders: [{ type: 'oidc', issuer: 'http://insecure.example', start: '/api/auth/oidc/start' }],
      }),
      COMPANY_ORIGIN_A,
    ).error,
    'invalid_providers',
  );
  // Invalid minimumClientVersion rejected
  assert.equal(parseInstanceDiscovery(sampleDiscoveryJson({ minimumClientVersion: '0.1.0-beta.1' }), COMPANY_ORIGIN_A).error, 'invalid_version');
  // Missing 'account' module rejected
  assert.equal(parseInstanceDiscovery(sampleDiscoveryJson({ modules: ['relay'] }), COMPANY_ORIGIN_A).error, 'invalid_modules');

  // Fail-closed: ANY malformed policy block MUST reject the entire discovery document
  for (const badPolicy of [
    'corrupted',
    null,
    [],
    {},
    { policyVersion: 0 },
    { policyVersion: -1 },
    { policyVersion: '2' },
    { policyVersion: 2, expiresAt: 'not-a-date' },
    { policyVersion: 2, expiresAt: -100 },
    { policyVersion: 2, expiresAt: null },
    { policyVersion: 2, minimumClientVersion: 'bad-ver' },
    { policyVersion: 2, allowPublicUpdates: 'yes' },
    { policyVersion: 2, disallowPersonalSpace: 1 },
    { policyVersion: 2, allowedRelayOrigins: ['http://insecure.example'] },
    { policyVersion: 2, requiredCapabilities: [123] },
    { policyVersion: 2, retentionDays: { tasks: 0, audit: 30 } },
  ]) {
    const res = parseInstanceDiscovery(sampleDiscoveryJson({ policy: badPolicy }), COMPANY_ORIGIN_A);
    assert.equal(res.ok, false, `expected malformed policy rejected: ${JSON.stringify(badPolicy)}`);
    assert.equal(res.error, 'invalid_policy', `expected invalid_policy for: ${JSON.stringify(badPolicy)}`);
  }
});

test('parseInstanceDiscovery reads the keys that sign the receipts of teams', async () => {
  const [now, before] = await Promise.all([generateTeamDevice(), generateTeamDevice()]);
  const read = (overrides) => parseInstanceDiscovery(sampleDiscoveryJson(overrides), COMPANY_ORIGIN_A);
  const receiptPk = encodeBase64(now.sign);
  const old = encodeBase64(before.sign);

  // A server without teams names none
  assert.deepEqual(read({}).document.receiptKeys, []);
  // The key in use comes first, and one named twice counts once
  assert.deepEqual(read({ receiptPk, receiptVerifyKeys: [old, receiptPk] }).document.receiptKeys, [receiptPk, old]);

  for (const wrong of [
    { receiptPk: '' },
    { receiptPk: null },
    { receiptPk: receiptPk.slice(0, -1) },
    { receiptPk: ` ${receiptPk}` },
    // No signature by the all-zero key says anything
    { receiptPk: encodeBase64(new Uint8Array(32)) },
    { receiptPk, receiptVerifyKeys: old },
    { receiptPk, receiptVerifyKeys: [old, 'x'] },
    { receiptPk, receiptVerifyKeys: new Array(65).fill(old) },
  ]) {
    assert.equal(read(wrong).error, 'invalid_receipt_keys', JSON.stringify(wrong));
  }
});

test('version floor comparisons handle stable SemVer accurately', () => {
  assert.equal(compareStableVersion('0.1.21', '0.1.20'), 1);
  assert.equal(compareStableVersion('0.1.21', '0.1.21'), 0);
  assert.equal(compareStableVersion('0.1.19', '0.1.20'), -1);
  assert.equal(compareStableVersion('1.0.0', '0.99.99'), 1);
  assert.equal(isClientVersionBelowMinimum('0.1.20', '0.1.21'), true);
  assert.equal(isClientVersionBelowMinimum('0.1.21', '0.1.21'), false);
  assert.equal(isClientVersionBelowMinimum('0.2.0', '0.1.21'), false);
  assert.equal(isClientVersionBelowMinimum('0.1.0', '0.0.0'), false);
});

test('InstanceRegistry manages isolated scopes, immutable instanceId, managed locks, removal, and persistence', () => {
  const official = createOfficialInstanceRecord();
  assert.equal(storageScopeKeyForInstance(official), OFFICIAL_INSTANCE_ID);

  const scopeA = computeInstanceScopeKey(COMPANY_ORIGIN_A, INSTANCE_UUID_A);
  const scopeA2 = computeInstanceScopeKey(COMPANY_ORIGIN_A, INSTANCE_UUID_B);
  const scopeB = computeInstanceScopeKey(COMPANY_ORIGIN_B, INSTANCE_UUID_B);
  assert.match(scopeA, /^inst_[0-9a-f]{24}$/);
  assert.notEqual(scopeA, OFFICIAL_INSTANCE_ID);
  assert.notEqual(scopeA, scopeA2);
  assert.notEqual(scopeA, scopeB);
  assert.equal(shortInstanceCode(INSTANCE_UUID_A), '550E-0001');

  const parsedA = parseInstanceDiscovery(sampleDiscoveryJson(), COMPANY_ORIGIN_A);
  assert.equal(parsedA.ok, true);
  const recordA = buildCompanyInstanceRecord(parsedA.document, sampleCertRecord('a'), 1000);

  const parsedB = parseInstanceDiscovery(
    sampleDiscoveryJson({
      instanceId: INSTANCE_UUID_B,
      name: 'Other Corp',
      endpoints: {
        account: COMPANY_ORIGIN_B,
        token: '/api/oauth/token',
        revoke: '/api/oauth/revoke',
        me: '/api/v1/me',
      },
    }),
    COMPANY_ORIGIN_B,
  );
  assert.equal(parsedB.ok, true);
  const recordB = buildCompanyInstanceRecord(parsedB.document, sampleCertRecord('b'), 2000);

  const registry = new InstanceRegistry();
  assert.equal(registry.activeInstance().id, OFFICIAL_INSTANCE_ID);

  // Add A and B
  const addA = registry.upsertCompanyInstance(recordA);
  assert.equal(addA.ok, true);
  assert.equal(addA.replacedExisting, false);
  const addB = registry.upsertCompanyInstance(recordB);
  assert.equal(addB.ok, true);

  // Same origin reporting a DIFFERENT instanceId MUST be rejected
  const swappedDoc = parseInstanceDiscovery(
    sampleDiscoveryJson({ instanceId: INSTANCE_UUID_B }),
    COMPANY_ORIGIN_A,
  );
  assert.equal(swappedDoc.ok, true);
  const swappedRecord = buildCompanyInstanceRecord(swappedDoc.document, sampleCertRecord('c'), 3000);
  const swapAttempt = registry.upsertCompanyInstance(swappedRecord);
  assert.equal(swapAttempt.ok, false);
  assert.equal(swapAttempt.error, 'instance_id_changed');

  // Updating same origin + same instanceId (cert rotation) preserves addedAtMs
  const rotatedA = buildCompanyInstanceRecord(parsedA.document, sampleCertRecord('d'), 4000);
  const rotateRes = registry.upsertCompanyInstance(rotatedA);
  assert.equal(rotateRes.ok, true);
  assert.equal(rotateRes.replacedExisting, true);
  assert.equal(rotateRes.record.addedAtMs, 1000);
  assert.equal(rotateRes.record.certificate.fingerprintSha256, 'd'.repeat(64));

  // Switching instances reports exact scope transitions
  const toA = registry.select(recordA.id);
  assert.equal(toA.ok, true);
  assert.equal(toA.previousScope, OFFICIAL_INSTANCE_ID);
  assert.equal(toA.nextScope, scopeA);

  const toB = registry.select(recordB.id);
  assert.equal(toB.ok, true);
  assert.equal(toB.previousScope, scopeA);
  assert.equal(toB.nextScope, scopeB);

  // Managed device lock prevents switching away or removing locked server
  assert.equal(registry.setManagedLock(recordA.id), true);
  assert.equal(registry.activeInstance().id, recordA.id);
  assert.equal(registry.select(OFFICIAL_INSTANCE_ID).ok, false);
  assert.equal(registry.select(OFFICIAL_INSTANCE_ID).error, 'managed_locked');
  assert.equal(registry.remove(recordA.id).removed, false);

  // Persistence round-trip preserves active server, cert trust, and managed lock
  const json = registry.serialize();
  const restored = new InstanceRegistry();
  assert.equal(restored.restoreFromJson(json), true);
  assert.equal(restored.activeInstance().id, recordA.id);
  assert.equal(restored.isManagedLocked(), true);
  assert.equal(restored.listInstances().length, 3);

  // Unlock and remove active server -> switches cleanly back to Official
  assert.equal(restored.setManagedLock(null), true);
  const removedA = restored.remove(recordA.id);
  assert.equal(removedA.removed, true);
  assert.equal(removedA.removedScope, scopeA);
  assert.equal(removedA.transition.nextScope, OFFICIAL_INSTANCE_ID);
  assert.equal(restored.activeInstance().id, OFFICIAL_INSTANCE_ID);
  assert.equal(restored.remove(OFFICIAL_INSTANCE_ID).removed, false);

  // Fresh device: setManagedLock succeeds BEFORE the designated server is saved and blocks other origins
  const fresh = new InstanceRegistry();
  assert.equal(fresh.setManagedLock(recordA.id, COMPANY_ORIGIN_A), true);
  assert.equal(fresh.isManagedLocked(), true);
  assert.equal(fresh.managedLockedOrigin(), COMPANY_ORIGIN_A);
  assert.equal(fresh.upsertCompanyInstance(recordB).ok, false);
  assert.equal(fresh.upsertCompanyInstance(recordA).ok, true);
  assert.equal(fresh.select(recordA.id).ok, true);
  assert.equal(fresh.select(OFFICIAL_INSTANCE_ID).error, 'managed_locked');
});

test('InstanceRegistry.restoreFromJson rejects tampered persisted endpoints, issuers, or egress', () => {
  const parsedA = parseInstanceDiscovery(sampleDiscoveryJson(), COMPANY_ORIGIN_A);
  assert.equal(parsedA.ok, true);
  const recordA = buildCompanyInstanceRecord(parsedA.document, sampleCertRecord('a'), 1000);
  const registry = new InstanceRegistry();
  assert.equal(registry.upsertCompanyInstance(recordA).ok, true);
  assert.equal(registry.select(recordA.id).ok, true);
  const basePayload = JSON.parse(registry.serialize());

  for (const mutate of [
    (rec) => { rec.oidcStartPath = 'https://evil.example/phish'; },
    (rec) => { rec.tokenPath = '//evil.example/token'; },
    (rec) => { rec.oidcIssuer = 'http://insecure.example'; },
    (rec) => { rec.egress = 'hosted'; },
    (rec) => { rec.modules = ['relay']; },
  ]) {
    const tampered = structuredClone(basePayload);
    const target = tampered.instances.find((item) => item.id === recordA.id);
    mutate(target);
    const check = new InstanceRegistry();
    const res = check.restoreFromJsonDetailed(JSON.stringify(tampered));
    assert.equal(res.ok, false, 'losing the previously active company record MUST report restore failure');
    assert.equal(res.error, 'active_instance_lost');
    assert.equal(res.lostActiveId, recordA.id);
    assert.equal(check.listInstances().length, 1, 'tampered company record must be dropped on restore');
  }
});

test('InstanceRegistry enforces unified 31-company cap and never silently evicts active company on restore', () => {
  const reg = new InstanceRegistry();
  const makeRec = (idx) => {
    const hex = idx.toString(16).padStart(4, '0');
    const uuid = `550e8400-e29b-41d4-a716-44665544${hex}`;
    const origin = `https://corp-${idx}.example`;
    const parsed = parseInstanceDiscovery(
      sampleDiscoveryJson({
        instanceId: uuid,
        name: `Corp ${idx}`,
        endpoints: { account: origin, token: '/api/oauth/token', revoke: '/api/oauth/revoke', me: '/api/v1/me' },
      }),
      origin,
    );
    assert.equal(parsed.ok, true);
    return buildCompanyInstanceRecord(parsed.document, sampleCertRecord('a'), 1000 + idx);
  };

  let lastRec = null;
  for (let i = 1; i <= MAX_SAVED_COMPANY_INSTANCES; i++) {
    lastRec = makeRec(i);
    assert.equal(reg.upsertCompanyInstance(lastRec).ok, true, `server #${i} should be saved`);
  }
  // 32nd company server is explicitly refused at write time (unified cap with restore)
  const overflow = makeRec(MAX_SAVED_COMPANY_INSTANCES + 1);
  const overflowRes = reg.upsertCompanyInstance(overflow);
  assert.equal(overflowRes.ok, false);
  assert.equal(overflowRes.error, 'limit_reached');

  // Active 31st server survives round-trip restore
  assert.equal(reg.select(lastRec.id).ok, true);
  const restored = new InstanceRegistry();
  const restoredRes = restored.restoreFromJsonDetailed(reg.serialize());
  assert.equal(restoredRes.ok, true);
  assert.equal(restored.activeInstance().id, lastRec.id);

  // Even if legacy JSON on disk contains 32 company entries with #32 active, restore prioritizes activeId!
  const legacyPayload = JSON.parse(reg.serialize());
  legacyPayload.instances.push(overflow);
  legacyPayload.activeId = overflow.id;
  const legacyRestored = new InstanceRegistry();
  const legacyRes = legacyRestored.restoreFromJsonDetailed(JSON.stringify(legacyPayload));
  assert.equal(legacyRes.ok, true);
  assert.equal(legacyRestored.activeInstance().id, overflow.id);
});
