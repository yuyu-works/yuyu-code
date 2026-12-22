import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompanyInstanceRecord,
  canonicalizeCompanyServerOrigin,
  compareStableVersion,
  computeInstanceScopeKey,
  createOfficialInstanceRecord,
  InstanceRegistry,
  isClientVersionBelowMinimum,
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

  const fromQr = parseCompanyServerInput('yuyu://server?url=https%3A%2F%2Fyuyu.shanque.example&fingerprint=abcd1234&sha256=deadbeef&name=%E5%B1%B1%E9%9B%80');
  assert.equal(fromQr.originRaw, 'https://yuyu.shanque.example');
  assert.equal(fromQr.suggestedFingerprint, '');
  assert.equal(fromQr.suggestedName, '山雀');
  assert.equal(fromQr.fromDeepLink, true);
});

test('parseInstanceDiscovery validates C1 contract and rejects malformed, cross-origin, or invalid policy docs', () => {
  const ok = parseInstanceDiscovery(sampleDiscoveryJson(), COMPANY_ORIGIN_A);
  assert.equal(ok.ok, true);
  assert.equal(ok.document.instanceId, INSTANCE_UUID_A);
  assert.equal(ok.document.mode, 'self-hosted');
  assert.equal(ok.document.egress, 'internal');
  assert.equal(ok.document.recovery, 'company-optional');
  assert.equal(ok.document.minimumClientVersion, '0.1.20');
  assert.equal(ok.document.identityProviders[0].start, '/api/auth/oidc/start');

  // Reject wrong schemaVersion
  assert.equal(parseInstanceDiscovery(sampleDiscoveryJson({ schemaVersion: 2 }), COMPANY_ORIGIN_A).error, 'unsupported_schema');
  // Accept #603 policy field names (policyVersion, allowPublicUpdates, allowOfficialMarketplace, allowSiteIcons, disallowPersonalSpace)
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
    assert.equal(check.restoreFromJson(JSON.stringify(tampered)), true);
    assert.equal(check.listInstances().length, 1, 'tampered company record must be dropped on restore');
    assert.equal(check.activeInstance().id, OFFICIAL_INSTANCE_ID);
  }
});
