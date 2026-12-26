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
