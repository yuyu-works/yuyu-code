import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { readProviderBalance } from './balance'

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

it('keeps balance reads at the configured address', async () => {
  let hits = 0
  const destination = createServer((_req, res) => {
    hits++
    res.end('{"amount":42}')
  })
  const location = await listen(destination)
  const provider = createServer((_req, res) => {
    res.writeHead(302, { location })
    res.end()
  })
  try {
    const url = await listen(provider)
    const balance = await readProviderBalance(
      {
        isLocal: false,
        authKind: 'x-api-key',
        currency: 'USD',
        headers: {},
        balanceSpec: { reader: 'custom', url, jsonPath: 'amount' },
      },
      'test-key',
      fetch,
    )
    expect(hits).toBe(0)
    expect(balance?.error).toBeTruthy()
    expect(balance?.total).toBeNull()
  } finally {
    await Promise.all(
      [provider, destination].map(
        (server) => new Promise<void>((resolve) => server.close(() => resolve())),
      ),
    )
  }
})

it('masks provider credentials in balance errors', async () => {
  const balance = await readProviderBalance(
    {
      isLocal: false,
      currency: 'USD',
      headers: { 'X-Account': 'sample-header', 'X-Custom': 'opaque' },
      balanceSpec: {
        reader: 'custom',
        url: 'https://example.test/balance?token=sample%2Bquery',
        jsonPath: 'amount',
      },
    },
    'test-key',
    async () => {
      throw new Error('Unavailable: sample-header sample+query sample%2Bquery opaque')
    },
  )
  expect(balance?.error).toContain('Unavailable')
  expect(balance?.error).not.toContain('sample')
  expect(balance?.error).not.toContain('opaque')
})

it('reads New API token usage at the trailing slash route', async () => {
  const seen: [string | undefined, string | undefined][] = []
  const server = createServer((req, res) => {
    seen.push([req.url, req.headers.authorization])
    if (req.url === '/api/usage/token') {
      res.writeHead(301, { location: '/api/usage/token/' })
    } else if (req.url === '/api/usage/token/') {
      res.end(JSON.stringify({ data: { total_available: 500_000 } }))
      return
    } else res.writeHead(404)
    res.end()
  })
  try {
    const base = await listen(server)
    const balance = await readProviderBalance(
      {
        isLocal: false,
        authKind: 'bearer',
        headers: {},
        currency: 'USD',
        endpoints: { chat: `${base}/v1` },
        balanceSpec: { reader: 'new-api' },
      },
      'test-key',
      fetch,
    )
    expect(seen.slice(-2)).toEqual([
      ['/api/usage/token', 'Bearer test-key'],
      ['/api/usage/token/', 'Bearer test-key'],
    ])
    expect(balance?.total).toBe(1)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

const balanceUrl = 'http://provider.test/balance?currency=usd'
const slashUrl = 'http://provider.test/balance/?currency=usd'
const custom = {
  isLocal: false,
  authKind: 'x-api-key',
  currency: 'USD',
  headers: {},
  balanceSpec: { reader: 'custom', url: balanceUrl, jsonPath: 'amount' },
} as const

it.each([
  'http://other.test/balance/?currency=usd',
  'http://provider.test:8080/balance/?currency=usd',
  'https://provider.test/balance/?currency=usd',
  '/other/?currency=usd',
  '/balance/?currency=eur',
  '/balance/',
  '/balance//?currency=usd',
  'http://user@provider.test/balance/?currency=usd',
])('keeps the configured balance route for %s', async (location) => {
  const requests: string[] = []
  const balance = await readProviderBalance(custom, 'test-key', async (input, init) => {
    if (new Headers(init?.headers).has('x-api-key')) requests.push(String(input))
    return new Response(null, { status: 302, headers: { location } })
  })
  expect(requests).toEqual([balanceUrl])
  expect(balance?.error).toBeTruthy()
})

it.each([301, 302, 307, 308])(
  'allows a single trailing slash correction for HTTP %i',
  async (status) => {
    const requests: string[] = []
    const balance = await readProviderBalance(custom, 'test-key', async (input, init) => {
      requests.push(String(input))
      expect(init?.redirect).toBe('manual')
      const location = requests.length === 1 ? slashUrl : balanceUrl
      return new Response(null, { status, headers: { location } })
    })
    expect(requests).toEqual([balanceUrl, slashUrl])
    expect(balance?.error).toBeTruthy()
  },
)
