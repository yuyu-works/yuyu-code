import { describe, expect, it } from 'vitest'
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { fingerprint } from '../team-crypto/identity'
import {
  buildInstanceOidcStartUrl,
  classifyCertificate,
  compareClientVersions,
  fingerprintsMatch,
  formatCertificateFingerprintLines,
  isPageFingerprint,
  markPageFingerprint,
  normalizeFingerprintInput,
  normalizeInstanceOrigin,
  parseInstanceDiscovery,
  parseManagedDevicePolicy,
  parseServerConfigImport,
  parseTeamInviteLink,
  redactTeamInviteUrl,
  type CertificateSummary,
  type CertificateTrustRecord,
} from './index'

const VALID_ID = '00000000-0000-4000-8000-000000000001'
const SAMPLE_FP = 'b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570c'

function baseDiscovery(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    instanceId: VALID_ID,
    mode: 'self-hosted',
    name: 'Shanque Internal',
    identityProviders: [
      { type: 'oidc', issuer: 'https://login.shanque.example', start: '/api/auth/oidc/start' },
    ],
    endpoints: {
      account: 'https://yuyu.shanque.example',
      token: '/api/oauth/token',
      revoke: '/api/oauth/revoke',
      me: '/api/v1/me',
    },
    minimumClientVersion: '0.2.5',
    modules: ['account'],
    egress: 'internal',
    recovery: 'members-only',
    ...overrides,
  }
}

describe('normalizeInstanceOrigin', () => {
  it('canonicalizes HTTPS hostnames and strips default port 443', () => {
    expect(normalizeInstanceOrigin('YUYU.Shanque.Example:443/')).toBe(
      'https://yuyu.shanque.example',
    )
    expect(normalizeInstanceOrigin('https://yuyu.shanque.example:8443')).toBe(
      'https://yuyu.shanque.example:8443',
    )
  })

  it('rejects plaintext HTTP, paths, queries, fragments, and embedded credentials', () => {
    expect(normalizeInstanceOrigin('http://yuyu.shanque.example')).toBeNull()
    expect(normalizeInstanceOrigin('https://yuyu.shanque.example/api')).toBeNull()
    expect(normalizeInstanceOrigin('https://yuyu.shanque.example?x=1')).toBeNull()
    expect(normalizeInstanceOrigin('https://yuyu.shanque.example#frag')).toBeNull()
    expect(normalizeInstanceOrigin('https://user:pass@yuyu.shanque.example')).toBeNull()
  })

  it('takes no text for a host name that could not be one, as setup text cut off early', () => {
    for (const text of ['{"origin":', '{"origin"', '{"origin":443', '{', '"origin":']) {
      expect(normalizeInstanceOrigin(text), text).toBeNull()
    }
    expect(normalizeInstanceOrigin('10.0.0.8:8443')).toBe('https://10.0.0.8:8443')
    expect(normalizeInstanceOrigin('[FD00::8]')).toBe('https://[fd00::8]')
    expect(normalizeInstanceOrigin('yuyu_dev.corp')).toBe('https://yuyu_dev.corp')
    expect(normalizeInstanceOrigin('bücher.example')).toBe('https://xn--bcher-kva.example')
  })
})

describe('parseInstanceDiscovery', () => {
  it('reads the same canonical relay origins in discovery and on a managed device', () => {
    const named = 'https://relay.corp.example'
    const read = (allowedRelayOrigins: unknown) => {
      const policy = { policyVersion: 2, allowedRelayOrigins }
      const data = baseDiscovery({ policy })
      const server = parseInstanceDiscovery(data, data.endpoints.account)
      return [
        server.ok ? server.document.policy : null,
        parseManagedDevicePolicy({ schemaVersion: 1, ...policy }),
      ]
    }
    for (const list of [[], [named, 'https://10.0.0.5:8443', 'https://[fd00::1]']]) {
      for (const policy of read(list)) expect(policy?.allowedRelayOrigins).toEqual(list)
    }
    for (const invalid of [
      null,
      named,
      [named, named],
      [named, 3],
      Array.from({ length: 33 }, (_, i) => `https://relay${i}.corp.example`),
      ...[
        'http://relay.corp.example',
        'https://Relay.corp.example',
        'https://user@relay.corp.example',
        'https://8.8.8.8',
        'https://[2001:db8::1]',
        'https://[fd00:0::1]',
        'https://127.0.0.1',
        'https://localhost',
        'https://relay.localhost',
        'https://bad_name.example',
        'https://-bad.example',
        'https://relay.corp.example:0',
        `${named}:443`,
        `${named}/`,
        `${named}?`,
        `${named}#`,
        ` ${named}`,
        `https://${'a'.repeat(260)}`,
      ].map((origin) => [origin]),
    ]) {
      expect(read(invalid)).toEqual([null, null])
    }
  })

  it('accepts a valid C1 self-hosted discovery document', () => {
    const res = parseInstanceDiscovery(baseDiscovery(), 'https://yuyu.shanque.example')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.document.instanceId).toBe(VALID_ID)
      expect(res.document.egress).toBe('internal')
    }
  })

  it('rejects cross-origin endpoints.account to prevent credential redirection', () => {
    const res = parseInstanceDiscovery(
      baseDiscovery({
        endpoints: {
          account: 'https://evil.example',
          token: '/api/oauth/token',
          revoke: '/api/oauth/revoke',
          me: '/api/v1/me',
        },
      }),
      'https://yuyu.shanque.example',
    )
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('origin-mismatch')
  })

  it('rejects protocol-relative or traversal endpoint paths', () => {
    const res = parseInstanceDiscovery(
      baseDiscovery({
        endpoints: {
          account: 'https://yuyu.shanque.example',
          token: '//evil.example/token',
          revoke: '/api/oauth/revoke',
          me: '/api/v1/me',
        },
      }),
      'https://yuyu.shanque.example',
    )
    expect(res.ok).toBe(false)
  })

  it('rejects hosted installations advertising company-optional recovery', () => {
    const res = parseInstanceDiscovery(
      baseDiscovery({
        mode: 'hosted',
        egress: 'hosted',
        recovery: 'company-optional',
        identityProviders: [{ type: 'email' }],
      }),
      'https://yuyu.shanque.example',
    )
    expect(res.ok).toBe(false)
  })

  it('validates receiptPk, receiptVerifyKeys, and companyRecoveryKey in discovery documents', () => {
    const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
    const receiptPkBytes = ed25519.getPublicKey(new Uint8Array(32).fill(11))
    const oldReceiptPkBytes = ed25519.getPublicKey(new Uint8Array(32).fill(12))
    const companySign = ed25519.getPublicKey(new Uint8Array(32).fill(21))
    const companyKem = x25519.getPublicKey(new Uint8Array(32).fill(22))
    const companyFp = fingerprint({ sign: companySign, kem: companyKem })

    const ok = parseInstanceDiscovery(
      baseDiscovery({
        recovery: 'company-optional',
        receiptPk: b64(receiptPkBytes),
        receiptVerifyKeys: [b64(oldReceiptPkBytes)],
        companyRecoveryKey: {
          signPk: b64(companySign),
          kemPk: b64(companyKem),
          fingerprint: companyFp,
        },
      }),
      'https://yuyu.shanque.example',
    )
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.document.receiptPk).toBe(b64(receiptPkBytes))
      expect(ok.document.receiptVerifyKeys).toEqual([b64(oldReceiptPkBytes)])
      expect(ok.document.companyRecoveryKey).toEqual({
        signPk: b64(companySign),
        kemPk: b64(companyKem),
        fingerprint: companyFp,
      })
    }

    // Rejects small-order Ed25519 receiptPk (all zeros).
    const badReceipt = parseInstanceDiscovery(
      baseDiscovery({ receiptPk: b64(new Uint8Array(32)) }),
      'https://yuyu.shanque.example',
    )
    expect(badReceipt.ok).toBe(false)

    // Rejects companyRecoveryKey when recovery is members-only.
    const unexpectedCompanyKey = parseInstanceDiscovery(
      baseDiscovery({
        recovery: 'members-only',
        companyRecoveryKey: {
          signPk: b64(companySign),
          kemPk: b64(companyKem),
          fingerprint: companyFp,
        },
      }),
      'https://yuyu.shanque.example',
    )
    expect(unexpectedCompanyKey.ok).toBe(false)

    // Rejects companyRecoveryKey with mismatched fingerprint.
    const badFp = parseInstanceDiscovery(
      baseDiscovery({
        recovery: 'company-optional',
        companyRecoveryKey: {
          signPk: b64(companySign),
          kemPk: b64(companyKem),
          fingerprint: '00000 00000 00000 00000 00000 00000',
        },
      }),
      'https://yuyu.shanque.example',
    )
    expect(badFp.ok).toBe(false)
  })
})

describe('compareClientVersions', () => {
  it('compares major.minor.patch numerically instead of lexicographically', () => {
    expect(compareClientVersions('0.10.0', '0.2.9')).toBeGreaterThan(0)
    expect(compareClientVersions('0.2.4', '0.2.5')).toBeLessThan(0)
    expect(compareClientVersions('0.2.5', '0.2.5')).toBe(0)
    expect(compareClientVersions('0.2.5-beta.1', '0.2.5')).toBe(0)
    expect(compareClientVersions('1.0.0', 'bad')).toBeNull()
  })
})

describe('certificate fingerprints and classification', () => {
  it('normalizes, formats, and matches SHA-256 fingerprints across separators and case', () => {
    const [line1, line2] = formatCertificateFingerprintLines(SAMPLE_FP)
    expect(line1).toBe('b1d4 0e97 6c2f 83a5 1c7a 08f2 5db3 e6c1')
    expect(line2).toBe('4a90 72ee 3f18 c5d7 b06a 29e4 81fd 570c')
    expect(normalizeFingerprintInput(`SHA256:${line1.toUpperCase()}:${line2}`)).toBe(SAMPLE_FP)
    expect(fingerprintsMatch(`sha256: ${line1} ${line2}`, SAMPLE_FP)).toBe(true)
    expect(fingerprintsMatch('0'.repeat(64), SAMPLE_FP)).toBe(false)
  })

  it('never takes a fingerprint copied from the page that shows it as the one from IT', () => {
    const copied = markPageFingerprint(`Received SHA-256: ${SAMPLE_FP}`)
    // IT still gets the fingerprint to compare.
    expect(copied).toContain(SAMPLE_FP)
    expect(isPageFingerprint(copied)).toBe(true)
    // Mail and chat apps rewrap lines and may change the case.
    expect(isPageFingerprint(copied.replace(/ /g, '\r\n').toUpperCase())).toBe(true)
    expect(fingerprintsMatch(markPageFingerprint(SAMPLE_FP), SAMPLE_FP)).toBe(false)
    expect(isPageFingerprint(`SHA-256: ${SAMPLE_FP}`)).toBe(false)
  })

  it('detects invalid hostname, expired certs, new self-signed certs, and fingerprint changes', () => {
    const baseCert: CertificateSummary = {
      sha256: SAMPLE_FP,
      spkiSha256: 'spki',
      subject: 'CN=yuyu.shanque.example',
      issuer: 'CN=Shanque Root',
      dnsNames: ['yuyu.shanque.example'],
      validFrom: '2026-01-01T00:00:00Z',
      validTo: '2027-11-30T00:00:00Z',
      authorized: false,
      authorizationError: 'SELF_SIGNED_CERT_IN_CHAIN',
      hostnameMatch: true,
      expired: false,
      notYetValid: false,
      selfSigned: true,
    }
    const prevTrust: CertificateTrustRecord = {
      sha256: 'a'.repeat(64),
      spkiSha256: 'old-spki',
      subject: baseCert.subject,
      issuer: baseCert.issuer,
      validFrom: baseCert.validFrom,
      validTo: baseCert.validTo,
      trustedAt: 1000,
      trustedBy: 'user-pin',
    }
    expect(classifyCertificate({ ...baseCert, hostnameMatch: false }, prevTrust)).toBe(
      'invalid-hostname',
    )
    expect(classifyCertificate({ ...baseCert, expired: true }, prevTrust)).toBe('invalid-expired')
    expect(classifyCertificate(baseCert, null)).toBe('untrusted-new')
    expect(classifyCertificate(baseCert, prevTrust)).toBe('changed-mismatch')
    expect(classifyCertificate(baseCert, { ...prevTrust, sha256: SAMPLE_FP })).toBe('trusted-pin')
  })
})

describe('invite links, config imports, and OIDC start URLs', () => {
  it('reads invite token only from fragment and strips it in redaction', () => {
    const token = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v'
    const link = `https://yuyu.shanque.example/team/invite#${token}`
    expect(parseTeamInviteLink(link)).toEqual({
      origin: 'https://yuyu.shanque.example',
      token,
    })
    expect(redactTeamInviteUrl(link)).toBe('https://yuyu.shanque.example/team/invite')
    expect(redactTeamInviteUrl(link)).not.toContain(token)
    // Rejects query string tokens.
    expect(
      parseTeamInviteLink(`https://yuyu.shanque.example/team/invite?token=${token}`),
    ).toBeNull()
  })

  it('parses JSON and yuyu://server config imports without trusting automatically', () => {
    expect(
      parseServerConfigImport(
        JSON.stringify({ origin: 'https://yuyu.shanque.example', fingerprint: SAMPLE_FP }),
      ),
    ).toEqual({
      origin: 'https://yuyu.shanque.example',
      fingerprint: SAMPLE_FP,
      name: null,
    })
    expect(
      parseServerConfigImport(
        `yuyu://server/add?origin=https%3A%2F%2Fyuyu.shanque.example&sha256=${SAMPLE_FP}`,
      ),
    ).toEqual({
      origin: 'https://yuyu.shanque.example',
      fingerprint: SAMPLE_FP,
      name: null,
    })
  })

  it('builds C1 OIDC start URL with exact required query parameters', () => {
    const url = new URL(
      buildInstanceOidcStartUrl({
        origin: 'https://yuyu.shanque.example',
        startPath: '/api/auth/oidc/start',
        clientId: 'yuyu-desktop',
        clientVersion: '0.2.5',
        redirectUri: 'http://127.0.0.1:43210/callback',
        codeChallenge: 'challenge123',
        state: 'state_1234567890abcdef',
      }),
    )
    expect(url.origin).toBe('https://yuyu.shanque.example')
    expect(url.pathname).toBe('/api/auth/oidc/start')
    expect(url.searchParams.get('client_id')).toBe('yuyu-desktop')
    expect(url.searchParams.get('client_version')).toBe('0.2.5')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBe('challenge123')
    expect(url.searchParams.get('state')).toBe('state_1234567890abcdef')
  })
})
