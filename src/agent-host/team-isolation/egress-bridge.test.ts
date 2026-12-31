import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tempFolder } from '../testing/temp'
import {
  BRIDGE_TOKEN_HEADER,
  isAllowedResolvedEgressIp,
  parseCanonicalIp,
  startTeamEgressBridge,
  type TeamEgressBridge,
} from './egress-bridge'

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
        res.on('error', reject)
        res.on('close', () => {
          if (!res.complete) reject(new Error('Response aborted before completion'))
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

  it('blocks DNS rebinding to metadata, link-local, non-explicit loopback, IPv4-mapped IPv6, and multi-record poisoning', async () => {
    const dir = await tempFolder('team-egress-rebind-')
    let upstreamHits = 0
    let receivedCookie: string | undefined
    let receivedForwarded: string | undefined

    const upstream = http.createServer((req, res) => {
      upstreamHits++
      receivedCookie = req.headers.cookie
      receivedForwarded = req.headers['x-forwarded-for'] as string | undefined
      if (req.url === '/v1/huge') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        const chunk = Buffer.alloc(1024 * 1024, 'A')
        for (let i = 0; i < 40; i++) res.write(chunk)
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => upstream.close(() => resolve())))
    const port = (upstream.address() as net.AddressInfo).port
    const token = 'bridge-token-rebind-0123456789abcdef'

    // Hostname target (non-literal loopback): DNS returning loopback / IPv4-mapped loopback /
    // metadata / link-local / poisoned multi-record list MUST all be rejected with 403.
    const poisonedCases: { label: string; ips: string[] }[] = [
      { label: 'cloud-metadata', ips: ['169.254.169.254'] },
      { label: 'ipv6-link-local', ips: ['fe80::1'] },
      { label: 'loopback-v4', ips: ['127.0.0.1'] },
      { label: 'loopback-v6', ips: ['::1'] },
      { label: 'ipv4-mapped-loopback', ips: ['::ffff:127.0.0.1'] },
      { label: 'ipv4-mapped-metadata', ips: ['::ffff:169.254.169.254'] },
      { label: 'multi-record-second-poisoned', ips: ['93.184.216.34', '169.254.169.254'] },
    ]

    for (const [idx, tc] of poisonedCases.entries()) {
      const sock = path.join(dir, `r${idx}.sock`)
      const bridge = await startTeamEgressBridge({
        socketPath: sock,
        targetBaseUrl: `http://llm.corp.internal:${port}/v1`,
        bridgeToken: token,
        authKind: 'bearer',
        localApiKey: 'secret-never-sent-to-rebound-ip',
        resolveHostAll: async () => tc.ips,
      })
      cleanups.push(() => bridge.close())

      const resp = await udsRequest(sock, {
        path: '/v1/chat/completions',
        headers: { [BRIDGE_TOKEN_HEADER]: token },
      })
      expect(resp.status, `expected 403 for ${tc.label}`).toBe(403)
    }
    expect(upstreamHits).toBe(0)

    // Explicit loopback literal: strips cookie / x-forwarded-for, rejects dot-segment prefix bypass,
    // and enforces response body size limit.
    const okSock = path.join(dir, 'ok-loopback.sock')
    const okBridge = await startTeamEgressBridge({
      socketPath: okSock,
      targetBaseUrl: `http://127.0.0.1:${port}/v1`,
      bridgeToken: token,
      authKind: 'none',
    })
    cleanups.push(() => okBridge.close())

    const dotBypass = await udsRequest(okSock, {
      path: '/./v1/models',
      headers: { [BRIDGE_TOKEN_HEADER]: token },
    })
    expect(dotBypass.status).toBe(403)

    const ok = await udsRequest(okSock, {
      path: '/v1/models',
      headers: {
        [BRIDGE_TOKEN_HEADER]: token,
        cookie: 'session=personal',
        'x-forwarded-for': '1.2.3.4',
      },
    })
    expect(ok.status).toBe(200)
    expect(receivedCookie).toBeUndefined()
    expect(receivedForwarded).toBeUndefined()

    // Oversized upstream response is aborted rather than buffering/streaming unboundedly.
    await expect(
      udsRequest(okSock, {
        path: '/v1/huge',
        headers: { [BRIDGE_TOKEN_HEADER]: token },
      }),
    ).rejects.toThrow()
  })

  it('blocks private IPv4 and IPv6 ULA addresses by default and enforces allowedApiCidrs with prohibited-range priority', async () => {
    const privateAndUla = [
      '10.0.1.50',
      '172.16.0.5',
      '192.168.1.10',
      '100.64.0.1',
      '198.18.0.1',
      'fd00::1',
      'fc00::1',
      'fec0::1',
      '::ffff:10.0.1.50',
      '::ffff:172.16.0.5',
      '::ffff:192.168.1.10',
      '::10.0.1.50',
    ]

    // Default (omitted allowedCidrs) and empty allowedCidrs MUST deny all private/ULA/mapped ranges,
    // even when given as an explicit literal private IP, while still allowing global unicast IPs.
    for (const ip of privateAndUla) {
      expect(
        isAllowedResolvedEgressIp(ip, { explicitLiteralIp: null }),
        `omitted allowedCidrs must deny ${ip}`,
      ).toBe(false)
      expect(
        isAllowedResolvedEgressIp(ip, { explicitLiteralIp: null, allowedCidrs: [] }),
        `empty allowedCidrs must deny ${ip}`,
      ).toBe(false)
    }
    expect(
      isAllowedResolvedEgressIp('10.0.1.50', {
        explicitLiteralIp: parseCanonicalIp('10.0.1.50'),
      }),
    ).toBe(false)
    expect(isAllowedResolvedEgressIp('93.184.216.34', { explicitLiteralIp: null })).toBe(true)
    expect(
      isAllowedResolvedEgressIp('2606:4700:4700::1111', {
        explicitLiteralIp: null,
        allowedCidrs: [],
      }),
    ).toBe(true)

    // Explicit CIDR authorization allows only matching ranges (including mapped IPv4) and rejects others.
    const allowedCidrs = ['10.0.1.0/24', 'fd12:3456::/32']
    expect(isAllowedResolvedEgressIp('10.0.1.50', { explicitLiteralIp: null, allowedCidrs })).toBe(
      true,
    )
    expect(
      isAllowedResolvedEgressIp('::ffff:10.0.1.50', { explicitLiteralIp: null, allowedCidrs }),
    ).toBe(true)
    expect(
      isAllowedResolvedEgressIp('fd12:3456::1', { explicitLiteralIp: null, allowedCidrs }),
    ).toBe(true)
    expect(isAllowedResolvedEgressIp('10.0.2.50', { explicitLiteralIp: null, allowedCidrs })).toBe(
      false,
    )
    expect(
      isAllowedResolvedEgressIp('192.168.1.10', { explicitLiteralIp: null, allowedCidrs }),
    ).toBe(false)
    expect(
      isAllowedResolvedEgressIp('::ffff:192.168.1.10', { explicitLiteralIp: null, allowedCidrs }),
    ).toBe(false)
    expect(isAllowedResolvedEgressIp('fd99::1', { explicitLiteralIp: null, allowedCidrs })).toBe(
      false,
    )

    // Always-prohibited ranges retain priority even under overly broad CIDR entries.
    const overlyBroad = [
      '0.0.0.0/0',
      '::/0',
      '169.254.0.0/16',
      'fe80::/10',
      '127.0.0.0/8',
      '::1/128',
    ]
    for (const denied of [
      '169.254.169.254',
      '::ffff:169.254.169.254',
      'fe80::1',
      '127.0.0.1',
      '::1',
      '::ffff:127.0.0.1',
      '0.0.0.0',
      '224.0.0.1',
    ]) {
      expect(
        isAllowedResolvedEgressIp(denied, { explicitLiteralIp: null, allowedCidrs: overlyBroad }),
        `prohibited ${denied} must stay denied even with broad CIDRs`,
      ).toBe(false)
    }

    // End-to-end bridge check: private-only DNS results fail closed when allowedCidrs is omitted,
    // empty, or does not cover every returned record.
    const dir = await tempFolder('te-priv-')
    const token = 'bridge-token-private-0123456789abcdef'
    const cases: { label: string; ips: string[]; allowedCidrs?: string[] }[] = [
      { label: 'private-omitted', ips: ['10.0.1.50'] },
      { label: 'private-empty', ips: ['10.0.1.50'], allowedCidrs: [] },
      { label: 'ula-omitted', ips: ['fd12:3456::1'] },
      { label: 'mapped-private-omitted', ips: ['::ffff:192.168.1.10'] },
      { label: 'private-multi-omitted', ips: ['10.0.1.50', '192.168.1.10'] },
      { label: 'public-and-private-omitted', ips: ['93.184.216.34', '10.0.1.50'] },
      {
        label: 'mixed-cidr-second-unauthorized',
        ips: ['10.0.1.50', '192.168.1.10'],
        allowedCidrs: ['10.0.1.0/24'],
      },
      {
        label: 'mixed-cidr-mapped-unauthorized',
        ips: ['10.0.1.50', '::ffff:192.168.1.10'],
        allowedCidrs: ['10.0.1.0/24'],
      },
      {
        label: 'mixed-cidr-public-unauthorized',
        ips: ['10.0.1.50', '93.184.216.34'],
        allowedCidrs: ['10.0.1.0/24'],
      },
    ]

    for (const [idx, tc] of cases.entries()) {
      const sock = path.join(dir, `p${idx}.sock`)
      const bridge = await startTeamEgressBridge({
        socketPath: sock,
        targetBaseUrl: 'http://llm.corp.internal:11434/v1',
        bridgeToken: token,
        authKind: 'bearer',
        localApiKey: 'secret-never-sent-to-unauthorized-private-ip',
        allowedCidrs: tc.allowedCidrs,
        resolveHostAll: async () => tc.ips,
      })
      cleanups.push(() => bridge.close())

      const resp = await udsRequest(sock, {
        path: '/v1/chat/completions',
        headers: { [BRIDGE_TOKEN_HEADER]: token },
      })
      expect(resp.status, `expected 403 for ${tc.label}`).toBe(403)
    }
  })

  it('uses the intranet CIDR rule across the local-use NAT64 prefix', () => {
    const allows = (ip: string, allowedCidrs?: string[]) =>
      isAllowedResolvedEgressIp(ip, { explicitLiteralIp: null, allowedCidrs })
    for (const ip of ['64:ff9b:1::', '64:ff9b:1:42::1', '64:ff9b:1:ffff:ffff:ffff:ffff:ffff']) {
      expect(allows(ip)).toBe(false)
      expect(allows(ip, [])).toBe(false)
      expect(allows(ip, ['64:ff9b:2::/48'])).toBe(false)
      expect(allows(ip, ['64:ff9b:1::/48'])).toBe(true)
    }
    expect(allows('64:ff9b:0:ffff:ffff:ffff:ffff:ffff')).toBe(true)
    expect(allows('64:ff9b:2::')).toBe(true)
  })

  it('judges NAT64 and 6to4 addresses by the IPv4 address inside as well', () => {
    const allows = (ip: string, allowedCidrs?: string[], literal = '') =>
      isAllowedResolvedEgressIp(ip, { explicitLiteralIp: parseCanonicalIp(literal), allowedCidrs })
    const everything = ['0.0.0.0/0', '::/0']
    const wrapped = (v4: string) => {
      const [a, b, c, d] = v4.split('.').map((part) => Number(part).toString(16).padStart(2, '0'))
      return [`64:ff9b::${v4}`, `64:ff9b::${a}${b}:${c}${d}`, `2002:${a}${b}:${c}${d}::1`]
    }

    for (const v4 of ['0.0.0.0', '127.0.0.1', '169.254.169.254', '224.0.0.1', '255.255.255.255']) {
      for (const ip of wrapped(v4)) {
        expect(allows(ip), ip).toBe(false)
        expect(allows(ip, [...everything, `${ip}/128`], ip), ip).toBe(false)
      }
    }
    for (const v4 of ['10.0.1.50', '100.64.0.1', '172.16.0.5', '192.168.1.10', '198.18.0.1']) {
      for (const ip of wrapped(v4)) {
        expect(allows(ip), ip).toBe(false)
        expect(allows(ip, []), ip).toBe(false)
        expect(allows(ip, ['::/0']), ip).toBe(false)
        expect(allows(ip, [`${v4}/32`]), ip).toBe(false)
        expect(allows(ip, [`${v4}/32`, `${ip}/128`]), ip).toBe(true)
      }
    }
    for (const ip of wrapped('93.184.216.34')) {
      expect(allows(ip), ip).toBe(true)
      expect(allows(ip, [`${ip}/128`]), ip).toBe(true)
      expect(allows(ip, ['93.184.216.34/32']), ip).toBe(false)
    }
  })

  it('lets no new request out while it is held', async () => {
    const hits: string[] = []
    const server = http.createServer((req, res) => {
      hits.push(req.url!)
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const { port } = server.address() as net.AddressInfo
    const socketPath = path.join(await tempFolder('te-hold-'), 'api.sock')
    const bridgeToken = 'bridge-token-hold-0123456789abcdef'
    const create = vi.spyOn(http, 'createServer')
    const bridge = await startTeamEgressBridge({
      ...{ socketPath, bridgeToken, targetBaseUrl: `http://127.0.0.1:${port}/v1` },
      ...{ authKind: 'bearer', localApiKey: 'key' },
    })
    cleanups.push(() => bridge.close())
    const listener = create.mock.results[0]!.value as http.Server
    create.mockRestore()
    const responses = new Map<string, http.ServerResponse>()
    listener.on('request', (req, res) => responses.set(req.url!, res))
    const headers = { [BRIDGE_TOKEN_HEADER]: bridgeToken }
    const settled: string[] = []
    const ask = (name: string) => {
      const answer = udsRequest(socketPath, { path: `/v1/${name}`, headers })
      const end = () => void settled.push(name)
      answer.then(end, end)
      return answer
    }

    bridge.setHeld(true)
    const first = ask('first')
    const gone = http.get({ socketPath, path: '/v1/gone', headers })
    gone.on('error', () => {})
    expect((await udsRequest(socketPath, { path: '/v1/models' })).status).toBe(403)
    await vi.waitFor(() => expect(responses.has('/v1/gone')).toBe(true))
    gone.destroy()
    await vi.waitFor(() => expect(responses.get('/v1/gone')?.destroyed).toBe(true))
    expect([hits, settled]).toEqual([[], []])
    bridge.setHeld(false)
    expect(await first).toEqual({ status: 200, body: 'ok' })
    expect(hits).toEqual(['/v1/first'])

    bridge.setHeld(true)
    const last = ask('last')
    await vi.waitFor(() => expect(responses.has('/v1/last')).toBe(true))
    await bridge.close()
    await last.catch(() => {})
    expect(settled).toEqual(['first', 'last'])
    expect(hits).toEqual(['/v1/first'])
  })
})
