// Host-side Unix-domain-socket allowlisting egress bridge for isolated team runs.
//
// Enforces:
// 1. Per-run cryptographic bridge token authentication (timing-safe), blocking child shell tools.
// 2. Single-origin pinning: never acts as an open/CONNECT proxy, ignores Host overrides.
// 3. Normalized path-prefix and dot-segment / traversal validation.
// 4. DNS-rebinding & SSRF defense: validates EVERY returned DNS address; denies private IPv4 and
//    IPv6 ULA/site-local by default unless matched by allowedCidrs, and unconditionally blocks
//    always-prohibited ranges (metadata 169.254.0.0/16, link-local fe80::/10, multicast,
//    unspecified, legacy embedded/IPv4-mapped IPv6 equivalents, and non-explicit loopback).
// 5. Redirect blocking (3xx responses never redirect to disallowed hosts).
// 6. Header hygiene (strips cookie, x-forwarded-*, forwarded, via) and bounded response size.
// 7. Host-side injection of the member's own local intranet API credential (never inside sandbox).
// 8. Instant socket destruction on emergency stop or revocation.

import { timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { chmod, mkdir, rm } from 'node:fs/promises'
import http, { type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import net, { type Socket } from 'node:net'
import path from 'node:path'
import type { ProviderAuthKind } from '@shared/providers'
import { normalizeTeamApiEndpoint } from '@shared/team-isolation'

export const BRIDGE_TOKEN_HEADER = 'x-yuyu-bridge-token'
const MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_RESPONSE_BODY_BYTES = 32 * 1024 * 1024
const UPSTREAM_TIMEOUT_MS = 120_000

const STRIPPED_REQUEST_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'cookie',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  'via',
  BRIDGE_TOKEN_HEADER,
])

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'location',
])

export interface TeamEgressBridgeOptions {
  /** Absolute path on the host for the Unix domain socket. */
  socketPath: string
  /** Single policy-allowlisted intranet API base URL (`http(s)://host[:port][/prefix]`). */
  targetBaseUrl: string
  /** Per-run random bearer token required on every request from the sandboxed adapter. */
  bridgeToken: string
  /** How to authenticate with the member's local/intranet model API. */
  authKind: ProviderAuthKind
  /** Member's own local API key for the intranet endpoint; kept strictly on the host. */
  localApiKey?: string | null
  /** Optional static custom headers configured for the member's intranet endpoint. */
  customHeaders?: Readonly<Record<string, string>>
  /**
   * Optional policy CIDR allowlist applied to every resolved IP address. Private IPv4 and IPv6
   * ULA addresses are denied by default unless matched here; always-prohibited ranges still win.
   */
  allowedCidrs?: readonly string[]
  /** Optional resolved-IP validator applied to every DNS-resolved address. */
  allowResolvedIp?: (ip: string) => boolean
  /** Optional custom DNS resolver returning all addresses (for deterministic testing). */
  resolveHostAll?: (hostname: string) => Promise<string[]>
  /** Optional single-address DNS resolver (compat wrapper). */
  resolveHost?: (hostname: string) => Promise<string>
  /** Maximum upstream response body size in bytes (default 32 MiB). */
  maxResponseBytes?: number
  /** Socket file mode (default `0o666` inside a host-`0700`-guarded parent dir). */
  socketMode?: number
}

export interface TeamEgressBridge {
  readonly socketPath: string
  readonly targetOrigin: string
  readonly targetBasePath: string
  readonly closed: boolean
  /** Makes new requests wait. What the endpoint already has goes on. */
  setHeld(held: boolean): void
  /** Immediately destroys all active client/upstream sockets and closes the Unix socket. */
  close(): Promise<void>
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    if (part.length > 1 && part.startsWith('0')) return null
    const n = Number(part)
    if (n < 0 || n > 255) return null
    value = (value * 256 + n) >>> 0
  }
  return value >>> 0
}

function uint32ToIpv4(value: number): string {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff].join(
    '.',
  )
}

function parseIpv6ToBigInt(raw: string): bigint | null {
  let text = raw.toLowerCase().trim()
  const zoneIdx = text.indexOf('%')
  if (zoneIdx >= 0) text = text.slice(0, zoneIdx)
  if (!text) return null

  // Handle trailing dotted IPv4 embedded in IPv6 (e.g. `::ffff:127.0.0.1`).
  const lastColon = text.lastIndexOf(':')
  if (lastColon >= 0 && text.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4ToUint32(text.slice(lastColon + 1))
    if (v4 === null) return null
    const hi = ((v4 >>> 16) & 0xffff).toString(16)
    const lo = (v4 & 0xffff).toString(16)
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`
  }

  const halves = text.split('::')
  if (halves.length > 2) return null
  const left = halves[0] === '' ? [] : halves[0]!.split(':')
  const right = halves.length === 2 && halves[1] !== '' ? halves[1]!.split(':') : []
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0
  if (halves.length === 1 && left.length !== 8) return null
  if (halves.length === 2 && missing < 1) return null

  const groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (groups.length !== 8) return null
  let value = 0n
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    value = (value << 16n) | BigInt(Number.parseInt(g, 16))
  }
  return value
}

export interface ParsedIp {
  family: 4 | 6
  canonical: string
  v4?: number
  v6?: bigint
}

/**
 * Parses an IPv4 or IPv6 literal, unwrapping IPv4-mapped IPv6 addresses (`::ffff:0:0/96`) into
 * canonical IPv4 so IPv4-mapped loopback/metadata addresses can never bypass IPv4 checks.
 */
export function parseCanonicalIp(raw: string): ParsedIp | null {
  const cleaned = raw.trim().replace(/^\[|\]$/g, '')
  const v4 = parseIpv4ToUint32(cleaned)
  if (v4 !== null) return { family: 4, canonical: uint32ToIpv4(v4), v4 }
  const v6 = parseIpv6ToBigInt(cleaned)
  if (v6 === null) return null
  // Unwrap IPv4-mapped IPv6 (`::ffff:0:0/96`) to IPv4.
  if (v6 >> 32n === 0xffffn) {
    const mappedV4 = Number(v6 & 0xffffffffn) >>> 0
    return { family: 4, canonical: uint32ToIpv4(mappedV4), v4: mappedV4 }
  }
  return { family: 6, canonical: cleaned.toLowerCase(), v6 }
}

/** Tests whether `ip` belongs to a single IP or CIDR range (IPv4 or IPv6). */
export function ipMatchesCidr(rawIp: string, cidr: string): boolean {
  const ip = parseCanonicalIp(rawIp)
  if (!ip) return false
  const [rawNet, rawPrefix] = cidr.trim().split('/')
  if (!rawNet) return false
  const netIp = parseCanonicalIp(rawNet)
  if (!netIp || netIp.family !== ip.family) return false
  if (rawPrefix === undefined) {
    return ip.family === 4 ? ip.v4 === netIp.v4 : ip.v6 === netIp.v6
  }
  if (!/^\d{1,3}$/.test(rawPrefix)) return false
  const prefix = Number(rawPrefix)
  if (ip.family === 4) {
    if (prefix < 0 || prefix > 32) return false
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
    return (ip.v4! & mask) >>> 0 === (netIp.v4! & mask) >>> 0
  }
  if (prefix < 0 || prefix > 128) return false
  const shift = BigInt(128 - prefix)
  return prefix === 0 || ip.v6! >> shift === netIp.v6! >> shift
}

function isLoopbackIp(ip: ParsedIp): boolean {
  if (ip.family === 4) return ((ip.v4! >>> 24) & 0xff) === 127
  return ip.v6 === 1n
}

function isPrivateInternalIp(ip: ParsedIp): boolean {
  if (ip.family === 4) {
    const first = (ip.v4! >>> 24) & 0xff
    const second = (ip.v4! >>> 16) & 0xff
    // 10.0.0.0/8 (RFC 1918)
    if (first === 10) return true
    // 100.64.0.0/10 (RFC 6598 shared address space / CGNAT)
    if (first === 100 && second >= 64 && second <= 127) return true
    // 172.16.0.0/12 (RFC 1918)
    if (first === 172 && second >= 16 && second <= 31) return true
    // 192.168.0.0/16 (RFC 1918)
    if (first === 192 && second === 168) return true
    // 198.18.0.0/15 (RFC 2544 benchmarking / internal lab)
    if (first === 198 && (second === 18 || second === 19)) return true
    return false
  }
  const v6 = ip.v6!
  // RFC 8215 reserves 64:ff9b:1::/48 for local translation. The network chooses the layout.
  if (v6 >> 80n === 0x0064_ff9b_0001n) return true
  // fc00::/7 (RFC 4193 IPv6 Unique Local Addresses)
  if (v6 >> 121n === 0x7en) return true
  // fec0::/10 (deprecated IPv6 site-local)
  if (v6 >> 118n === 0x3fbn) return true
  return false
}

/** Unspecified, link-local with cloud metadata, multicast, and reserved with broadcast. */
function isProhibitedIpv4(v4: number): boolean {
  const first = (v4 >>> 24) & 0xff
  const second = (v4 >>> 16) & 0xff
  return first === 0 || (first === 169 && second === 254) || first >= 224
}

/** The IPv4 address inside a NAT64 (`64:ff9b::/96`) or 6to4 (`2002::/16`) address. */
function embeddedIpv4(v6: bigint): ParsedIp | null {
  let bits: bigint
  if (v6 >> 32n === 0x0064_ff9b_0000_0000_0000_0000n) bits = v6
  else if (v6 >> 112n === 0x2002n) bits = v6 >> 80n
  else return null
  const v4 = Number(bits & 0xffffffffn)
  return { family: 4, canonical: uint32ToIpv4(v4), v4 }
}

/**
 * Default fail-closed IP check for resolved egress addresses:
 * - Unconditionally blocks unspecified, cloud metadata / IPv4 link-local (169.254.0.0/16),
 *   IPv6 link-local (fe80::/10), multicast, reserved, and legacy embedded-IPv4 ranges (including
 *   IPv4-mapped IPv6), regardless of `allowedCidrs`.
 * - Blocks loopback (127.0.0.0/8, ::1) unless the policy-approved endpoint hostname itself is
 *   that exact explicit loopback IP literal.
 * - Blocks private IPv4 and IPv6 (including local-use NAT64) when `allowedCidrs` is omitted or
 *   empty. Teams with intranet endpoints must explicitly authorize the target CIDRs.
 * - Judges well-known NAT64 and 6to4 by the IPv4 address inside as well. A private one needs a CIDR
 *   for itself besides one for the IPv6 address, and a loopback one is never allowed.
 */
export function isAllowedResolvedEgressIp(
  rawIp: string,
  options: {
    explicitLiteralIp: ParsedIp | null
    allowedCidrs?: readonly string[]
    customCheck?: (ip: string) => boolean
  },
): boolean {
  const ip = parseCanonicalIp(rawIp)
  if (!ip) return false

  if (ip.family === 4) {
    if (isProhibitedIpv4(ip.v4!)) return false
  } else {
    const v6 = ip.v6!
    // ::/128 unspecified
    if (v6 === 0n) return false
    // Deprecated IPv4-compatible IPv6 (::/96 excluding :: and ::1)
    if (v6 > 1n && v6 <= 0xffffffffn) return false
    // IPv4-translated IPv6 (::ffff:0:0:0/96)
    if (v6 >> 32n === 0xffff_0000n) return false
    // fe80::/10 link-local
    if (v6 >> 118n === 0x3fan) return false
    // ff00::/8 multicast
    if (v6 >> 120n === 0xffn) return false
    // 100::/64 discard-only
    if (v6 >> 64n === 0x0100_0000_0000_0000n) return false
    const inner = embeddedIpv4(v6)
    if (inner) {
      if (isProhibitedIpv4(inner.v4!) || isLoopbackIp(inner)) return false
      const isListed = options.allowedCidrs?.some((cidr) => ipMatchesCidr(inner.canonical, cidr))
      if (isPrivateInternalIp(inner) && !isListed) return false
    }
  }

  if (isLoopbackIp(ip)) {
    const allowedLiteral =
      options.explicitLiteralIp !== null &&
      options.explicitLiteralIp.family === ip.family &&
      (ip.family === 4
        ? options.explicitLiteralIp.v4 === ip.v4
        : options.explicitLiteralIp.v6 === ip.v6)
    if (!allowedLiteral) return false
  }

  if (options.allowedCidrs && options.allowedCidrs.length > 0) {
    const inCidr = options.allowedCidrs.some((cidr) => ipMatchesCidr(ip.canonical, cidr))
    if (!inCidr) return false
  } else if (isPrivateInternalIp(ip)) {
    return false
  }

  if (options.customCheck && !options.customCheck(ip.canonical)) {
    return false
  }

  return true
}

function constantTimeEquals(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function sendJsonError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  const body = JSON.stringify({ error: { code, message } })
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
    connection: 'close',
  })
  res.end(body)
}

function validateAndResolvePath(
  rawUrl: string | undefined,
  basePath: string,
): { ok: true; upstreamPath: string } | { ok: false; code: string; message: string } {
  if (!rawUrl || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
    return {
      ok: false,
      code: 'proxy_uri_blocked',
      message: 'Only relative paths to the pinned allowlisted API origin are permitted.',
    }
  }
  const queryIndex = rawUrl.indexOf('?')
  const pathname = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl
  const search = queryIndex >= 0 ? rawUrl.slice(queryIndex) : ''
  if (/[\r\n\0\\]/.test(pathname) || /[\r\n\0]/.test(search)) {
    return {
      ok: false,
      code: 'path_traversal_blocked',
      message: 'Invalid control or separator characters in request path.',
    }
  }

  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return {
      ok: false,
      code: 'path_traversal_blocked',
      message: 'Malformed percent-encoding in request path.',
    }
  }
  if (/[\r\n\0\\]/.test(decoded)) {
    return {
      ok: false,
      code: 'path_traversal_blocked',
      message: 'Invalid decoded characters in request path.',
    }
  }

  // Reject any dot-segments (`.` or `..`) in either raw or decoded path so prefix matching cannot be confused.
  const rawSegments = pathname.split('/')
  const decodedSegments = decoded.split('/')
  if (
    rawSegments.some((s) => s === '.' || s === '..') ||
    decodedSegments.some((s) => s === '.' || s === '..')
  ) {
    return {
      ok: false,
      code: 'path_traversal_blocked',
      message: 'Dot-segments are prohibited by team egress isolation.',
    }
  }

  if (basePath !== '') {
    const normalizedBase = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath
    const matchesRaw = pathname === normalizedBase || pathname.startsWith(`${normalizedBase}/`)
    const matchesDecoded = decoded === normalizedBase || decoded.startsWith(`${normalizedBase}/`)
    if (!matchesRaw || !matchesDecoded) {
      return {
        ok: false,
        code: 'path_prefix_blocked',
        message: `Path "${pathname}" is outside the allowlisted API base path "${normalizedBase}".`,
      }
    }
  }
  return { ok: true, upstreamPath: `${pathname}${search}` }
}

/**
 * Starts a host-side Unix-domain-socket egress bridge pinned to a single allowlisted intranet API
 * endpoint. Refuses all other origins, proxy verbs, redirects, DNS rebinding / blocked IPs, and
 * unauthenticated requests.
 */
export async function startTeamEgressBridge(
  options: TeamEgressBridgeOptions,
): Promise<TeamEgressBridge> {
  const normalized = normalizeTeamApiEndpoint(options.targetBaseUrl)
  if (!normalized) {
    throw new Error(`Invalid allowlisted team API endpoint: "${options.targetBaseUrl}"`)
  }
  if (!options.bridgeToken || options.bridgeToken.length < 16) {
    throw new Error('Team egress bridge requires a cryptographic bridgeToken.')
  }

  const targetUrl = new URL(options.targetBaseUrl)
  const isHttps = targetUrl.protocol === 'https:'
  const targetHostname = targetUrl.hostname.replace(/^\[|\]$/g, '')
  const targetPort = targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80
  const pinnedHostHeader = targetUrl.port
    ? `${targetUrl.hostname}:${targetPort}`
    : targetUrl.hostname
  const targetBasePath = normalized.basePath
  const explicitLiteralIp = net.isIP(targetHostname) !== 0 ? parseCanonicalIp(targetHostname) : null
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BODY_BYTES

  const activeSockets = new Set<Socket>()
  const activeUpstream = new Set<ClientRequest>()
  let closed = false
  let held = false
  let waiting: Array<() => void> = []
  const release = (): void => {
    const goOn = waiting
    waiting = []
    for (const resolve of goOn) resolve()
  }

  const resolveHostAll =
    options.resolveHostAll ??
    (options.resolveHost
      ? async (hostname: string): Promise<string[]> => [await options.resolveHost!(hostname)]
      : async (hostname: string): Promise<string[]> => {
          if (net.isIP(hostname) !== 0) return [hostname]
          const results = await lookup(hostname, { all: true })
          const ips = results.map((entry) => entry.address).filter(Boolean)
          if (ips.length === 0) {
            throw new Error(`Could not resolve allowlisted host: ${hostname}`)
          }
          return ips
        })

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res)
  })

  // Block HTTP CONNECT tunneling unconditionally.
  server.on('connect', (_req, socket) => {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    socket.destroy()
  })

  server.on('connection', (socket) => {
    if (closed) {
      socket.destroy()
      return
    }
    activeSockets.add(socket)
    socket.once('close', () => activeSockets.delete(socket))
  })

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (closed) {
      sendJsonError(res, 503, 'bridge_closed', 'Team egress bridge is closed.')
      return
    }
    const method = (req.method ?? 'GET').toUpperCase()
    if (method === 'CONNECT') {
      sendJsonError(res, 403, 'connect_blocked', 'HTTP CONNECT tunneling is forbidden.')
      return
    }

    const tokenHeader = req.headers[BRIDGE_TOKEN_HEADER]
    const rawToken = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader
    const authHeader =
      typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    const providedToken = rawToken ?? bearerToken
    if (!providedToken || !constantTimeEquals(options.bridgeToken, providedToken)) {
      sendJsonError(
        res,
        403,
        'unauthorized_bridge_caller',
        'Missing or invalid per-run team egress bridge token.',
      )
      return
    }

    const checkedPath = validateAndResolvePath(req.url, targetBasePath)
    if (!checkedPath.ok) {
      sendJsonError(res, 403, checkedPath.code, checkedPath.message)
      return
    }

    let resolvedIps: string[]
    try {
      resolvedIps = await resolveHostAll(targetHostname)
    } catch (error) {
      sendJsonError(
        res,
        502,
        'upstream_resolve_failed',
        error instanceof Error ? error.message : 'Failed to resolve allowlisted API host.',
      )
      return
    }

    // Fail closed if ANY returned DNS address violates the default deny-list or policy CIDR list.
    if (
      resolvedIps.length === 0 ||
      !resolvedIps.every((ip) =>
        isAllowedResolvedEgressIp(ip, {
          explicitLiteralIp,
          allowedCidrs: options.allowedCidrs,
          customCheck: options.allowResolvedIp,
        }),
      )
    ) {
      sendJsonError(
        res,
        403,
        'resolved_ip_blocked',
        'One or more resolved IP addresses for the allowlisted API host are prohibited by egress policy.',
      )
      return
    }
    const dialIp = parseCanonicalIp(resolvedIps[0]!)!.canonical

    // Collect bounded request body before dialing upstream.
    const chunks: Buffer[] = []
    let totalBytes = 0
    try {
      for await (const chunk of req) {
        if (closed) {
          sendJsonError(res, 503, 'bridge_closed', 'Team egress bridge is closed.')
          return
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytes += buf.length
        if (totalBytes > MAX_REQUEST_BODY_BYTES) {
          sendJsonError(res, 413, 'payload_too_large', 'Request body exceeds team bridge limit.')
          return
        }
        chunks.push(buf)
      }
    } catch {
      if (!res.writableEnded) res.destroy()
      return
    }

    if (closed) {
      sendJsonError(res, 503, 'bridge_closed', 'Team egress bridge is closed.')
      return
    }

    while (held && !closed && !res.destroyed) {
      await new Promise<void>((resolve) => {
        waiting.push(resolve)
        res.once('close', resolve)
      })
    }
    if (res.destroyed) return
    if (closed) {
      sendJsonError(res, 503, 'bridge_closed', 'Team egress bridge is closed.')
      return
    }

    const forwardHeaders: Record<string, string | string[]> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue
      const lower = k.toLowerCase()
      if (STRIPPED_REQUEST_HEADERS.has(lower)) continue
      // Strip sandbox-side auth headers so host-managed credentials stay authoritative.
      if (lower === 'authorization' || lower === 'x-api-key') continue
      forwardHeaders[lower] = v
    }

    for (const [k, v] of Object.entries(options.customHeaders ?? {})) {
      const lower = k.toLowerCase()
      if (STRIPPED_REQUEST_HEADERS.has(lower)) continue
      forwardHeaders[lower] = v
    }

    forwardHeaders.host = pinnedHostHeader
    const body = chunks.length > 0 ? Buffer.concat(chunks) : null
    if (body !== null) {
      forwardHeaders['content-length'] = String(body.length)
    }

    if (options.localApiKey && options.authKind !== 'none') {
      if (options.authKind === 'x-api-key') {
        forwardHeaders['x-api-key'] = options.localApiKey
      } else {
        forwardHeaders.authorization = `Bearer ${options.localApiKey}`
      }
    }

    const requestOptions: http.RequestOptions & https.RequestOptions = {
      host: dialIp,
      port: targetPort,
      path: checkedPath.upstreamPath,
      method,
      headers: forwardHeaders,
      timeout: UPSTREAM_TIMEOUT_MS,
      ...(isHttps ? { servername: targetHostname, rejectUnauthorized: true } : {}),
    }

    const upstreamReq = (isHttps ? https : http).request(requestOptions, (upstreamRes) => {
      const status = upstreamRes.statusCode ?? 502
      // Never allow 3xx redirects to bounce sandbox requests to non-allowlisted hosts.
      if (status >= 300 && status < 400) {
        upstreamRes.resume()
        sendJsonError(
          res,
          502,
          'redirect_blocked',
          'Upstream redirect responses are blocked by team egress isolation.',
        )
        return
      }
      const declaredLength = Number(upstreamRes.headers['content-length'])
      if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
        upstreamRes.resume()
        upstreamReq.destroy()
        sendJsonError(
          res,
          502,
          'response_too_large',
          'Upstream response exceeds team egress bridge size limit.',
        )
        return
      }
      const responseHeaders: Record<string, string | string[]> = {}
      for (const [k, v] of Object.entries(upstreamRes.headers)) {
        if (v === undefined) continue
        const lower = k.toLowerCase()
        if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) continue
        responseHeaders[lower] = v
      }
      res.writeHead(status, responseHeaders)

      // Stream with a hard response byte cap so abnormal upstream responses cannot OOM the host.
      let responseBytes = 0
      upstreamRes.on('data', (chunk: Buffer) => {
        responseBytes += chunk.length
        if (responseBytes > maxResponseBytes) {
          upstreamRes.destroy()
          upstreamReq.destroy()
          res.socket?.destroy()
          res.destroy()
          return
        }
        if (!res.destroyed && !res.write(chunk)) {
          upstreamRes.pause()
          res.once('drain', () => {
            if (!upstreamRes.destroyed) upstreamRes.resume()
          })
        }
      })
      upstreamRes.on('end', () => {
        if (!res.destroyed) res.end()
      })
      upstreamRes.on('error', () => {
        if (!res.destroyed) res.destroy()
      })
    })

    activeUpstream.add(upstreamReq)
    const cleanup = (): void => {
      activeUpstream.delete(upstreamReq)
    }
    upstreamReq.once('close', cleanup)
    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('Upstream intranet API request timed out'))
    })
    upstreamReq.on('error', (error) => {
      cleanup()
      if (closed) {
        res.destroy()
        return
      }
      sendJsonError(
        res,
        502,
        'upstream_error',
        error instanceof Error ? error.message : 'Upstream intranet API request failed.',
      )
    })

    req.once('close', () => {
      if (!upstreamReq.destroyed && !res.writableEnded) {
        upstreamReq.destroy()
      }
    })

    if (body !== null) upstreamReq.write(body)
    upstreamReq.end()
  }

  await mkdir(path.dirname(options.socketPath), { recursive: true, mode: 0o755 })
  await rm(options.socketPath, { force: true })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options.socketPath)
  })

  await chmod(options.socketPath, options.socketMode ?? 0o666)

  return {
    socketPath: options.socketPath,
    targetOrigin: normalized.origin,
    targetBasePath,
    get closed() {
      return closed
    },
    setHeld(value: boolean): void {
      held = value
      if (!held) release()
    },
    async close(): Promise<void> {
      if (closed) return
      closed = true
      release()
      for (const req of activeUpstream) req.destroy()
      activeUpstream.clear()
      for (const socket of activeSockets) socket.destroy()
      activeSockets.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(options.socketPath, { force: true }).catch(() => {})
    },
  }
}
