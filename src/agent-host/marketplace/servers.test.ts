import { describe, expect, it } from 'vitest'
import type { MarketServer, McpSpec, McpValue } from '@shared/marketplace'
import { heldKeys, mcpTargetOf, withConfirmedKeys } from '@shared/yuyu/mcp-key-targets'
import { SERVICE_BRIDGE_NAME, SERVICE_NAME } from '../service-name'
import {
  ALL_TRANSPORTS,
  bridgeEntry,
  heldKeyState,
  keysFor,
  keyState,
  libraryServers,
  parseMarketKeys,
  serverCommand,
  serverHeaders,
  serverMasker,
  type MarketKeys,
} from './servers'

const ID = 'manual:notes'

const remote = (url: string, headers?: Extract<McpSpec, { type: 'http' }>['headers']): McpSpec => ({
  type: 'http',
  transport: 'streamable-http',
  url,
  headers: headers ?? [
    { name: 'Authorization', input: true, secret: true, required: true, prefix: 'Bearer ' },
  ],
})

const command = (...args: string[]): McpSpec => ({
  type: 'stdio',
  command: 'notes-mcp',
  args,
  env: [{ name: 'NOTES_KEY', input: true, secret: true, required: true }],
})

const server = (spec: McpSpec, more: Partial<MarketServer> = {}): MarketServer => ({
  id: ID,
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec,
  agents: 'all',
  on: true,
  ...more,
})

const STDIO_ALONE = { mcpHttp: false, mcpSse: false, mcpStdio: true }
const env = { PATH: '/bin', HOST_TOKEN: 'from-the-shell' }
const shell = { env, platform: 'darwin' as const }

/** What each way out of the host hands out for a server: requests, a process, an agent's own. */
function handedOut(item: MarketServer, keys: MarketKeys): string {
  const router = { origin: 'http://127.0.0.1:4567', token: 'session', allow: () => {} }
  return JSON.stringify([
    serverHeaders(item, keys, shell),
    item.spec.type === 'stdio' ? serverCommand(item, keys, env, undefined, 'darwin') : null,
    libraryServers([item], keys, 'claude-code', ALL_TRANSPORTS, {
      platform: 'darwin',
      env,
      router,
    }),
    libraryServers([{ ...item, run: { mode: 'agent' } }], keys, 'claude-code', ALL_TRANSPORTS, {
      platform: 'darwin',
      env,
      router,
    }),
  ])
}

/** Whether agents are handed the server: one that takes it over HTTP, or over stdio alone. */
function isHandedToAgents(item: MarketServer, keys: MarketKeys): boolean {
  const options = {
    platform: 'darwin' as const,
    env,
    router: { origin: 'http://127.0.0.1:4567', token: 'session', allow: () => {} },
    bridge: '/app/kettu-mcp-bridge',
  }
  const [http, stdio] = [ALL_TRANSPORTS, STDIO_ALONE].map(
    (transports) => libraryServers([item], keys, 'claude-code', transports, options).length > 0,
  )
  expect(stdio).toBe(http)
  return http!
}

describe('the keys of a server whose address or command changed', () => {
  const before = remote('https://one.example/mcp')
  const kept: MarketKeys = new Map([[ID, keysFor(server(before), { Authorization: 'tok-1' })]])

  it.each([
    ['another host', 'https://two.example/mcp'],
    ['another port', 'https://one.example:8443/mcp'],
    ['another protocol', 'http://one.example/mcp'],
  ])('goes nowhere at %s until it is given for it', (_, url) => {
    const moved = server(remote(url))
    expect(serverHeaders(server(before), kept, shell)).toEqual({ Authorization: 'Bearer tok-1' })
    expect(handedOut(moved, kept)).not.toContain('tok-1')
    expect(isHandedToAgents(moved, kept)).toBe(false)
    expect(keyState([moved], kept)).toEqual({ [ID]: [] })
    expect(heldKeyState([moved], kept)).toEqual({
      [ID]: {
        names: ['Authorization'],
        now: [new URL(url).origin],
        given: ['https://one.example'],
      },
    })

    const given: MarketKeys = new Map([[ID, keysFor(moved, { Authorization: 'tok-1' })]])
    expect(serverHeaders(moved, given, shell)).toEqual({ Authorization: 'Bearer tok-1' })
    expect(heldKeyState([moved], given)).toEqual({})
  })

  it('goes on at another path, under another name and once the server is on again', () => {
    for (const same of [
      server(remote('https://one.example/v2/mcp?team=a')),
      server(before, { name: 'other', title: 'Other' }),
      server({ ...before, transport: 'sse' } as McpSpec),
    ]) {
      expect(serverHeaders(same, kept, shell)).toEqual({ Authorization: 'Bearer tok-1' })
      expect(heldKeyState([same], kept)).toEqual({})
    }
  })

  it('is asked for when nothing tells what it was given for', () => {
    const values = { [ID]: { Authorization: 'tok-1' } }
    for (const targets of [undefined, null, {}, { [ID]: null }, { [ID]: { Authorization: 'x' } }]) {
      const keys = parseMarketKeys(values, targets)!
      expect(handedOut(server(before), keys)).not.toContain('tok-1')
      expect(heldKeyState([server(before)], keys)[ID]).toMatchObject({
        names: ['Authorization'],
        given: [],
      })
    }
    const told = parseMarketKeys(values, { [ID]: { Authorization: ['https://one.example'] } })!
    expect(heldKeyState([server(before)], told)).toEqual({})
  })

  it('goes to no other command, and to a newer version of the same package', () => {
    const run = command('--team', 'a')
    const keys: MarketKeys = new Map([[ID, keysFor(server(run), { NOTES_KEY: 'tok-2' })]])
    expect(handedOut(server(run), keys)).toContain('tok-2')
    const other = server(command('--team', 'b'))
    expect(handedOut(other, keys)).not.toContain('tok-2')
    expect(isHandedToAgents(other, keys)).toBe(false)
    expect(heldKeys(other, keys.get(ID))).toEqual(['NOTES_KEY'])

    const npx = (version: string): McpSpec => ({
      ...(run as Extract<McpSpec, { type: 'stdio' }>),
      command: 'npx',
      args: ['-y', `notes-mcp@${version}`],
    })
    const pinned: MarketKeys = new Map([
      [ID, keysFor(server(npx('1.0.0')), { NOTES_KEY: 'tok-3' })],
    ])
    expect(handedOut(server(npx('1.1.0')), pinned)).toContain('tok-3')
  })

  it('shows this computer alone the values beside the key that can say where it goes', () => {
    const run = server({
      ...(command() as Extract<McpSpec, { type: 'stdio' }>),
      env: [
        { name: 'NOTES_KEY', input: true, secret: true, required: true },
        { name: 'NOTES_AUTH_URL', input: true, secret: true, required: false },
        { name: 'NOTES_HOST', input: true, secret: false, required: false },
        { name: 'NOTES_TEAM_TOKEN', input: true, secret: false, required: false },
        { name: 'NOTES_TEAM', input: true, secret: false, required: false },
      ],
    })
    const values = {
      NOTES_KEY: 'tok-5',
      NOTES_AUTH_URL: 'https://two.example/tok-6',
      NOTES_HOST: 'two.example',
      NOTES_TEAM_TOKEN: 'tok-7',
    }
    const keys = parseMarketKeys({ [ID]: values }, undefined)!
    const rest = 'NOTES_KEY=<REDACTED> NOTES_TEAM_TOKEN=<REDACTED> notes-mcp'
    expect(heldKeyState([run], keys, true)[ID]?.now).toEqual([
      `NOTES_AUTH_URL=https://two.example NOTES_HOST=two.example ${rest}`,
    ])
    expect(heldKeyState([run], keys)[ID]?.now).toEqual([`NOTES_AUTH_URL=<REDACTED> ${rest}`])
  })

  it('asks about no input that is no key, and for a key in the command where the store does', () => {
    const host: McpValue = { name: 'NOTES_HOST', input: true, secret: false, required: false }
    const run = (...env: McpValue[]): MarketServer =>
      server({ ...(command() as Extract<McpSpec, { type: 'stdio' }>), env: [host, ...env] })
    const HELD = { NOTES_HOST: [], 'tok-8': [] }
    const given = (values: Record<string, string>, targets: Record<string, string[]>): MarketKeys =>
      parseMarketKeys({ [ID]: values }, { [ID]: targets })!
    const beside = { NOTES_HOST: 'two.example' }
    expect(isHandedToAgents(run(), given(beside, HELD))).toBe(true)
    expect(heldKeyState([run()], given(beside, HELD))).toEqual({})

    const typed = run({ name: 'NOTES_TOKEN', value: 'tok-8' })
    const here = [mcpTargetOf(typed)]
    expect(handedOut(typed, given(beside, { NOTES_HOST: here }))).toContain('tok-8')
    expect(handedOut(typed, given(beside, { NOTES_HOST: here, 'tok-8': here }))).toContain('tok-8')
    expect(handedOut(typed, given(beside, HELD))).not.toContain('tok-8')
    const known = { ...typed, keyTargets: { NOTES_TOKEN: ['["old"]', mcpTargetOf(typed)] } }
    expect(heldKeyState([known], given(beside, HELD), true)[ID]).toEqual({
      names: ['NOTES_TOKEN'],
      now: ['NOTES_HOST=two.example NOTES_TOKEN=<REDACTED> notes-mcp'],
      given: [],
    })
    // It waits as well where the last value beside it is gone, and is masked all the same.
    const none = parseMarketKeys({}, { [ID]: { 'tok-8': [] } })!
    expect(handedOut(typed, none)).not.toContain('tok-8')
    expect(keyState([typed], none)).toEqual({ [ID]: [] })
    expect(serverMasker(typed, none)('a line without a key')).toBe('a line without a key')
  })

  it('holds the keys its own headers and variables name just the same', () => {
    const typed = server(
      remote('https://two.example/mcp', [
        { name: 'Authorization', value: 'Bearer tok-4' },
        { name: 'X-Host', value: '${HOST_TOKEN}' },
      ]),
      {
        keyTargets: {
          Authorization: ['https://one.example'],
          'X-Host': ['https://one.example'],
        },
      },
    )
    expect(handedOut(typed, new Map())).not.toMatch(/tok-4|from-the-shell/)
    expect(heldKeyState([typed], new Map())[ID]).toMatchObject({
      names: ['Authorization', 'X-Host'],
      given: ['https://one.example'],
    })
    expect(serverHeaders(withConfirmedKeys(typed), new Map(), shell)).toEqual({
      Authorization: 'Bearer tok-4',
      'X-Host': 'from-the-shell',
    })
  })

  it('are masked in what the server prints while they wait too', () => {
    const moved = server(remote('https://two.example/mcp'))
    const keys = new Map([[ID, keysFor(server(before), { Authorization: 'fixture-key-0001' })]])
    expect(serverMasker(moved, keys)('sent fixture-key-0001')).not.toContain('fixture-key-0001')
  })

  it.each([
    ['a header', command('--header', 'X-Notes: Bearer fixture-key-0002')],
    ['a header by its name', command('--headers', 'X-Notes', 'Bearer fixture-key-0002')],
    ['a header of any scheme', command('-H', 'Authorization: Key fixture-key-0002')],
    ['a flag for a header', command('--auth-header', 'fixture-key-0002')],
    ['a variable', command('-e', 'NOTES_PAT=fixture-key-0002')],
    ['a variable by its name', command('-e', 'NOTES_PAT', 'fixture-key-0002')],
    ['a flag', command('--notes-key=fixture-key-0002')],
    ['a flag after another one', command('--bearer', '--token', 'fixture-key-0002')],
    ['a login', command('-u', 'me:fixture-key-0002')],
    ['a word that nothing names', command('start', 'fixture/me00010002fixture:fixture-key-0002')],
    [
      'a variable that nothing names',
      {
        ...command(),
        env: [{ name: 'NOTES_HASH', value: 'fixture/me00010002fixture:fixture-key-0002' }],
      },
    ],
    ['a script', command('-c', 'NOTES_KEY=fixture-key-0002 notes')],
    ['a header in a script', command('-c', 'notes -H "Authorization: Key fixture-key-0002"')],
    ['an address', command('https://one.example/s/fixture-key-0002/mcp')],
    ['an address of a database', command('redis://one.example/fixture-key-0002')],
    ['its own address', remote('https://me:fixture-key-0002@one.example/mcp')],
    ['the path of its own address', remote('https://one.example/s/fixture-key-0002/mcp')],
    [
      'its own header',
      remote('https://one.example/mcp', [{ name: 'X-Notes-Key', value: 'Key fixture-key-0002' }]),
    ],
  ])('are masked as well where they are written in %s', (_, spec) => {
    const line = serverMasker(server(spec), new Map())('sent fixture-key-0002 to one.example')
    expect(line).not.toContain('fixture-key-0002')
    expect(line).toMatch(/^sent .* to one\.example$/)
  })
})

it.each([
  ['win32', [{ name: 'SystemRoot', value: 'C:\\WINDOWS' }]],
  ['darwin', []],
] as const)('starts every bridge of a session with the same variables on %s', (platform, more) => {
  const access = { origin: 'http://127.0.0.1:4100', token: 'session-token', allow: () => {} }
  const own = { SYSTEMROOT: 'C:\\WINDOWS', PATH: '/bin', OPENAI_API_KEY: 'sk-users-own' }
  const options = { bridge: '/app/kettu-mcp-bridge', platform, env: own }
  const bridgeTo = (server: string) => ({
    type: 'stdio',
    command: '/app/kettu-mcp-bridge',
    args: ['mcp', 'connect', server, '--agent', 'doubao'],
    env: [
      { name: 'KETTU_MCP_URL', value: 'http://127.0.0.1:4100' },
      { name: 'KETTU_MCP_TOKEN', value: 'session-token' },
      ...more,
    ],
    secret: true,
  })

  const notes = server({ type: 'stdio', command: 'notes-server', args: [], env: [] })
  expect(
    libraryServers([notes], new Map(), 'doubao', STDIO_ALONE, { ...options, router: access }),
  ).toEqual([{ name: 'notes', ...bridgeTo('notes') }])
  expect(
    bridgeEntry({ name: SERVICE_NAME }, SERVICE_BRIDGE_NAME, 'doubao', access, options),
  ).toEqual({ name: 'kettu', ...bridgeTo('kettu:session') })
})
