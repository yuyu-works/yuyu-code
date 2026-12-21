// Host-side Unix-domain-socket allowlisting egress bridge for isolated team runs.
//
// The sandbox runs inside a private Linux network namespace (`--net`) with zero external routes.
// All model API traffic from the trusted adapter crosses a single Unix socket bound on the host,
// where this bridge enforces:
// 1. Per-run cryptographic bridge token authentication (timing-safe), blocking child shell tools.
// 2. Single-origin pinning: never acts as an open/CONNECT proxy, ignores Host overrides.
// 3. Path-prefix and traversal validation.
// 4. DNS-rebinding-safe direct connect to verified resolved IP with explicit TLS SNI.
// 5. Redirect blocking (3xx responses never redirect to disallowed hosts).
// 6. Host-side injection of the member's own local intranet API credential (never inside sandbox).
// 7. Instant socket destruction on emergency stop or revocation.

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
const UPSTREAM_TIMEOUT_MS = 120_000

const HOP_BY_HOP_HEADERS = new Set([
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
  BRIDGE_TOKEN_HEADER,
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
  /** Optional resolved-IP validator (e.g. enforce intranet CIDR policy). */
  allowResolvedIp?: (ip: string) => boolean
  /** Optional custom DNS resolver for deterministic testing. */
  resolveHost?: (hostname: string) => Promise<string>
  /** Socket file mode (default `0o666` inside a host-`0700`-guarded parent dir). */
  socketMode?: number
}

export interface TeamEgressBridge {
  readonly socketPath: string
  readonly targetOrigin: string
  readonly targetBasePath: string
  readonly closed: boolean
  /** Immediately destroys all active client/upstream sockets and closes the Unix socket. */
  close(): Promise<void>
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

function hasPathTraversal(rawPath: string): boolean {
  if (/[\r\n\0\\]/.test(rawPath)) return true
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return true
  }
  if (/[\r\n\0\\]/.test(decoded)) return true
  const segments = decoded.split('/')
  return segments.some((segment) => segment === '..')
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
  if (hasPathTraversal(pathname)) {
    return {
      ok: false,
      code: 'path_traversal_blocked',
      message: 'Path traversal segments are prohibited by team egress isolation.',
    }
  }
  if (basePath !== '') {
    const normalizedBase = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath
    const matchesPrefix = pathname === normalizedBase || pathname.startsWith(`${normalizedBase}/`)
    if (!matchesPrefix) {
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
 * endpoint. Refuses all other origins, proxy verbs, redirects, and unauthenticated requests.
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
  const targetHostname = targetUrl.hostname
  const targetPort = targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80
  const pinnedHostHeader = targetUrl.port ? `${targetHostname}:${targetPort}` : targetHostname
  const targetBasePath = normalized.basePath

  const activeSockets = new Set<Socket>()
  const activeUpstream = new Set<ClientRequest>()
  let closed = false

  const resolveHost =
    options.resolveHost ??
    (async (hostname: string): Promise<string> => {
      if (net.isIP(hostname) !== 0) return hostname
      const result = await lookup(hostname, { all: true })
      const first = result[0]?.address
      if (!first) throw new Error(`Could not resolve allowlisted host: ${hostname}`)
      return first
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

    let resolvedIp: string
    try {
      resolvedIp = await resolveHost(targetHostname)
    } catch (error) {
      sendJsonError(
        res,
        502,
        'upstream_resolve_failed',
        error instanceof Error ? error.message : 'Failed to resolve allowlisted API host.',
      )
      return
    }

    if (options.allowResolvedIp && !options.allowResolvedIp(resolvedIp)) {
      sendJsonError(
        res,
        403,
        'resolved_ip_blocked',
        'Resolved IP address for allowlisted API host is prohibited by egress policy.',
      )
      return
    }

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

    const forwardHeaders: Record<string, string | string[]> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue
      const lower = k.toLowerCase()
      if (HOP_BY_HOP_HEADERS.has(lower)) continue
      // Strip sandbox-side auth headers so host-managed credentials stay authoritative.
      if (lower === 'authorization' || lower === 'x-api-key') continue
      forwardHeaders[lower] = v
    }

    for (const [k, v] of Object.entries(options.customHeaders ?? {})) {
      const lower = k.toLowerCase()
      if (HOP_BY_HOP_HEADERS.has(lower)) continue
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
      host: resolvedIp,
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
      const responseHeaders: Record<string, string | string[]> = {}
      for (const [k, v] of Object.entries(upstreamRes.headers)) {
        if (v === undefined) continue
        const lower = k.toLowerCase()
        if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'location') continue
        responseHeaders[lower] = v
      }
      res.writeHead(status, responseHeaders)
      upstreamRes.pipe(res)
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
    async close(): Promise<void> {
      if (closed) return
      closed = true
      for (const req of activeUpstream) req.destroy()
      activeUpstream.clear()
      for (const socket of activeSockets) socket.destroy()
      activeSockets.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(options.socketPath, { force: true }).catch(() => {})
    },
  }
}
