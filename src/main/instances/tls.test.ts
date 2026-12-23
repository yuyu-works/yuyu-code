import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { RequestListener } from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createInstanceFetch,
  inspectServerCertificate,
  InstanceCertificateChangedError,
  InstanceCertificateInvalidError,
  InstanceOriginViolationError,
  InstanceRedirectRefusedError,
} from './tls'

interface SelfSignedPair {
  key: string
  cert: string
}

let tempDir: string

function generateSelfSignedCert(options: {
  cn: string
  san: string
  days?: number
  expired?: boolean
}): SelfSignedPair {
  const dir = mkdtempSync(join(tempDir, 'cert-'))
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  const confPath = join(dir, 'openssl.cnf')
  writeFileSync(
    confPath,
    [
      '[req]',
      'distinguished_name=dn',
      'x509_extensions=v3_req',
      'prompt=no',
      '[dn]',
      `CN=${options.cn}`,
      'O=Yuyu Test Org',
      '[v3_req]',
      `subjectAltName=${options.san}`,
      'basicConstraints=CA:FALSE',
      'keyUsage=digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth',
    ].join('\n'),
  )
  if (options.expired) {
    // Generate a certificate already expired using ca/startdate/enddate via openssl x509 or ca.
    const csrPath = join(dir, 'req.csr')
    execFileSync('openssl', [
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      csrPath,
      '-config',
      confPath,
    ])
    execFileSync('openssl', [
      'x509',
      '-req',
      '-in',
      csrPath,
      '-signkey',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-extfile',
      confPath,
      '-extensions',
      'v3_req',
    ])
  } else {
    execFileSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      String(options.days ?? 30),
      '-config',
      confPath,
    ])
  }
  return {
    key: readFileSync(keyPath, 'utf8'),
    cert: readFileSync(certPath, 'utf8'),
  }
}

async function startTlsServer(
  pair: SelfSignedPair,
  handler: RequestListener,
): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = https.createServer({ key: pair.key, cert: pair.cert }, handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Expected IPv4 address')
  return {
    origin: `https://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'yuyu-tls-test-'))
})

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('per-instance TLS certificate inspection and pinning', () => {
  it('inspects self-signed certs without sending HTTP requests, pins matching certs, and rejects rotation', async () => {
    const certA = generateSelfSignedCert({ cn: '127.0.0.1', san: 'IP:127.0.0.1' })
    const certB = generateSelfSignedCert({ cn: '127.0.0.1', san: 'IP:127.0.0.1' })
    let httpHits = 0
    const serverA = await startTlsServer(certA, (req, res) => {
      httpHits++
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'https://evil.example/steal' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })

    try {
      const inspected = await inspectServerCertificate(serverA.origin)
      expect(httpHits).toBe(0)
      expect(inspected.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(inspected.hostnameMatch).toBe(true)
      expect(inspected.expired).toBe(false)
      expect(inspected.authorized).toBe(false)
      expect(inspected.selfSigned).toBe(true)
      expect(inspected.issuer).toContain('Yuyu Test Org')

      const trustA = {
        sha256: inspected.sha256,
        spkiSha256: inspected.spkiSha256,
        subject: inspected.subject,
        issuer: inspected.issuer,
        validFrom: inspected.validFrom,
        validTo: inspected.validTo,
        trustedAt: Date.now(),
        trustedBy: 'user-pin' as const,
      }

      const fetchA = createInstanceFetch(serverA.origin, trustA)
      const okRes = await fetchA(`${serverA.origin}/api/v1/me`)
      expect(okRes.status).toBe(200)
      expect(httpHits).toBe(1)

      // Refuses HTTP 3xx redirects.
      await expect(fetchA(`${serverA.origin}/redirect`)).rejects.toBeInstanceOf(
        InstanceRedirectRefusedError,
      )

      // Refuses cross-origin URLs.
      await expect(fetchA('https://code.anzhiyu.com/api/v1/me')).rejects.toBeInstanceOf(
        InstanceOriginViolationError,
      )

      // Certificate rotation / MITM with different certificate B must fail with
      // InstanceCertificateChangedError AND send ZERO application bytes (no Bearer/invite leak).
      let leakedAppBytes = 0
      const rawMitmServer = tls.createServer({ key: certB.key, cert: certB.cert }, (sock) => {
        sock.on('data', (chunk: Buffer) => {
          leakedAppBytes += chunk.byteLength
        })
      })
      await new Promise<void>((resolve) => rawMitmServer.listen(0, '127.0.0.1', () => resolve()))
      const mitmAddr = rawMitmServer.address()
      if (!mitmAddr || typeof mitmAddr === 'string') throw new Error('Expected IPv4 address')
      const mitmOrigin = `https://127.0.0.1:${mitmAddr.port}`
      try {
        const fetchMismatch = createInstanceFetch(mitmOrigin, trustA)
        await expect(
          fetchMismatch(`${mitmOrigin}/api/v1/me`, {
            method: 'POST',
            headers: { authorization: 'Bearer super-secret-token' },
            body: JSON.stringify({ token: 'secret-invite-token' }),
          }),
        ).rejects.toBeInstanceOf(InstanceCertificateChangedError)
        expect(leakedAppBytes).toBe(0)
      } finally {
        await new Promise<void>((resolve) => rawMitmServer.close(() => resolve()))
      }
    } finally {
      await serverA.close()
    }
  })

  it('rejects hostname-mismatched and expired certificates even if their fingerprint is pinned', async () => {
    const wrongHostPair = generateSelfSignedCert({
      cn: 'other.company.example',
      san: 'DNS:other.company.example',
    })
    const server = await startTlsServer(wrongHostPair, (_req, res) => {
      res.writeHead(200)
      res.end('ok')
    })
    try {
      const info = await inspectServerCertificate(server.origin)
      expect(info.hostnameMatch).toBe(false)
      const pinned = createInstanceFetch(server.origin, {
        sha256: info.sha256,
        spkiSha256: info.spkiSha256,
        subject: info.subject,
        issuer: info.issuer,
        validFrom: info.validFrom,
        validTo: info.validTo,
        trustedAt: Date.now(),
        trustedBy: 'user-pin',
      })
      await expect(pinned(`${server.origin}/api/v1/me`)).rejects.toBeInstanceOf(
        InstanceCertificateInvalidError,
      )
    } finally {
      await server.close()
    }

    // Simulate expired check via clock shifted past validTo.
    const validPair = generateSelfSignedCert({ cn: '127.0.0.1', san: 'IP:127.0.0.1', days: 1 })
    const expServer = await startTlsServer(validPair, (_req, res) => {
      res.writeHead(200)
      res.end('ok')
    })
    try {
      const info = await inspectServerCertificate(expServer.origin)
      const futureMs = Date.parse(info.validTo) + 60_000
      const expiredFetch = createInstanceFetch(
        expServer.origin,
        {
          sha256: info.sha256,
          spkiSha256: info.spkiSha256,
          subject: info.subject,
          issuer: info.issuer,
          validFrom: info.validFrom,
          validTo: info.validTo,
          trustedAt: Date.now(),
          trustedBy: 'user-pin',
        },
        { now: () => futureMs },
      )
      await expect(expiredFetch(`${expServer.origin}/api/v1/me`)).rejects.toBeInstanceOf(
        InstanceCertificateInvalidError,
      )
    } finally {
      await expServer.close()
    }
  })

  it('waits longer for an answer only when one request asks for it', async () => {
    const pair = generateSelfSignedCert({ cn: '127.0.0.1', san: 'IP:127.0.0.1' })
    const server = await startTlsServer(pair, (_req, res) => {
      setTimeout(() => res.end('{}'), 600)
    })
    try {
      const info = await inspectServerCertificate(server.origin)
      const trust = { ...info, trustedAt: Date.now(), trustedBy: 'user-pin' as const }
      const fetcher = createInstanceFetch(server.origin, trust, { timeoutMs: 200 })
      await expect(fetcher(`${server.origin}/poll`)).rejects.toThrow('timed out')
      expect((await fetcher(`${server.origin}/poll`, { idleTimeoutMs: 5_000 })).ok).toBe(true)
    } finally {
      await server.close()
    }
  })
})
