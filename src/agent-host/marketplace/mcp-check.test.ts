import { expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import { checkMcp } from './mcp-check'
import { keysFor } from './servers'

it('asks a server nothing while its keys wait to be confirmed for its address', async () => {
  const at = (url: string): MarketServer => ({
    id: 'manual:notes',
    name: 'notes',
    title: 'Notes',
    source: 'manual',
    version: null,
    spec: {
      type: 'http',
      transport: 'streamable-http',
      url,
      headers: [{ name: 'X-Key', input: true, secret: true, required: true }],
    },
    agents: 'all',
    on: true,
  })
  const asked: string[] = []
  const options = {
    env: {},
    home: '/',
    platform: 'darwin' as const,
    fetch: (async (url, init) => {
      asked.push(`${String(url)} ${new Headers(init?.headers).get('x-key')}`)
      return new Response('', { status: 503 })
    }) as typeof fetch,
  }
  const keys = keysFor(at('https://one.example/mcp').spec, { 'X-Key': 'tok-1' })
  expect(await checkMcp(at('https://two.example/mcp'), keys, options)).toEqual({
    state: 'error',
    reason: 'missing-variable',
    detail: 'X-Key',
    held: true,
  })
  expect(asked).toEqual([])

  await checkMcp(at('https://one.example/v2'), keys, options)
  expect(asked).toEqual(['https://one.example/v2 tok-1'])
})
