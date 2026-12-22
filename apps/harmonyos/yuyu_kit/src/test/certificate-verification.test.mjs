import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  buildTrustedCertificateRecord,
  certificateMatchesHostname,
  classifyFingerprintInput,
  constantTimeHexEqual,
  evaluateCertificateTrust,
  evaluateCertificateValidity,
  executeSingleConnectionInstanceProbe,
  extractFingerprintFromUserInput,
  formatCertificateDate,
  formatFingerprintGroupsText,
  formatFingerprintLines,
  inspectCertificateDer,
  normalizeFingerprintInput,
  parseX509CertificateDer,
  verifyObservedCertificateAgainstTrust,
  UNCHECKED_FINGERPRINT_NOTE,
} from '../main/ets/index.ts';

// Minimal ASN.1 DER encoder to build genuine X.509v3 certificate fixtures in tests.
function derLen(len) {
  if (len < 0x80) return Uint8Array.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Uint8Array.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag, content) {
  const body = content instanceof Uint8Array ? content : Uint8Array.from(content);
  const len = derLen(body.length);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
}

function concat(...parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function derSeq(...items) {
  return derTlv(0x30, concat(...items));
}

function derSet(...items) {
  return derTlv(0x31, concat(...items));
}

function derUtf8(str) {
  return derTlv(0x0c, Buffer.from(str, 'utf8'));
}

function derOid(dotString) {
  const parts = dotString.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    const stack = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      stack.unshift(0x80 | (val & 0x7f));
      val >>= 7;
    }
    out.push(...stack);
  }
  return derTlv(0x06, out);
}

function derName(attrs) {
  const rdns = attrs.map(([oid, val]) => derSet(derSeq(derOid(oid), derUtf8(val))));
  return derSeq(...rdns);
}

function derTime(date, generalized = false) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const yr = generalized ? pad(date.getUTCFullYear(), 4) : pad(date.getUTCFullYear() % 100, 2);
  const str = `${yr}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTlv(generalized ? 0x18 : 0x17, Buffer.from(str, 'ascii'));
}

function derSanExtension(dnsNames = [], ipBytesList = []) {
  const entries = [
    ...dnsNames.map((dns) => derTlv(0x82, Buffer.from(dns, 'ascii'))),
    ...ipBytesList.map((ip) => derTlv(0x87, ip)),
  ];
  const sanSeq = derSeq(...entries);
  const ext = derSeq(derOid('2.5.29.17'), derTlv(0x04, sanSeq));
  return derTlv(0xa3, derSeq(ext));
}

function buildTestCertDer({
  issuerAttrs = [['2.5.4.10', 'Shanque Corp'], ['2.5.4.3', 'Shanque Internal CA']],
  subjectAttrs = [['2.5.4.3', 'yuyu.shanque.example']],
  notBefore = new Date('2025-01-01T00:00:00Z'),
  notAfter = new Date('2028-01-01T00:00:00Z'),
  generalizedTime = false,
  dnsSans = ['yuyu.shanque.example'],
  ipSans = [],
  spkiSeed = 1,
} = {}) {
  const version = derTlv(0xa0, derTlv(0x02, [2])); // v3
  const serial = derTlv(0x02, [1, spkiSeed]);
  const sigAlg = derSeq(derOid('1.2.840.10045.4.3.2'));
  const issuer = derName(issuerAttrs);
  const validity = derSeq(derTime(notBefore, generalizedTime), derTime(notAfter, generalizedTime));
  const subject = derName(subjectAttrs);
  const spkiKeyBytes = new Uint8Array(33);
  spkiKeyBytes[0] = 0x00;
  spkiKeyBytes.fill(spkiSeed, 1);
  const spki = derSeq(derSeq(derOid('1.2.840.10045.2.1')), derTlv(0x03, spkiKeyBytes));
  const items = [version, serial, sigAlg, issuer, validity, subject, spki];
  if (dnsSans.length > 0 || ipSans.length > 0) {
    items.push(derSanExtension(dnsSans, ipSans));
  }
  const tbs = derSeq(...items);
  const sigVal = derTlv(0x03, [0x00, 0xaa, 0xbb, spkiSeed]);
  return derSeq(tbs, sigAlg, sigVal);
}

const NOW_VALID = Date.parse('2026-12-22T00:00:00Z');
const ORIGIN = 'https://yuyu.shanque.example';

test('X.509 DER parser extracts SHA-256 fingerprint, SPKI pin, issuer, UTCTime/GeneralizedTime, and SANs', async () => {
  const der = buildTestCertDer({
    dnsSans: ['yuyu.shanque.example', '*.intranet.shanque.example'],
    ipSans: [Uint8Array.from([10, 20, 30, 40])],
    generalizedTime: true,
    notBefore: new Date('2025-06-15T12:00:00Z'),
    notAfter: new Date('2051-06-15T12:00:00Z'),
    spkiSeed: 7,
  });

  const parsed = await inspectCertificateDer(der);
  assert.ok(parsed !== null);
  const expectedFp = createHash('sha256').update(der).digest('hex');
  assert.equal(parsed.fingerprintSha256, expectedFp);
  assert.ok(parsed.spkiPin.length >= 43);
  assert.equal(parsed.issuerCommonName, 'Shanque Internal CA');
  assert.equal(parsed.issuerOrganization, 'Shanque Corp');
  assert.ok(parsed.issuer.includes('Shanque Internal CA'));
  assert.equal(parsed.subjectCommonName, 'yuyu.shanque.example');
  assert.equal(parsed.notBeforeMs, Date.parse('2025-06-15T12:00:00Z'));
  assert.equal(parsed.notAfterMs, Date.parse('2051-06-15T12:00:00Z'));
  assert.deepEqual(parsed.sanDnsNames, ['yuyu.shanque.example', '*.intranet.shanque.example']);
  assert.deepEqual(parsed.sanIpAddresses, ['10.20.30.40']);
  assert.equal(parsed.selfSigned, false);

  const lines = formatFingerprintLines(expectedFp);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].split(' ').length, 8);
  assert.equal(lines[1].split(' ').length, 8);
  assert.equal(formatCertificateDate(parsed.notAfterMs, false), 'Jun 15, 2051');
  assert.equal(formatCertificateDate(parsed.notAfterMs, true), '2051 年 6 月 15 日');

  // Corrupt DER returns null
  assert.equal(await inspectCertificateDer(Uint8Array.from([0x30, 0x02, 0x01])), null);
  assert.equal(parseX509CertificateDer(Uint8Array.from([0x30, 0x02, 0x01]), '0'.repeat(64), 'A'.repeat(43)), null);
});

test('fingerprint input normalization, extraction, classification, and constant-time equality work across formats', () => {
  const hex = '0123456789abcdef'.repeat(4);
  const otherHex = 'fedcba9876543210'.repeat(4);
  const formatted = hex.toUpperCase().match(/.{4}/g).join(':');
  const opensslFmt = `SHA256 Fingerprint=${hex.toUpperCase().match(/.{2}/g).join(':')}`;
  const jsonSetup = JSON.stringify({ url: 'https://yuyu.shanque.example', fingerprint: formatted });
  const qrPayload = `yuyu://server?url=https%3A%2F%2Fyuyu.shanque.example&fingerprint=${encodeURIComponent(formatted)}`;

  assert.equal(normalizeFingerprintInput(`  ${formatted}  `), hex);
  assert.equal(normalizeFingerprintInput(opensslFmt), hex);
  assert.equal(extractFingerprintFromUserInput(opensslFmt), hex);
  assert.equal(extractFingerprintFromUserInput(jsonSetup), hex);
  assert.equal(extractFingerprintFromUserInput(qrPayload), hex);
  assert.equal(extractFingerprintFromUserInput('{"foo":"bar"}'), null);
  assert.equal(formatFingerprintGroupsText(hex), hex.match(/.{4}/g).join(' '));

  assert.equal(classifyFingerprintInput('', hex), 'empty');
  assert.equal(classifyFingerprintInput('0123abcd', hex), 'incomplete');
  assert.equal(classifyFingerprintInput('zzzz', hex), 'invalid');
  assert.equal(classifyFingerprintInput('{"foo":"bar"}', hex), 'invalid');
  assert.equal(classifyFingerprintInput(formatted, hex), 'matched');
  assert.equal(classifyFingerprintInput(opensslFmt, hex), 'matched');
  assert.equal(classifyFingerprintInput(jsonSetup, hex), 'matched');
  assert.equal(classifyFingerprintInput(qrPayload, hex), 'matched');
  assert.equal(classifyFingerprintInput(otherHex, hex), 'mismatched');
  assert.equal(constantTimeHexEqual(hex, hex), true);
  assert.equal(constantTimeHexEqual(hex, hex.slice(0, 63) + '0'), false);
});

test('RFC 6125 hostname matching handles SAN DNS, wildcards, IP literals, and CN fallback safely', async () => {
  const wildcardCert = await inspectCertificateDer(buildTestCertDer({
    subjectAttrs: [['2.5.4.3', 'fallback-ignored.example']],
    dnsSans: ['*.corp.example'],
    ipSans: [Uint8Array.from([192, 168, 1, 10])],
  }));
  assert.equal(certificateMatchesHostname(wildcardCert, 'code.corp.example'), true);
  assert.equal(certificateMatchesHostname(wildcardCert, 'a.b.corp.example'), false);
  assert.equal(certificateMatchesHostname(wildcardCert, 'corp.example'), false);
  // SAN present -> CN fallback MUST NOT match
  assert.equal(certificateMatchesHostname(wildcardCert, 'fallback-ignored.example'), false);
  // IP literal matches SAN IP
  assert.equal(certificateMatchesHostname(wildcardCert, '192.168.1.10'), true);
  assert.equal(certificateMatchesHostname(wildcardCert, '192.168.1.11'), false);

  // CN fallback only when SAN extension is absent
  const cnOnlyCert = await inspectCertificateDer(buildTestCertDer({
    subjectAttrs: [['2.5.4.3', 'legacy.corp.example']],
    dnsSans: [],
    ipSans: [],
  }));
  assert.equal(certificateMatchesHostname(cnOnlyCert, 'legacy.corp.example'), true);
  assert.equal(certificateMatchesHostname(cnOnlyCert, 'other.corp.example'), false);
});

test('evaluateCertificateTrust enforces IT fingerprint on self-signed & changed certs, and hard-blocks invalid certs', async () => {
  const certA = await inspectCertificateDer(buildTestCertDer({ spkiSeed: 10 }));
  const certB = await inspectCertificateDer(buildTestCertDer({ spkiSeed: 20 }));
  const host = 'yuyu.shanque.example';

  // 1. First-time self-signed: cannot confirm without matching IT fingerprint
  const noIt = evaluateCertificateTrust({
    certificate: certA, hostname: host, nowMs: NOW_VALID, trustedBySystem: false, previous: null, userEnteredFingerprint: '',
  });
  assert.equal(noIt.changeStatus, 'first_time');
  assert.equal(noIt.requiresOutOfBandFingerprint, true);
  assert.equal(noIt.canConfirmTrust, false);

  // Wrong IT fingerprint -> mismatched, cannot confirm
  const wrongIt = evaluateCertificateTrust({
    certificate: certA, hostname: host, nowMs: NOW_VALID, trustedBySystem: false, previous: null, userEnteredFingerprint: certB.fingerprintSha256,
  });
  assert.equal(wrongIt.userFingerprintStatus, 'mismatched');
  assert.equal(wrongIt.canConfirmTrust, false);

  // Matching IT fingerprint (with spaces/uppercase) -> canConfirmTrust true
  const spacedFp = certA.fingerprintSha256.toUpperCase().match(/.{4}/g).join(' ');
  const goodIt = evaluateCertificateTrust({
    certificate: certA, hostname: host, nowMs: NOW_VALID, trustedBySystem: false, previous: null, userEnteredFingerprint: spacedFp,
  });
  assert.equal(goodIt.userFingerprintStatus, 'matched');
  assert.equal(goodIt.canConfirmTrust, true);

  // 2. System CA trusted first-time: allowed without IT input, but STILL rejects mismatched IT input
  const sysOk = evaluateCertificateTrust({
    certificate: certA, hostname: host, nowMs: NOW_VALID, trustedBySystem: true, previous: null, userEnteredFingerprint: '',
  });
  assert.equal(sysOk.canConfirmTrust, true);
  assert.equal(sysOk.resultingTrustMode, 'system');
  const sysMismatch = evaluateCertificateTrust({
    certificate: certA, hostname: host, nowMs: NOW_VALID, trustedBySystem: true, previous: null, userEnteredFingerprint: certB.fingerprintSha256,
  });
  assert.equal(sysMismatch.userFingerprintStatus, 'mismatched');
  assert.equal(sysMismatch.canConfirmTrust, false);

  // 3. Previously trusted cert replaced by certB -> MUST alert as 'changed' and require matching IT fingerprint
  const trustedA = buildTrustedCertificateRecord(certA, 'pinned', true, NOW_VALID);
  const changedNoIt = evaluateCertificateTrust({
    certificate: certB, hostname: host, nowMs: NOW_VALID, trustedBySystem: false, previous: trustedA, userEnteredFingerprint: '',
  });
  assert.equal(changedNoIt.changeStatus, 'changed');
  assert.equal(changedNoIt.requiresOutOfBandFingerprint, true);
  assert.equal(changedNoIt.canConfirmTrust, false);

  const changedMatchIt = evaluateCertificateTrust({
    certificate: certB, hostname: host, nowMs: NOW_VALID, trustedBySystem: false, previous: trustedA, userEnteredFingerprint: certB.fingerprintSha256,
  });
  assert.equal(changedMatchIt.changeStatus, 'changed');
  assert.equal(changedMatchIt.userFingerprintStatus, 'matched');
  assert.equal(changedMatchIt.canConfirmTrust, true);

  // 4. Hard-blocks: hostname mismatch, expired, not-yet-valid CANNOT be bypassed even with matching IT fingerprint
  const wrongHost = evaluateCertificateTrust({
    certificate: certA, hostname: 'wrong.shanque.example', nowMs: NOW_VALID, trustedBySystem: true, previous: null, userEnteredFingerprint: certA.fingerprintSha256,
  });
  assert.equal(wrongHost.hostnameValid, false);
  assert.equal(wrongHost.hardBlocked, true);
  assert.equal(wrongHost.canConfirmTrust, false);

  const expiredCert = await inspectCertificateDer(buildTestCertDer({
    notBefore: new Date('2020-01-01T00:00:00Z'),
    notAfter: new Date('2025-01-01T00:00:00Z'),
    spkiSeed: 30,
  }));
  assert.equal(evaluateCertificateValidity(expiredCert, NOW_VALID), 'expired');
  const expiredEval = evaluateCertificateTrust({
    certificate: expiredCert, hostname: host, nowMs: NOW_VALID, trustedBySystem: true, previous: null, userEnteredFingerprint: expiredCert.fingerprintSha256,
  });
  assert.equal(expiredEval.hardBlocked, true);
  assert.equal(expiredEval.canConfirmTrust, false);

  const futureCert = await inspectCertificateDer(buildTestCertDer({
    notBefore: new Date('2028-01-01T00:00:00Z'),
    notAfter: new Date('2030-01-01T00:00:00Z'),
    spkiSeed: 31,
  }));
  assert.equal(evaluateCertificateValidity(futureCert, NOW_VALID), 'not_yet_valid');
  const futureEval = evaluateCertificateTrust({
    certificate: futureCert, hostname: host, nowMs: NOW_VALID, trustedBySystem: true, previous: null, userEnteredFingerprint: futureCert.fingerprintSha256,
  });
  assert.equal(futureEval.hardBlocked, true);
  assert.equal(futureEval.canConfirmTrust, false);
});

test('a fingerprint copied from the certificate page does not count as the one from IT', async () => {
  const certificate = await inspectCertificateDer(buildTestCertDer({ spkiSeed: 11 }));
  const hex = certificate.fingerprintSha256;
  const trust = (userEnteredFingerprint) => evaluateCertificateTrust({
    certificate, hostname: 'yuyu.shanque.example', nowMs: NOW_VALID, trustedBySystem: false, previous: null, userEnteredFingerprint,
  });
  const groups = formatFingerprintGroupsText(hex);
  // What the app copies on every client: the mark is the part they agree on.
  assert.match(UNCHECKED_FINGERPRINT_NOTE, /\[yuyu-code:fingerprint-from-server\]$/);
  const copied = `Server: yuyu.shanque.example\nSHA-256: ${groups}\n${UNCHECKED_FINGERPRINT_NOTE}`;
  for (const [label, pasted] of [
    ['as copied', copied],
    ['put on one line by another app', copied.replaceAll('\n', ' ')],
    ['quoted in a reply', `> ${copied.toUpperCase()}\n\nYes, that is ours.`],
  ]) {
    assert.equal(extractFingerprintFromUserInput(pasted), null, label);
    assert.equal(classifyFingerprintInput(pasted, hex), 'copied_from_server', label);
    assert.equal(trust(pasted).canConfirmTrust, false, label);
  }
  assert.equal(trust(`SHA256 Fingerprint=${groups}`).canConfirmTrust, true);
});

test('runtime verifyObservedCertificateAgainstTrust rejects any fingerprint, SPKI, host, or validity mismatch', async () => {
  const certA = await inspectCertificateDer(buildTestCertDer({ spkiSeed: 40 }));
  const certB = await inspectCertificateDer(buildTestCertDer({ spkiSeed: 41 }));
  const trusted = buildTrustedCertificateRecord(certA, 'pinned', true, NOW_VALID);

  assert.equal(verifyObservedCertificateAgainstTrust(certA, trusted, 'yuyu.shanque.example', NOW_VALID).ok, true);
  assert.equal(
    verifyObservedCertificateAgainstTrust(certB, trusted, 'yuyu.shanque.example', NOW_VALID).reason,
    'certificate_changed',
  );
  assert.equal(
    verifyObservedCertificateAgainstTrust(certA, trusted, 'evil.shanque.example', NOW_VALID).reason,
    'hostname_mismatch',
  );
  assert.equal(
    verifyObservedCertificateAgainstTrust(certA, trusted, 'yuyu.shanque.example', Date.parse('2030-01-01T00:00:00Z')).reason,
    'expired',
  );
  // Managed lockedCertificateSha256 enforces pin at runtime even if old saved record matched
  assert.equal(
    verifyObservedCertificateAgainstTrust(certA, trusted, 'yuyu.shanque.example', NOW_VALID, certA.fingerprintSha256).ok,
    true,
  );
  assert.equal(
    verifyObservedCertificateAgainstTrust(certA, trusted, 'yuyu.shanque.example', NOW_VALID, certB.fingerprintSha256).reason,
    'certificate_changed',
  );
  // Managed lockedCertificateSha256 hard-blocks onboarding confirmation of non-matching cert
  const managedMismatch = evaluateCertificateTrust({
    certificate: certA,
    hostname: 'yuyu.shanque.example',
    nowMs: NOW_VALID,
    trustedBySystem: true,
    previous: null,
    userEnteredFingerprint: certA.fingerprintSha256,
    lockedCertificateSha256: certB.fingerprintSha256,
  });
  assert.equal(managedMismatch.hardBlocked, true);
  assert.equal(managedMismatch.hardBlockReason, 'managed_certificate_mismatch');
  assert.equal(managedMismatch.canConfirmTrust, false);

  // Non-empty malformed managed certificate fingerprint MUST fail closed (never treated as unset)
  const malformedManaged = evaluateCertificateTrust({
    certificate: certA,
    hostname: 'yuyu.shanque.example',
    nowMs: NOW_VALID,
    trustedBySystem: true,
    previous: null,
    userEnteredFingerprint: certA.fingerprintSha256,
    lockedCertificateSha256: 'not-a-valid-sha256-pin',
  });
  assert.equal(malformedManaged.hardBlocked, true);
  assert.equal(malformedManaged.hardBlockReason, 'managed_certificate_mismatch');
  assert.equal(malformedManaged.canConfirmTrust, false);
});

test('executeSingleConnectionInstanceProbe binds system trust, leaf certificate, and discovery strictly to one TLS connection', async () => {
  const derA = buildTestCertDer({ spkiSeed: 61 });
  const derB = buildTestCertDer({ spkiSeed: 62 });
  const derWrongHost = buildTestCertDer({ dnsSans: ['other.corp.example'], spkiSeed: 63 });
  const discoveryBody = JSON.stringify({
    schemaVersion: 1,
    instanceId: '550e8400-e29b-41d4-a716-446655440061',
    mode: 'self-hosted',
    name: 'Shanque Corp',
    identityProviders: [{ type: 'oidc', issuer: 'https://sso.shanque.example', start: '/api/auth/oidc/start' }],
    endpoints: { account: ORIGIN, token: '/api/oauth/token', revoke: '/api/oauth/revoke', me: '/api/v1/me' },
    minimumClientVersion: '0.1.20',
    modules: ['account'],
    egress: 'internal',
    recovery: 'company-optional',
  });

  // 1. Same leaf on single system-verified connection -> trustedBySystem === true, discovery from same session
  let closedCount = 0;
  const sysResult = await executeSingleConnectionInstanceProbe(ORIGIN, {
    async connectSystemVerified() {
      return {
        leafCertificateDer: derA,
        verifiedBySystemCa: true,
        async sendGet(path) {
          assert.equal(path, '/api/v1/instance');
          return { status: 200, body: discoveryBody };
        },
        close() { closedCount++; },
      };
    },
    async connectUnverified() {
      assert.fail('must not open a second connection when system-verified connection succeeded');
    },
  }, 5000, NOW_VALID);
  assert.equal(sysResult.ok, true);
  assert.equal(sysResult.trustedBySystem, true);
  assert.equal(sysResult.certificate.fingerprintSha256, createHash('sha256').update(derA).digest('hex'));
  assert.equal(closedCount, 1);

  // 2. System CA validation fails (e.g. different backend / self-signed leaf B) -> single unverified connection
  //    returns leaf B with trustedBySystem === false (NEVER claims system trust or mixes leaf A with discovery B)
  const fallbackResult = await executeSingleConnectionInstanceProbe(ORIGIN, {
    async connectSystemVerified() {
      return null;
    },
    async connectUnverified() {
      return {
        leafCertificateDer: derB,
        verifiedBySystemCa: false,
        async sendGet() {
          return { status: 200, body: discoveryBody };
        },
        close() {},
      };
    },
  }, 5000, NOW_VALID);
  assert.equal(fallbackResult.ok, true);
  assert.equal(fallbackResult.trustedBySystem, false);
  assert.equal(fallbackResult.certificate.fingerprintSha256, createHash('sha256').update(derB).digest('hex'));
  const evalFallback = evaluateCertificateTrust({
    certificate: fallbackResult.certificate,
    hostname: 'yuyu.shanque.example',
    nowMs: NOW_VALID,
    trustedBySystem: fallbackResult.trustedBySystem,
    previous: null,
    userEnteredFingerprint: '',
  });
  assert.equal(evalFallback.requiresOutOfBandFingerprint, true);
  assert.equal(evalFallback.canConfirmTrust, false);

  // 3. Hostname mismatch on inspected leaf MUST reject BEFORE sending any HTTP bytes
  let getSent = 0;
  const badHostResult = await executeSingleConnectionInstanceProbe(ORIGIN, {
    async connectSystemVerified() { return null; },
    async connectUnverified() {
      return {
        leafCertificateDer: derWrongHost,
        verifiedBySystemCa: false,
        async sendGet() {
          getSent++;
          return { status: 200, body: discoveryBody };
        },
        close() {},
      };
    },
  }, 5000, NOW_VALID);
  assert.equal(badHostResult.ok, false);
  assert.equal(badHostResult.error, 'hostname_mismatch');
  assert.equal(getSent, 0);

  // 4. 5xx status maps to server_error; timeout maps to timeout
  const serverErr = await executeSingleConnectionInstanceProbe(ORIGIN, {
    async connectSystemVerified() { return null; },
    async connectUnverified() {
      return {
        leafCertificateDer: derB,
        verifiedBySystemCa: false,
        async sendGet() { return { status: 503, body: 'unavailable' }; },
        close() {},
      };
    },
  }, 5000, NOW_VALID);
  assert.equal(serverErr.error, 'server_error');

  const timedOut = await executeSingleConnectionInstanceProbe(ORIGIN, {
    async connectSystemVerified() { throw new Error('pinned relay timed out'); },
    async connectUnverified() { assert.fail('must not retry after deadline timeout'); },
  }, 5000, NOW_VALID);
  assert.equal(timedOut.error, 'timeout');
});
