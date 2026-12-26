import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
  const keys = keysFor(at('https://one.example/mcp'), { 'X-Key': 'tok-1' })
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

it('reports a missing header variable without probing the server', async () => {
  const server: MarketServer = {
    id: 'manual:notes',
    name: 'notes',
    title: 'Notes',
    source: 'manual',
    version: null,
    spec: {
      type: 'http',
      transport: 'streamable-http',
      url: 'https://notes.example/mcp',
      headers: [{ name: 'X-Team', value: '${TEAM}' }],
    },
    agents: 'all',
    on: true,
  }
  const asked: string[] = []
  const result = await checkMcp(server, new Map(), {
    env: {},
    home: '/',
    platform: 'linux',
    fetch: async (url) => {
      asked.push(String(url))
      return new Response('', { status: 503 })
    },
  })
  expect(result).toMatchObject({ state: 'error', reason: 'missing-variable', detail: 'TEAM' })
  expect(asked).toEqual([])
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

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

// Answers each request with the next page, its tools given as the JSON the server writes.
const SERVER = `
const pages = JSON.parse(process.argv[2])
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  const at = Number(params?.cursor ?? 0)
  const next = at + 1 < pages.length ? ',"nextCursor":"' + (at + 1) + '"' : ''
  const result = method === 'initialize'
    ? JSON.stringify({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } })
    : '{"tools":' + pages[at] + next + '}'
  process.stdout.write('{"jsonrpc":"2.0","id":' + JSON.stringify(id) + ',"result":' + result + '}\\n')
})
`

async function check(pages: string[]) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kettu-mcp-check-'))
  dirs.push(dir)
  const file = path.join(dir, 'server.cjs')
  await writeFile(file, SERVER)
  const server: MarketServer = {
    id: 'manual:s',
    name: 's',
    title: 's',
    source: 'manual',
    version: null,
    spec: {
      type: 'stdio',
      command: process.execPath,
      args: [file, JSON.stringify(pages)],
      env: [],
    },
    agents: 'all',
    on: true,
  }
  let listed: readonly unknown[] | null = null
  const result = await checkMcp(server, new Map(), {
    env: process.env,
    home: dir,
    platform: process.platform as Platform,
    listed: (tools) => (listed = tools),
  })
  return { result, listed: JSON.stringify(listed) }
}

describe('checkMcp', () => {
  it('hands on the tools of every page as the server wrote them', async () => {
    const first =
      '{"name":"a","inputSchema":{"type":"object","properties":{"__proto__":{"type":"string"}}}}'
    const second = '{"name":"b","inputSchema":{"type":"object"}}'
    const { result, listed } = await check([`[${first}]`, `[${second}]`])
    expect(result).toMatchObject({ state: 'connected', tools: 2 })
    expect(listed).toBe(`[${first},${second}]`)
  })

  it('takes nothing from a server whose tools are not what the protocol says', async () => {
    const { result, listed } = await check(['[{"name":"a"}]'])
    expect(result).toMatchObject({ state: 'error' })
    expect(listed).toBe('null')
  })
})
