import { homedir } from 'node:os'
import { expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import type { Platform } from '@shared/platform'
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

it('tells the last line of a server that ends without the keys in its command', async () => {
  const script = 'console.error(process.argv[1], process.env.NOTES_KEY, "end"); process.exit(1)'
  const server: MarketServer = {
    id: 'manual:notes',
    name: 'notes',
    title: 'Notes',
    source: 'manual',
    version: null,
    spec: {
      type: 'stdio',
      command: process.execPath,
      args: ['-e', script, '--', '--notes-key=notes-key-0001'],
      env: [{ name: 'NOTES_KEY', value: 'notes-key-0002' }],
    },
    agents: 'all',
    on: true,
  }
  const options = { env: process.env, home: homedir(), platform: process.platform as Platform }
  expect(await checkMcp(server, new Map(), options)).toEqual({
    state: 'error',
    reason: 'exited',
    detail: '--notes-key=<redacted> <redacted> end',
  })
})
