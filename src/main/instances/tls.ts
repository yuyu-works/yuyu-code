// Per-instance TLS certificate inspection and pinned HTTPS transport for Yuyu Code.
// Security invariants:
// - Certificate inspection sends zero application bytes and closes immediately after handshake.
// - Pinned trust is scoped strictly to one (origin, sha256) pair and never mutates global CAs.
// - Hostname mismatch, expired certificates, not-yet-valid certificates, unknown certificate
//   replacements, cross-origin URLs, and HTTP 3xx redirects are unconditionally rejected.

import { createHash, type X509Certificate } from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import {
  fingerprintsMatch,
  type CertificateSummary,
  type CertificateTrustRecord,
} from '@shared/instances'

const DEFAULT_TIMEOUT_MS = 12_000
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export class InstanceCertificateInvalidError extends Error {
  constructor(
    readonly reason: 'hostname' | 'expired' | 'not-yet-valid' | 'untrusted' | 'missing',
    readonly certificate: CertificateSummary | null,
    message?: string,
  ) {
    super(message ?? `Server certificate rejected: ${reason}`)
    this.name = 'InstanceCertificateInvalidError'
  }
}

export class InstanceCertificateChangedError extends Error {
  constructor(
    readonly certificate: CertificateSummary,
    readonly expectedSha256: string,
  ) {
    super('Server certificate fingerprint does not match the previously trusted certificate')
    this.name = 'InstanceCertificateChangedError'
  }
}

export class InstanceRedirectRefusedError extends Error {
  constructor(readonly status: number) {
    super(`Refused HTTP ${status} redirect from instance endpoint`)
    this.name = 'InstanceRedirectRefusedError'
  }
}

export class InstanceOriginViolationError extends Error {
  constructor(
    readonly expectedOrigin: string,
    readonly actualOrigin: string,
  ) {
    super(`Refused cross-origin instance request (${actualOrigin} !== ${expectedOrigin})`)
    this.name = 'InstanceOriginViolationError'
  }
}

function parseDnsNames(subjectAltName: string | undefined): string[] {
  if (!subjectAltName) return []
  const names: string[] = []
  for (const part of subjectAltName.split(',')) {
    const trimmed = part.trim()
    if (trimmed.startsWith('DNS:')) {
      const value = trimmed.slice(4).trim()
      if (value) names.push(value)
    } else if (trimmed.startsWith('IP Address:')) {
      const value = trimmed.slice(11).trim()
      if (value) names.push(value)
    }
  }
  return names
}

function x509Sha256Hex(cert: X509Certificate): string {
  return createHash('sha256').update(cert.raw).digest('hex').toLowerCase()
}

function x509SpkiSha256(cert: X509Certificate): string {
  const spki = cert.publicKey.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(spki).digest('base64url')
}

function summarizeSocketCertificate(
  socket: tls.TLSSocket,
  hostname: string,
  now: number,
): CertificateSummary | null {
  const x509 = socket.getPeerX509Certificate()
  if (!x509) return null
  const peer = socket.getPeerCertificate(false)
  const identityError =
    peer && Object.keys(peer).length > 0
      ? tls.checkServerIdentity(hostname, peer)
      : new Error('Missing peer certificate')
  const validFromMs = Date.parse(x509.validFrom)
  const validToMs = Date.parse(x509.validTo)
  const expired = !Number.isFinite(validToMs) || now > validToMs
  const notYetValid = !Number.isFinite(validFromMs) || now < validFromMs
  const sha256 = x509Sha256Hex(x509)
  const spkiSha256 = x509SpkiSha256(x509)
  const authErr = socket.authorizationError
  const authorizationError =
    authErr instanceof Error
      ? authErr.message
      : typeof authErr === 'string' && authErr
        ? authErr
        : null
  const selfSigned = x509.subject === x509.issuer && x509.verify(x509.publicKey)
  return {
    sha256,
    spkiSha256,
    subject: x509.subject,
    issuer: x509.issuer,
    dnsNames: parseDnsNames(x509.subjectAltName),
    validFrom: new Date(validFromMs).toISOString(),
    validTo: new Date(validToMs).toISOString(),
    authorized: socket.authorized === true,
    authorizationError,
    hostnameMatch: identityError === undefined,
    expired,
    notYetValid,
    selfSigned,
  }
}

export interface InspectCertificateOptions {
  timeoutMs?: number
  now?: () => number
  /** Optional extra CA roots for isolated tests only. */
  ca?: string | Buffer | Array<string | Buffer>
}

/**
 * Performs a read-only TLS handshake to inspect the peer's leaf certificate metadata, validity,
 * hostname match, and OS trust status. Closes immediately without sending HTTP bytes.
 */
export function inspectServerCertificate(
  origin: string,
  options?: InspectCertificateOptions,
): Promise<CertificateSummary> {
  const parsed = new URL(origin)
  if (parsed.protocol !== 'https:') {
    return Promise.reject(new Error('Certificate inspection requires an https:// origin'))
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  const port = parsed.port ? Number(parsed.port) : 443
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options?.now ?? Date.now

  return new Promise<CertificateSummary>((resolve, reject) => {
    let settled = false
    const finish = (err: unknown, summary?: CertificateSummary) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (err) reject(err)
      else resolve(summary!)
    }

    const socket = tls.connect({
      host: hostname,
      port,
      servername: net.isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: false,
      ...(options?.ca ? { ca: options.ca } : {}),
    })

    const timer = setTimeout(() => {
      finish(new Error(`TLS handshake timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    socket.once('secureConnect', () => {
      const summary = summarizeSocketCertificate(socket, hostname, now())
      if (!summary) {
        finish(new InstanceCertificateInvalidError('missing', null, 'Server sent no certificate'))
        return
      }
      finish(null, summary)
    })

    socket.once('error', (error) => {
      finish(error)
    })
  })
}

export interface InstanceTransportOptions {
  timeoutMs?: number
  now?: () => number
  /** Optional extra CA roots for isolated tests only. */
  ca?: string | Buffer | Array<string | Buffer>
  /** When true on a system-trusted record, also reject if the leaf fingerprint changed. */
  pinSystemCertificate?: boolean
}

/**
 * Completes the TLS handshake and verifies hostname, validity window, and per-instance certificate
 * trust/pinning BEFORE any HTTP request headers or credentials are ever serialized onto the socket.
 */
function connectVerifiedTlsSocket(
  hostname: string,
  port: number,
  trust: CertificateTrustRecord | null,
  opts: InstanceTransportOptions,
  signal?: AbortSignal | null,
): Promise<tls.TLSSocket> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = opts.now ?? Date.now

  return new Promise<tls.TLSSocket>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Request aborted', 'AbortError'))
      return
    }

    let settled = false
    const socket = tls.connect({
      host: hostname,
      port,
      servername: net.isIP(hostname) ? undefined : hostname,
      // Verification runs here before returning the socket to https.request so zero application
      // bytes are buffered or sent to an unverified or mismatched peer.
      rejectUnauthorized: false,
      ...(opts.ca ? { ca: opts.ca } : {}),
    })

    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      socket.removeListener('secureConnect', onSecureConnect)
      socket.removeListener('error', onError)
      socket.removeListener('close', onClose)
    }

    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      reject(err)
    }

    const onAbort = () => {
      fail(signal?.reason ?? new DOMException('Request aborted', 'AbortError'))
    }
    const onError = (err: Error) => fail(err)
    const onClose = () => fail(new Error('TLS socket closed before handshake completed'))

    const timer = setTimeout(() => {
      fail(new Error(`TLS handshake timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    const onSecureConnect = () => {
      const summary = summarizeSocketCertificate(socket, hostname, now())
      if (!summary) {
        fail(new InstanceCertificateInvalidError('missing', null))
        return
      }
      // Never permit hostname mismatch, expired, or not-yet-valid certificates even when pinned.
      if (!summary.hostnameMatch) {
        fail(
          new InstanceCertificateInvalidError(
            'hostname',
            summary,
            `Certificate does not match host ${hostname}`,
          ),
        )
        return
      }
      if (summary.expired) {
        fail(
          new InstanceCertificateInvalidError('expired', summary, 'Server certificate has expired'),
        )
        return
      }
      if (summary.notYetValid) {
        fail(
          new InstanceCertificateInvalidError(
            'not-yet-valid',
            summary,
            'Server certificate is not yet valid',
          ),
        )
        return
      }

      if (!trust || trust.trustedBy === 'system') {
        if (!summary.authorized) {
          fail(
            new InstanceCertificateInvalidError(
              'untrusted',
              summary,
              summary.authorizationError ?? 'Server certificate is not trusted by the system',
            ),
          )
          return
        }
        if (
          trust &&
          opts.pinSystemCertificate &&
          !fingerprintsMatch(summary.sha256, trust.sha256)
        ) {
          fail(new InstanceCertificateChangedError(summary, trust.sha256))
          return
        }
      } else if (!fingerprintsMatch(summary.sha256, trust.sha256)) {
        // User-pinned or managed-policy pinned certificate: exact leaf SHA-256 match required.
        fail(new InstanceCertificateChangedError(summary, trust.sha256))
        return
      }

      if (settled) return
      settled = true
      cleanup()
      resolve(socket)
    }

    socket.once('secureConnect', onSecureConnect)
    socket.once('error', onError)
    socket.once('close', onClose)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export type InstanceFetch = (
  url: string,
  /** `idleTimeoutMs`: how long the server may stay silent, for a request that waits on purpose. */
  init?: RequestInit & { idleTimeoutMs?: number },
) => Promise<Response>

/**
 * Builds an isolated fetch bound strictly to `origin` and `trust`.
 * Rejects cross-origin requests, redirects, expired/mismatched certificates, and pin mismatches
 * before transmitting any HTTP headers, bearer tokens, or invite secrets.
 */
export function createInstanceFetch(
  origin: string,
  trust: CertificateTrustRecord | null,
  options?: InstanceTransportOptions,
): InstanceFetch {
  const base = new URL(origin)
  const hostname = base.hostname.replace(/^\[|\]$/g, '')
  const port = base.port ? Number(base.port) : base.protocol === 'https:' ? 443 : 80
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const tlsOpts = options ?? {}

  return async (rawUrl, init): Promise<Response> => {
    const idleTimeoutMs = init?.idleTimeoutMs ?? timeoutMs
    const parsed = URL.parse(rawUrl)
    if (!parsed) throw new Error(`Invalid URL: ${rawUrl}`)
    if (parsed.origin !== base.origin) {
      throw new InstanceOriginViolationError(base.origin, parsed.origin)
    }

    const signal = init?.signal
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('Request aborted', 'AbortError')
    }

    // Complete & verify TLS before serializing any HTTP request headers or body.
    const verifiedSocket =
      base.protocol === 'https:'
        ? await connectVerifiedTlsSocket(hostname, port, trust, tlsOpts, signal)
        : null

    const method = (init?.method ?? 'GET').toUpperCase()
    const headers: Record<string, string> = {}
    if (init?.headers) {
      const h = new Headers(init.headers)
      h.forEach((value, key) => {
        headers[key] = value
      })
    }

    let bodyBuf: Buffer | undefined
    if (init?.body instanceof Uint8Array) {
      bodyBuf = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength)
    } else if (init?.body instanceof ArrayBuffer) {
      bodyBuf = Buffer.from(init.body)
    } else if (init?.body instanceof URLSearchParams) {
      bodyBuf = Buffer.from(init.body.toString(), 'utf8')
      if (!headers['content-type']) {
        headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8'
      }
    } else if (typeof init?.body === 'string') {
      bodyBuf = Buffer.from(init.body, 'utf8')
    }
    if (bodyBuf && !headers['content-length']) {
      headers['content-length'] = String(bodyBuf.byteLength)
    }

    return new Promise<Response>((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort)
      }
      const settleResolve = (response: Response) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(response)
      }
      const settleReject = (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        verifiedSocket?.destroy()
        reject(error)
      }

      const onResponse = (res: http.IncomingMessage) => {
        const status = res.statusCode ?? 502
        if (REDIRECT_STATUSES.has(status)) {
          res.resume()
          settleReject(new InstanceRedirectRefusedError(status))
          return
        }
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (chunk: Buffer) => {
          total += chunk.length
          if (total > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('Instance response exceeded size limit'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          const outHeaders = new Headers()
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') outHeaders.append(k, v)
            else if (Array.isArray(v)) {
              for (const item of v) outHeaders.append(k, item)
            }
          }
          const payload = Buffer.concat(chunks)
          const body = status === 204 || status === 304 ? null : new Uint8Array(payload)
          settleResolve(new Response(body, { status, headers: outHeaders }))
        })
        res.on('error', settleReject)
      }

      if (base.protocol === 'https:' && !headers.host) {
        headers.host = parsed.host
      }
      let tlsAgent: http.Agent | null = null
      if (base.protocol === 'https:') {
        // One-shot agent returning the already-handshaked, verified TLS socket directly.
        // Passing `agent: false` to http(s).request ignores `createConnection` and dials a fresh socket.
        const agent = new http.Agent({ keepAlive: false })
        ;(agent as unknown as { createConnection: () => tls.TLSSocket }).createConnection = () =>
          verifiedSocket!
        tlsAgent = agent
      }
      const req =
        base.protocol === 'https:'
          ? http.request(
              {
                hostname,
                port,
                path: `${parsed.pathname}${parsed.search}`,
                method,
                headers,
                agent: tlsAgent!,
                timeout: idleTimeoutMs,
              },
              onResponse,
            )
          : http.request(parsed, { method, headers, timeout: idleTimeoutMs }, onResponse)

      req.on('timeout', () => {
        req.destroy(new Error(`Instance request timed out after ${idleTimeoutMs}ms`))
      })
      req.on('error', settleReject)

      const onAbort = () => {
        const reason = signal?.reason ?? new DOMException('Request aborted', 'AbortError')
        settleReject(reason)
        req.destroy(reason instanceof Error ? reason : new Error('Request aborted'))
      }
      if (signal) {
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
        req.on('close', cleanup)
      }
      req.end(bodyBuf)
    })
  }
}

/**
 * Creates a one-shot fetch pinned to the exact certificate inspected during `probeServer`,
 * preventing TOCTOU certificate swap between certificate inspection and discovery fetch.
 */
export function createProbedInstanceFetch(
  origin: string,
  cert: CertificateSummary,
  options?: InstanceTransportOptions,
): InstanceFetch {
  const ephemTrust: CertificateTrustRecord = {
    sha256: cert.sha256,
    spkiSha256: cert.spkiSha256,
    subject: cert.subject,
    issuer: cert.issuer,
    validFrom: cert.validFrom,
    validTo: cert.validTo,
    trustedAt: Date.now(),
    trustedBy: 'user-pin',
  }
  return createInstanceFetch(origin, ephemTrust, options)
}
