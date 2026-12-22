import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompanyInstanceRecord,
  createOfficialInstanceRecord,
  evaluateInstancePolicy,
  isOfficialOrPublicFallbackHost,
  isOutboundUrlAllowed,
  parseInstanceDiscovery,
  parseManagedDevicePolicyJson,
} from '../main/ets/index.ts';

const NOW_MS = Date.parse('2026-12-22T00:00:00Z');
const COMPANY_ORIGIN = 'https://yuyu.shanque.example';
const INSTANCE_UUID = '550e8400-e29b-41d4-a716-446655440099';

function makeCompanyRecord(overrides = {}) {
  const doc = parseInstanceDiscovery(
    JSON.stringify({
      schemaVersion: 1,
      instanceId: INSTANCE_UUID,
      mode: 'self-hosted',
      name: '山雀内网',
      identityProviders: [
        { type: 'oidc', issuer: 'https://login.shanque.example', start: '/api/auth/oidc/start' },
      ],
      endpoints: {
        account: COMPANY_ORIGIN,
        token: '/api/oauth/token',
        revoke: '/api/oauth/revoke',
        me: '/api/v1/me',
      },
      minimumClientVersion: '0.1.20',
      modules: ['account'],
      egress: 'internal',
      recovery: 'company-optional',
      ...overrides,
    }),
    COMPANY_ORIGIN,
  );
  assert.equal(doc.ok, true);
  return buildCompanyInstanceRecord(
    doc.document,
    {
      fingerprintSha256: 'a'.repeat(64),
      spkiPin: 'B'.repeat(43),
      issuer: 'Shanque CA',
      subject: 'yuyu.shanque.example',
      sans: ['yuyu.shanque.example'],
      notBeforeMs: NOW_MS - 10_000,
      notAfterMs: NOW_MS + 10_000_000,
      trustMode: 'pinned',
      trustedAtMs: NOW_MS,
      verifiedOutOfBand: true,
    },
    NOW_MS,
  );
}

test('private company instance enforces hard zero-public-egress invariants even if server policy tries to widen them', () => {
  const company = makeCompanyRecord({
    policy: {
      version: 3,
      allowOfficialRelay: true,
      allowPublicMarketplace: true,
      allowPublicUpdateCheck: true,
      allowExternalAvatars: true,
      allowExternalSiteIcons: true,
      allowVendorPush: true,
    },
  });

  const policy = evaluateInstancePolicy(company, '0.1.21', NOW_MS);
  assert.equal(policy.isPrivateInstance, true);
  assert.equal(policy.policyBlocked, false);
  assert.equal(policy.allowOfficialAccount, false);
  assert.equal(policy.allowOfficialRelay, false);
  assert.equal(policy.allowPublicUpdateCheck, false);
  assert.equal(policy.allowPublicMarketplace, false);
  assert.equal(policy.allowExternalAvatars, false);
  assert.equal(policy.allowExternalSiteIcons, false);
  assert.equal(policy.allowVendorPush, false);
  assert.equal(policy.allowOfficialWebsiteLinks, false);
  assert.equal(policy.allowDaemonDelegation, false);
  assert.equal(policy.allowDeviceListManagement, false);
});

test('policy evaluator enforces minimumClientVersion, expiry, rollback, unsupported capability, and managed narrowing', () => {
  const company = makeCompanyRecord({ minimumClientVersion: '0.2.0' });
  const tooOld = evaluateInstancePolicy(company, '0.1.21', NOW_MS);
  assert.equal(tooOld.clientUpgradeRequired, true);
  assert.equal(tooOld.policyBlocked, true);
  assert.ok(tooOld.policyBlockReasons.includes('client_upgrade_required'));

  const expired = makeCompanyRecord({
    policy: { version: 2, expiresAt: NOW_MS - 1 },
  });
  const expiredEval = evaluateInstancePolicy(expired, '0.1.21', NOW_MS);
  assert.equal(expiredEval.policyBlocked, true);
  assert.ok(expiredEval.policyBlockReasons.includes('policy_expired'));

  const rolledBack = evaluateInstancePolicy(expired, '0.1.21', NOW_MS - 5000, {
    previousPolicyVersion: 5,
  });
  assert.equal(rolledBack.policyBlocked, true);
  assert.ok(rolledBack.policyBlockReasons.includes('policy_version_rollback'));

  const unsupported = makeCompanyRecord({
    policy: { version: 2, requiredCapabilities: ['quantum-envelope-v99'] },
  });
  const capEval = evaluateInstancePolicy(unsupported, '0.1.21', NOW_MS);
  assert.equal(capEval.policyBlocked, true);
  assert.ok(capEval.policyBlockReasons.includes('policy_unsupported_capability'));
  assert.deepEqual(capEval.unsupportedCapabilities, ['quantum-envelope-v99']);

  // Certificate changed at runtime blocks policy
  const certAlertEval = evaluateInstancePolicy(makeCompanyRecord(), '0.1.21', NOW_MS, {
    certificateChanged: true,
  });
  assert.equal(certAlertEval.policyBlocked, true);
  assert.ok(certAlertEval.policyBlockReasons.includes('certificate_changed'));

  // Local managed override narrows official hosted mode
  const official = createOfficialInstanceRecord();
  const narrowed = evaluateInstancePolicy(official, '0.1.21', NOW_MS, {
    managedPolicy: {
      policyVersion: 1,
      allowOfficialMarketplace: false,
      allowPublicUpdates: false,
      allowSiteIcons: false,
    },
  });
  assert.equal(narrowed.allowPublicMarketplace, false);
  assert.equal(narrowed.allowPublicUpdateCheck, false);
  assert.equal(narrowed.allowExternalSiteIcons, false);
  assert.equal(narrowed.allowOfficialRelay, true);
});

test('outbound URL firewall guarantees ZERO requests to official or public fallback domains under private instance', () => {
  const company = makeCompanyRecord({
    policy: {
      version: 1,
      allowedRelayOrigins: ['https://relay.shanque.example'],
    },
  });
  const privatePolicy = evaluateInstancePolicy(company, '0.1.21', NOW_MS);

  const forbiddenUrls = [
    ['https://code.anzhiyu.com/api/v1/me', 'account_api'],
    ['https://code.anzhiyu.com/signin/app/', 'oidc_browser'],
    ['https://yuyu-code-relay.anzhiyu.com/v1/regions', 'official_relay'],
    ['https://hk.yuyu-code-relay.anzhiyu.com/v1/ping', 'official_relay'],
    ['https://yuyu-code-download.anzhiyu.com/harmonyos/latest.json', 'update_check'],
    ['https://api.github.com/repos/yuyu-works/yuyu-code/releases/latest', 'update_check'],
    ['https://github.com/yuyu-works/yuyu-code/releases', 'update_check'],
    ['https://yuyu-code-push.anzhiyu.com/v1/register', 'push'],
    ['https://www.google.com/s2/favicons?domain=example.com&sz=64', 'site_icon'],
    ['https://code.anzhiyu.com/avatars/u1.png', 'avatar'],
    ['https://cdn.external.example/avatar.png', 'avatar'],
    ['https://code.anzhiyu.com/api/v1/marketplace', 'marketplace'],
    ['https://code.anzhiyu.com/account/', 'external_link'],
    ['https://yuyu-code-download.anzhiyu.com/harmonyos/latest.json', 'external_link'],
    ['https://other-corp.example/api/v1/me', 'account_api'],
    ['https://unlisted-relay.shanque.example', 'own_relay'],
  ];

  for (const [url, ctx] of forbiddenUrls) {
    const decision = isOutboundUrlAllowed(url, ctx, privatePolicy);
    assert.equal(decision.allowed, false, `private instance MUST block ${ctx} -> ${url}`);
  }

  // Same-origin company server API, OIDC start, company-hosted avatar, and allowlisted own relay ARE allowed
  assert.equal(isOutboundUrlAllowed(`${COMPANY_ORIGIN}/api/v1/me`, 'account_api', privatePolicy).allowed, true);
  assert.equal(isOutboundUrlAllowed(`${COMPANY_ORIGIN}/api/auth/oidc/start`, 'oidc_browser', privatePolicy).allowed, true);
  assert.equal(isOutboundUrlAllowed(`${COMPANY_ORIGIN}/avatars/me.png`, 'avatar', privatePolicy).allowed, true);
  assert.equal(isOutboundUrlAllowed('https://relay.shanque.example', 'own_relay', privatePolicy).allowed, true);

  // A company that lists no relay of its own allows none, whether the list is missing or empty.
  for (const overrides of [{}, { policy: { version: 1 } }, { policy: { version: 1, allowedRelayOrigins: [] } }]) {
    const unlisted = evaluateInstancePolicy(makeCompanyRecord(overrides), '0.1.21', NOW_MS);
    assert.equal(isOutboundUrlAllowed('https://relay.shanque.example', 'own_relay', unlisted).allowed, false);
  }
});

test('first-launch pre-choice onboarding blocks background official requests until user selects Official', () => {
  const official = createOfficialInstanceRecord();
  const preChoice = evaluateInstancePolicy(official, '0.1.21', NOW_MS, {
    onboardingPending: true,
  });

  assert.equal(preChoice.allowPublicUpdateCheck, false);
  assert.equal(preChoice.allowOfficialRelay, false);
  assert.equal(preChoice.allowExternalSiteIcons, false);
  assert.equal(preChoice.allowVendorPush, false);

  assert.equal(
    isOutboundUrlAllowed('https://yuyu-code-download.anzhiyu.com/harmonyos/latest.json', 'update_check', preChoice).allowed,
    false,
  );
  assert.equal(
    isOutboundUrlAllowed('https://api.github.com/repos/yuyu-works/yuyu-code/releases/latest', 'update_check', preChoice).allowed,
    false,
  );
  assert.equal(
    isOutboundUrlAllowed('https://yuyu-code-relay.anzhiyu.com/v1/regions', 'official_relay', preChoice).allowed,
    false,
  );
  assert.equal(
    isOutboundUrlAllowed('https://www.google.com/s2/favicons?domain=github.com&sz=64', 'site_icon', preChoice).allowed,
    false,
  );

  // After user selects Official Hosted, official services work normally
  const chosen = evaluateInstancePolicy(official, '0.1.21', NOW_MS, { onboardingPending: false });
  assert.equal(
    isOutboundUrlAllowed('https://yuyu-code-download.anzhiyu.com/harmonyos/latest.json', 'update_check', chosen).allowed,
    true,
  );
  assert.equal(isOfficialOrPublicFallbackHost('code.anzhiyu.com'), true);
  assert.equal(isOfficialOrPublicFallbackHost('yuyu.shanque.example'), false);

  // Managed lockedCertificateSha256 and lockedInstanceOrigin enforce fail-closed policy blocks
  const company = makeCompanyRecord();
  const matchedPin = evaluateInstancePolicy(company, '0.1.21', NOW_MS, {
    managedPolicy: {
      policyVersion: 1,
      lockedInstanceId: INSTANCE_UUID,
      lockedInstanceOrigin: COMPANY_ORIGIN,
      lockedCertificateSha256: 'a'.repeat(64),
    },
  });
  assert.equal(matchedPin.policyBlocked, false);

  const mismatchedPin = evaluateInstancePolicy(company, '0.1.21', NOW_MS, {
    managedPolicy: {
      policyVersion: 1,
      lockedInstanceId: INSTANCE_UUID,
      lockedInstanceOrigin: COMPANY_ORIGIN,
      lockedCertificateSha256: 'b'.repeat(64),
    },
  });
  assert.equal(mismatchedPin.policyBlocked, true);
  assert.ok(mismatchedPin.policyBlockReasons.includes('certificate_changed'));

  // Shared policy capability names and external_link origin allowlist (company origin + OIDC issuer only)
  const withSharedCaps = makeCompanyRecord({
    policy: {
      policyVersion: 2,
      requiredCapabilities: ['egress-internal', 'cert-pinning', 'disable-public-updates', 'disable-site-icons'],
    },
  });
  const sharedEval = evaluateInstancePolicy(withSharedCaps, '0.1.21', NOW_MS);
  assert.equal(sharedEval.policyBlocked, false);
  assert.equal(isOutboundUrlAllowed(`${COMPANY_ORIGIN}/docs`, 'external_link', sharedEval).allowed, true);
  assert.equal(isOutboundUrlAllowed('https://login.shanque.example/help', 'external_link', sharedEval).allowed, true);
  assert.equal(isOutboundUrlAllowed('https://gravatar.com/avatar/123', 'external_link', sharedEval).allowed, false);
  assert.equal(isOutboundUrlAllowed('https://public-unrelated.example/', 'external_link', sharedEval).allowed, false);

  // Blocked policy (cert mismatch, malformed managed fingerprint, corrupted MDM, registry recovery) blocks account_api & oidc_browser too
  assert.equal(isOutboundUrlAllowed(`${COMPANY_ORIGIN}/api/v1/me`, 'account_api', mismatchedPin).allowed, false);
  assert.equal(isOutboundUrlAllowed(`${COMPANY_ORIGIN}/api/auth/oidc/start`, 'oidc_browser', mismatchedPin).allowed, false);

  const malformedFpPolicy = evaluateInstancePolicy(company, '0.1.21', NOW_MS, {
    managedPolicy: { policyVersion: 1, lockedCertificateSha256: 'not-valid-hex' },
  });
  assert.equal(malformedFpPolicy.policyBlocked, true);
  assert.equal(isOutboundUrlAllowed(`${COMPANY_ORIGIN}/api/v1/me`, 'account_api', malformedFpPolicy).allowed, false);
  assert.equal(isOutboundUrlAllowed(`${COMPANY_ORIGIN}/api/auth/oidc/start`, 'oidc_browser', malformedFpPolicy).allowed, false);

  const recoveryPolicy = evaluateInstancePolicy(official, '0.1.21', NOW_MS, {
    registryRecoveryPending: true,
  });
  assert.equal(recoveryPolicy.policyBlocked, true);
  assert.equal(recoveryPolicy.allowOfficialAccount, false);
  assert.equal(recoveryPolicy.allowOfficialRelay, false);
  assert.equal(recoveryPolicy.allowPublicUpdateCheck, false);
  assert.equal(isOutboundUrlAllowed('https://code.anzhiyu.com/api/v1/me', 'account_api', recoveryPolicy).allowed, false);
  assert.equal(isOutboundUrlAllowed('https://yuyu-code-download.anzhiyu.com/harmonyos/latest.json', 'update_check', recoveryPolicy).allowed, false);

  // Strict read-only managed policy JSON parsing
  assert.equal(parseManagedDevicePolicyJson('not-json'), null);
  assert.equal(parseManagedDevicePolicyJson(JSON.stringify({ schemaVersion: 2 })), null);
  assert.equal(parseManagedDevicePolicyJson(JSON.stringify({ schemaVersion: 1 })), null);
  const validMdm = parseManagedDevicePolicyJson(JSON.stringify({
    schemaVersion: 1,
    policyVersion: 2,
    lockedInstanceOrigin: COMPANY_ORIGIN,
    lockedCertificateSha256: 'a'.repeat(64),
    disallowPersonalSpace: true,
  }));
  assert.ok(validMdm !== null);
  assert.equal(validMdm.lockedInstanceOrigin, COMPANY_ORIGIN);
  assert.equal(validMdm.lockedCertificateSha256, 'a'.repeat(64));
  assert.equal(validMdm.disallowPersonalSpace, true);
});
