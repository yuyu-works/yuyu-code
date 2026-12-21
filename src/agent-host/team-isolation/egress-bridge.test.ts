import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { tempFolder } from '../testing/temp'
import { BRIDGE_TOKEN_HEADER, startTeamEgressBridge, type TeamEgressBridge } from './egress-bridge'

interface TestHttpResult {
  status: number
  body: string
}

function udsRequest(
  socketPath: string,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<TestHttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        method: options.method ?? 'GET',
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      },
    )
    req.on('error', reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!().catch(() => {})
  }
})

describe('team egress bridge', () => {
  it('forwards only authenticated requests to the pinned allowlisted origin and blocks bypass attempts', async () => {
    const dir = await tempFolder('team-egress-')
    let disallowedHits = 0
    let receivedAuth: string | undefined
    let receivedHost: string | undefined

    const disallowedServer = http.createServer((_req, res) => {
      disallowedHits++
      res.writeHead(200)
      res.end('DISALLOWED_LEAK')
    })
    await new Promise<void>((resolve) => disallowedServer.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => disallowedServer.close(() => resolve())))
    const disallowedPort = (disallowedServer.address() as net.AddressInfo).port

    const allowedServer = http.createServer((req, res) => {
      receivedAuth = req.headers.authorization
      receivedHost = req.headers.host
      if (req.url === '/v1/redirect-evil') {
        res.writeHead(302, { location: `http://127.0.0.1:${disallowedPort}/secret` })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, url: req.url }))
    })
    await new Promise<void>((resolve) => allowedServer.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => allowedServer.close(() => resolve())))
    const allowedPort = (allowedServer.address() as net.AddressInfo).port

    const token = 'bridge-token-0123456789abcdef0123456789'
    const sockPath = path.join(dir, 'api.sock')
    const bridge: TeamEgressBridge = await startTeamEgressBridge({
      socketPath: sockPath,
      targetBaseUrl: `http://127.0.0.1:${allowedPort}/v1`,
      bridgeToken: token,
      authKind: 'bearer',
      localApiKey: 'member-local-intranet-secret',
    })
    cleanups.push(() => bridge.close())

    // 1. Missing token (e.g. child shell tool) is rejected.
    const unauth = await udsRequest(sockPath, { path: '/v1/models' })
    expect(unauth.status).toBe(403)

    // 2. Wrong token is rejected.
    const wrong = await udsRequest(sockPath, {
      path: '/v1/models',
      headers: { [BRIDGE_TOKEN_HEADER]: 'wrong-token' },
    })
    expect(wrong.status).toBe(403)

    // 3. Valid request succeeds, Host header override is ignored, and host injects local API key.
    const ok = await udsRequest(sockPath, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: {
        [BRIDGE_TOKEN_HEADER]: token,
        host: `127.0.0.1:${disallowedPort}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'corp-model' }),
    })
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body)).toEqual({ ok: true, url: '/v1/chat/completions' })
    expect(receivedAuth).toBe('Bearer member-local-intranet-secret')
    expect(receivedHost).toBe(`127.0.0.1:${allowedPort}`)

    // 4. Path outside /v1 base prefix and path traversal are blocked.
    const outsidePrefix = await udsRequest(sockPath, {
      path: '/admin/keys',
      headers: { [BRIDGE_TOKEN_HEADER]: token },
    })
    expect(outsidePrefix.status).toBe(403)

    const traversal = await udsRequest(sockPath, {
      path: '/v1/../admin',
      headers: { [BRIDGE_TOKEN_HEADER]: token },
    })
    expect(traversal.status).toBe(403)

    // 5. Absolute-URI proxy request to disallowed server is blocked.
    const rawProxyReply = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection({ path: sockPath }, () => {
        sock.write(
          `GET http://127.0.0.1:${disallowedPort}/secret HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${disallowedPort}\r\n` +
            `${BRIDGE_TOKEN_HEADER}: ${token}\r\n` +
            `Connection: close\r\n\r\n`,
        )
      })
      let out = ''
      sock.setEncoding('utf8')
      sock.on('data', (c) => {
        out += c
      })
      sock.on('end', () => resolve(out))
      sock.on('error', reject)
    })
    expect(rawProxyReply).toContain('403 Forbidden')

    // 6. HTTP CONNECT tunneling is blocked.
    const rawConnectReply = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection({ path: sockPath }, () => {
        sock.write(
          `CONNECT 127.0.0.1:${disallowedPort} HTTP/1.1\r\nHost: 127.0.0.1:${disallowedPort}\r\n\r\n`,
        )
      })
      let out = ''
      sock.setEncoding('utf8')
      sock.on('data', (c) => {
        out += c
      })
      sock.on('end', () => resolve(out))
      sock.on('error', reject)
    })
    expect(rawConnectReply).toContain('403 Forbidden')

    // 7. Upstream 3xx redirect to disallowed server is blocked.
    const redirected = await udsRequest(sockPath, {
      path: '/v1/redirect-evil',
      headers: { [BRIDGE_TOKEN_HEADER]: token },
    })
    expect(redirected.status).toBe(502)
    expect(disallowedHits).toBe(0)

    // 8. Closing the bridge immediately refuses subsequent connections.
    await bridge.close()
    await expect(
      udsRequest(sockPath, {
        path: '/v1/models',
        headers: { [BRIDGE_TOKEN_HEADER]: token },
      }),
    ).rejects.toThrow()
  })
})
