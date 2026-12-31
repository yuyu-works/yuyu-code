import { describe, expect, it } from 'vitest'
import type { AgentId } from '@shared/agents'
import type { BotCarry } from '@shared/bot-tools'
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
  type OwnServer,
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

describe('libraryServers', () => {
  const router = { origin: 'http://127.0.0.1:1', token: 'token', allow: () => {} }

  function remote(name: string, spec: Partial<MarketServer['spec']> = {}): MarketServer {
    return {
      id: `manual:${name}`,
      name,
      title: name,
      source: 'manual',
      version: null,
      spec: {
        type: 'http',
        transport: 'streamable-http',
        url: `https://${name}.example/mcp`,
        headers: [],
        ...spec,
      } as MarketServer['spec'],
      agents: 'all',
      on: true,
    }
  }

  function names(
    servers: MarketServer[],
    options: { agentId?: AgentId; own?: OwnServer[]; taken?: string[] } = {},
  ): string[] {
    const { agentId = 'pi', ...rest } = options
    return libraryServers(servers, new Map(), agentId, ALL_TRANSPORTS, {
      platform: 'linux',
      router,
      ...rest,
    }).map((server) => server.name)
  }

  it("hands a Bot's session its own servers, which no other session gets", () => {
    const list = [remote('everyone'), { ...remote('chosen'), agents: [] as AgentId[] }]
    const given = (carry: BotCarry | null, also: string[] = []) =>
      libraryServers(list, new Map(), 'pi', ALL_TRANSPORTS, {
        platform: 'linux',
        router,
        carry,
        also,
      }).map((server) => server.name)
    const carry = { skills: new Set<string>(), mcp: new Set(['manual:chosen']), missing: [] }
    expect(given(null)).toEqual(['everyone'])
    expect(given({ ...carry, installed: true })).toEqual(['everyone', 'chosen'])
    expect(given({ ...carry, installed: false })).toEqual(['chosen'])
    // One a Workflow step names is handed whatever the Bot has.
    expect(given({ ...carry, mcp: new Set(), installed: false }, ['everyone'])).toEqual([
      'everyone',
    ])
  })

  describe('the names servers are handed under', () => {
    it('leave out an mcp_ the agent adds itself, for an agent that does (#10025)', () => {
      const list = [remote('mcp_keenable'), remote('mcp-docs'), remote('github')]
      expect(names(list)).toEqual(['keenable', 'docs', 'github'])
      expect(names(list, { agentId: 'codex' })).toEqual(['mcp_keenable', 'mcp-docs', 'github'])
    })

    it('keep the prefix where the plain name is another server', () => {
      expect(names([remote('mcp_docs'), remote('docs')])).toEqual(['mcp_docs', 'docs'])
      expect(names([remote('mcp_kettu')], { taken: ['kettu'] })).toEqual(['mcp_kettu'])
      const own: OwnServer[] = [
        { name: 'My-Docs', endpoint: { type: 'http', url: 'https://other.example/mcp' } },
      ]
      expect(names([remote('mcp_my_docs')], { own })).toEqual(['mcp_my_docs'])
      expect(names([remote('mcp_')])).toEqual(['mcp_'])
    })
  })

  it('skips missing header values until the session has them', () => {
    const notes = remote('notes', { headers: [{ name: 'X-Team', value: '${TEAM}' }] })
    const input = remote('input', {
      headers: [{ name: 'X-Key', input: true, required: true, secret: true }],
    })
    const skipped: string[] = []
    const options = {
      platform: 'linux' as const,
      env: {},
      router,
      skipped: (server: MarketServer, why: string) => skipped.push(`${server.name}: ${why}`),
    }
    const keys = new Map()
    expect(serverHeaders(input, keys, options)).toBe('input is missing a required value')
    expect(libraryServers([notes, input], keys, 'pi', ALL_TRANSPORTS, options)).toEqual([])
    expect(skipped).toEqual(['notes: key', 'input: key'])
    const ready = { ...options, env: { TEAM: 'one' } }
    expect(libraryServers([notes], keys, 'pi', ALL_TRANSPORTS, ready)).toHaveLength(1)
    expect(serverHeaders(notes, keys, ready)).toEqual({ 'X-Team': 'one' })
  })

  it('says which servers a session is not handed, and why (#10025)', () => {
    const skipped: string[] = []
    const servers = [
      remote('key', { headers: [{ name: 'X-Key', input: true, required: true, secret: true }] }),
      remote('sign', { oauth: { flow: 'browser' } }),
      { ...remote('off', { oauth: { flow: 'browser' } }), on: false },
      remote('fine'),
    ]
    const handed = libraryServers(servers, new Map(), 'pi', ALL_TRANSPORTS, {
      platform: 'linux',
      router,
      oauth: { access: () => null },
      skipped: (server, why) => skipped.push(`${server.name}: ${why}`),
    })
    expect(handed.map((server) => server.name)).toEqual(['fine'])
    expect(skipped).toEqual(['key: key', 'sign: sign-in'])
  })

  describe("a server the agent's own configuration has too (#10855)", () => {
    const same = (name: string, of = name): OwnServer => ({
      name,
      endpoint: { type: 'http', url: `https://${of}.example/mcp` },
    })
    const give = (
      agentId: AgentId,
      servers: MarketServer[],
      options: Partial<Parameters<typeof libraryServers>[4]> = {},
    ) => {
      const handed: string[] = []
      const copies: string[] = []
      const list = libraryServers(servers, new Map(), agentId, ALL_TRANSPORTS, {
        platform: 'linux',
        router,
        handed: (server, name, how) => handed.push(`${server.name} ${how} ${name}`),
        copies: (server, names) => copies.push(`${server.name}: ${names.join(', ')}`),
        ...options,
      })
      return {
        handed,
        copies,
        list: list.map((server) => [
          server.name,
          ...((server.type === 'http' && server.replaces) || []),
        ]),
      }
    }
    const agents: AgentId[] = ['claude-code', 'codex', 'pi', 'opencode', 'gemini', 'copilot']

    it('is not handed again when Kettu asks nothing more of it', () => {
      for (const agentId of agents) {
        const { list, handed } = give(agentId, [remote('docs')], { own: [same('docs')] })
        expect(list, agentId).toEqual([])
        expect(handed, agentId).toEqual(['docs own docs'])
      }
      // Not known to run its own, so it goes on getting Kettu's.
      expect(give('cursor', [remote('docs')], { own: [same('docs')] }).list).toEqual([['docs']])
    })

    it("uses the agent's own header variable without asking the session to fill it", () => {
      const headers = [{ name: 'X-Team', value: '${TEAM}' }]
      const skipped: string[] = []
      const { handed, list } = give('codex', [remote('docs', { headers })], {
        own: [{ ...same('docs'), values: { 'x-team': '${TEAM}' } }],
        env: {},
        skipped: (server) => skipped.push(server.name),
      })
      expect(skipped).toEqual([])
      expect(handed).toEqual(['docs own docs'])
      expect(list).toEqual([])
    })

    it("is Kettu's to run with tools off, held back, or a value or sign-in its own lacks", () => {
      const limited = { ...remote('docs'), toolsOff: ['write'] }
      const own = [same('docs')]
      const names = (servers: MarketServer[], more = {}) =>
        give('pi', servers, { own, ...more }).list
      const renamed = [['docs-yuyu', 'docs']]
      expect(names([limited])).toEqual(renamed)
      expect(names([remote('docs')], { holds: () => true })).toEqual(renamed)
      expect(names([remote('docs', { oauth: { flow: 'browser' } })])).toEqual(renamed)
      const headers = [{ name: 'X-Team', value: 'a' }]
      expect(names([remote('docs', { headers })])).toEqual(renamed)
      const with_ = (values: Record<string, string>) => ({ own: [{ ...same('docs'), values }] })
      expect(names([remote('docs', { headers })], with_({ 'x-team': 'b' }))).toEqual(renamed)
      expect(names([remote('docs', { headers })], with_({ 'x-team': 'a' }))).toEqual([])
    })

    it("puts Kettu's in the place of the agent's own, or says that it cannot", () => {
      const limited = [{ ...remote('docs'), toolsOff: ['write'] }]
      const own = [same('docs'), same('alias', 'docs')]
      const of = (agentId: AgentId, more = {}) => {
        const { list, copies } = give(agentId, limited, { own, ...more })
        return { list, copies }
      }
      for (const agentId of ['codex', 'pi'] as const)
        expect(of(agentId), agentId).toEqual({
          list: [['docs-yuyu', 'docs', 'alias']],
          copies: [],
        })
      expect(of('claude-code')).toEqual({ list: [['docs', 'alias']], copies: [] })
      expect(of('gemini')).toEqual({ list: [['docs', 'alias']], copies: ['docs: alias'] })
      expect(of('copilot').copies).toEqual(['docs: docs, alias'])
      expect(of('cursor').copies).toEqual(['docs: docs, alias'])
      const ownMcp = { sameName: 'own', leavesOut: false } as const
      expect(of('pi', { ownMcp }).copies).toEqual(['docs: docs, alias'])
    })

    it('stays beside another server of the same name', () => {
      for (const agentId of [...agents, 'cursor'] as AgentId[]) {
        const { list } = give(agentId, [remote('docs')], { own: [same('docs', 'other')] })
        expect(list, agentId).toEqual([['docs-yuyu']])
        const occupied = [same('docs', 'other'), same('docs-yuyu', 'third')]
        expect(give(agentId, [remote('docs')], { own: occupied }).list, agentId).toEqual([
          ['docs-yuyu-2'],
        ])
      }
      // Pi counts names that differ in - and _ as one, and one that is off still has its name.
      expect(give('pi', [remote('my-docs')], { own: [same('my_docs', 'other')] }).list).toEqual([
        ['my-docs-yuyu'],
      ])
      expect(give('pi', [remote('docs')], { reservedNames: ['docs'] }).list).toEqual([
        ['docs-yuyu'],
      ])
    })
  })
})

it('hands Profer distinct legal names and the last environment value for each key', () => {
  const names = [
    'KETTU-',
    'docs',
    'Docs',
    'lark-mcp',
    'lark-mcp-yuyu',
    'bad__name!',
    'prototype',
    '1',
    '_1',
    '---',
    'unnamed',
  ]
  const items = names.map((name) =>
    server(
      {
        type: 'stdio',
        runtime: 'node',
        command: 'node',
        args: [],
        env: [{ name: 'VAR', value: 'configured' }],
      },
      { name, id: 'manual:' + name, run: { mode: 'agent' } },
    ),
  )
  const sent = libraryServers(items, new Map(), 'profer', ALL_TRANSPORTS, {
    platform: 'darwin',
    taken: ['kettu'],
    node: { command: '/node', env: { VAR: 'runtime', Var: 'other' } },
  })
  expect(sent.map((s) => s.name)).toEqual([
    'KETTU--2',
    'docs',
    'Docs-2',
    'lark-mcp-yuyu',
    'lark-mcp-yuyu-2',
    'bad-name-',
    'prototype-yuyu',
    '1',
    '_1-2',
    '---',
    'unnamed-2',
  ])
  expect(sent[0]).toMatchObject({
    env: [
      { name: 'VAR', value: 'configured' },
      { name: 'Var', value: 'other' },
    ],
  })
})
