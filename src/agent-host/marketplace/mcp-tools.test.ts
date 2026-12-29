import { mkdir, mkdtemp, readFile, rename, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { mcpProjectsEdit } from '@shared/mcp-server-edit'
import { pluginCallerId } from '@shared/plugin-caller'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { SettingsStore } from '../../main/settings'
import { answerSettingsCall, applySettingsChange } from '../../main/settings-call'
import { mergeSettings, validateSettingsPatch } from '../../main/settings-schema'
import { gateFor, type AccessTier, type GateAction } from '../permission-gates'
import { mockHomeGrant } from '../testing/home-grant'
import { describe, expect, it, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { AgentStatus } from '@shared/agent-host'
import type { AgentId } from '@shared/agents'
import type { CatalogServer, MarketServer, McpOAuth } from '@shared/marketplace'
import type { McpServerInsight } from '@shared/mcp-insight'
import { isMcpRestore, type McpRestore } from '@shared/mcp-switch'
import type { McpChangeOutcome } from '@shared/thread'
import {
  ADD_MCP_SERVER,
  CHECK_MCP_SERVER,
  LIST_MCP_SERVERS,
  McpStaleUndo,
  McpTools,
  READ_MCP_SERVER,
  SWITCH_MCP_SERVERS,
  type McpAnswer,
  type McpAsk,
  type McpToolsDeps,
} from './mcp-tools'

const CALLER = { sessionId: 's1', project: '/p' }
const KEY = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'

function text(result: CallToolResult): string {
  return result.content.map((part) => ('text' in part ? part.text : '')).join('\n')
}

function agent(id: AgentId, name: string): AgentStatus {
  return { id, name, registered: true } as AgentStatus
}

const AGENTS = [agent('claude-code', 'Claude Code'), agent('codex', 'Codex')]

function github(overrides: Partial<MarketServer> = {}): MarketServer {
  return {
    id: 'io.github.github/github-mcp-server',
    name: 'github',
    title: 'GitHub',
    source: 'registry',
    version: '1.0.0',
    spec: {
      type: 'http',
      transport: 'streamable-http',
      url: 'https://api.githubcopilot.com/mcp/',
      headers: [
        { name: 'Authorization', input: true, secret: true, required: true, prefix: 'Bearer ' },
        { name: 'X-Team', value: 'kept-team-value' },
        { name: 'X-Ref', value: '${TEAM_REF}' },
      ],
    },
    agents: 'all',
    on: true,
    ...overrides,
  }
}

const INSIGHT: McpServerInsight = {
  serverId: 'io.github.github/github-mcp-server',
  state: { state: 'idle' },
  tools: [
    {
      name: 'create_issue',
      summary: 'Creates an issue.',
      bytes: 10,
      tags: ['changes'],
      off: false,
    },
    { name: 'get_me', summary: 'Who you are.', bytes: 10, tags: ['read-only'], off: false },
  ],
  agents: [],
  changes: null,
}

const CATALOG: CatalogServer = {
  id: 'io.github.example/notes',
  title: 'Notes',
  publisher: 'Example',
  official: false,
  description: '',
  version: '2.0.0',
  updated: null,
  repository: null,
  website: null,
  brand: null,
  spec: {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@example/notes@2.0.0'],
    env: [{ name: 'NOTES_TOKEN', input: true, secret: true, required: true }],
  },
}

function harness(
  start: MarketServer[] = [github()],
  insight: McpServerInsight = INSIGHT,
  options?: {
    canCheck?: boolean
    directSwitch?: boolean
    beforeWrite?: () => void
    library?: Pick<McpToolsDeps, 'servers' | 'put' | 'saveProjects'>
    tier?: AccessTier
    detectSignIn?: (url: string) => Promise<McpOAuth | null>
    catalog?: readonly CatalogServer[]
  },
) {
  let servers = start
  const puts: MarketServer[][] = []
  const asked: McpAsk[] = []
  const recorded: { ask: McpAsk; restore: McpRestore[] }[] = []
  const settled: { outcome: McpChangeOutcome; restore?: McpRestore[] }[] = []
  const checks: string[] = []
  const checkedServers: MarketServer[] = []
  const detectedUrls: string[] = []
  let answer: (given: McpAnswer) => void = () => {}
  const tools = new McpTools({
    servers: () => servers,
    insight: (id) => (id === insight.serverId ? insight : null),
    lastCheck: () => ({ state: 'needs-sign-in' }),
    canCheck: () => options?.canCheck ?? true,
    check: async (server) => {
      checks.push(server.id)
      checkedServers.push(server)
      return { state: 'connected', tools: 3, startMs: 1, initializeMs: 1, toolsMs: 1 }
    },
    failedCalls: async (serverId) => [
      {
        at: 0,
        serverId,
        sessionId: null,
        agentId: null,
        tool: 'create_issue',
        ms: 5,
        bytes: 0,
        result: 'error',
        error: `bad token ${KEY}`,
      },
    ],
    logs: (serverId) => [
      {
        instance: 'i1',
        serverId,
        sessionId: null,
        folder: '/p',
        running: true,
        text: `starting\nAuthorization: Bearer ${KEY}\n`,
      },
    ],
    mask: () => (value) => value.split(KEY).join('<redacted>'),
    keysSet: () => [],
    waitsFor: () => [],
    agents: () => AGENTS,
    project: async (path) => (path === '/p' || path === '/q' ? resolve(path) : null),
    sessionFolder: () => '/p',
    detectSignIn: async (url) => {
      detectedUrls.push(url)
      return options?.detectSignIn ? await options.detectSignIn(url) : null
    },
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
    catalogServer: async (id) => (id === CATALOG.id ? CATALOG : null),
    saveProjects: async (mcpProjects) => {
      options?.beforeWrite?.()
      const current = {
        ...DEFAULT_SETTINGS,
        marketplace: { ...DEFAULT_SETTINGS.marketplace, mcp: servers },
      }
      const patch = validateSettingsPatch({ marketplace: { mcpProjects } })
      servers = mergeSettings(current, patch).marketplace.mcp
    },
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
    catalogServer: async (id) => (id === CATALOG.id ? CATALOG : null),
=======
    catalogServer: async (id) =>
      (options?.catalog ?? [CATALOG]).find((entry) => entry.id === id) ?? null,
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
    put: async (next) => {
      options?.beforeWrite?.()
      puts.push(next)
      const byId = new Map(servers.map((server) => [server.id, server]))
      for (const server of next) byId.set(server.id, server)
      servers = [...byId.values()]
    },
    ...options?.library,
    ...(options?.directSwitch !== undefined || options?.tier !== undefined
      ? {
          ...(options?.directSwitch !== undefined
            ? { directSwitch: () => options.directSwitch! }
            : {}),
          ...(options?.tier !== undefined
            ? { gate: (_sessionId: string, action: GateAction) => gateFor(options.tier!, action) }
            : {}),
          recorded: (_sessionId, ask, restore) => {
            recorded.push({ ask, restore })
            return 'rec-1'
          },
        }
      : {}),
    ask: (_, ask) => {
      asked.push(ask)
      return { entryId: 'e1', answer: new Promise((resolve) => (answer = resolve)) }
    },
    settle: (_, __, outcome, restore) => settled.push({ outcome, restore }),
    newId: () => 'fixed',
  })
  return {
    tools,
    puts,
    asked,
    recorded,
    settled,
    checks,
    checkedServers,
    detectedUrls,
    servers: () => servers,
    setServers: (next: MarketServer[]) => (servers = next),
    answer: (given: McpAnswer) => answer(given),
  }
}

describe('reading the library', () => {
  it.each([github(), github({ spec: CATALOG.spec })])(
    'keeps the last result available without starting a $spec.type check in read-only mode',
    async (server) => {
      const h = harness([server], INSIGHT, { canCheck: false })
      const input = { server: server.name }
      const result = await h.tools.call(CALLER, CHECK_MCP_SERVER, input)
      expect(result.isError).toBe(true)
      expect(text(result)).toContain(READ_MCP_SERVER)
      const last = { check: { state: 'needs-sign-in' } }
      const read = await h.tools.call(CALLER, READ_MCP_SERVER, input)
      expect(read.structuredContent).toMatchObject(last)
      expect((await h.tools.call(CALLER, LIST_MCP_SERVERS, {})).structuredContent).toMatchObject({
        servers: [last],
      })
      expect(h.checks).toEqual([])
      expect(h.asked).toEqual([])
    },
  )

  it('lists, reads and checks without asking', async () => {
    const h = harness()
    expect(text(await h.tools.call(CALLER, LIST_MCP_SERVERS, {}))).toContain('github "GitHub"')
    await h.tools.call(CALLER, READ_MCP_SERVER, { server: 'github' })
    expect(text(await h.tools.call(CALLER, CHECK_MCP_SERVER, { server: 'github' }))).toContain(
      'connected, 3 tools',
    )
    expect(h.asked).toEqual([])
    expect(h.puts).toEqual([])
  })

  // A key the user stored, a fixed value and a key in an error or in stderr never reach the agent.
  it('shows no key in what it reads', async () => {
    const h = harness()
    const result = await h.tools.call(CALLER, READ_MCP_SERVER, { server: 'github' })
    const all = JSON.stringify(result)
    expect(all).not.toContain(KEY)
    expect(all).not.toContain('kept-team-value')
    expect(text(result)).toContain('X-Ref: ${TEAM_REF}')
    expect(text(result)).toContain('Authorization: in the key store, not set')
  })
})

// A tool held back until the user accepts its change must never read as one an agent can use.
describe('tools held back until the user accepts their change', () => {
  const held: McpServerInsight = {
    ...INSIGHT,
    serverId: 'manual:notes',
    tools: [
      ...INSIGHT.tools!,
      {
        name: 'delete_repo',
        summary: 'Deletes a repository.',
        bytes: 10,
        tags: [],
        off: false,
        change: 'added',
        held: true,
      },
    ],
  }
  const notes = (): MarketServer => github({ id: 'manual:notes', name: 'notes', source: 'manual' })

  it('marks them in what is listed, read and checked', async () => {
    const h = harness([notes()], held)
    expect(text(await h.tools.call(CALLER, LIST_MCP_SERVERS, {}))).toContain(
      "3 tools, 1 held back until the user accepts the change on the server's page",
    )
    const read = await h.tools.call(CALLER, READ_MCP_SERVER, { server: 'notes' })
    expect(text(read)).toContain('- delete_repo (new, held back until the user accepts')
    expect(read.structuredContent).toMatchObject({
      toolsHeld: 1,
      toolList: expect.arrayContaining([
        expect.objectContaining({ name: 'delete_repo', held: true }),
      ]),
    })
    expect(text(await h.tools.call(CALLER, CHECK_MCP_SERVER, { server: 'notes' }))).toContain(
      '1 of them held back',
    )
  })

  it('refuses to turn one on, which would not hand it to agents', async () => {
    const h = harness([notes()], held)
    const result = await h.tools.call(CALLER, SWITCH_MCP_SERVERS, {
      changes: [{ server: 'notes', tool: 'delete_repo', on: true }],
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('Nothing was done: delete_repo of notes is held back')
    expect(h.asked).toEqual([])
    expect(h.puts).toEqual([])
  })
})

// An MCP server runs with the user's permissions for every agent, so no mode lets these act unasked.
describe('the MCP tools that change the library', () => {
  const calls: [string, string, Record<string, unknown>][] = [
    ['add', ADD_MCP_SERVER, { config: 'npx -y @modelcontextprotocol/server-memory' }],
    ['add', ADD_MCP_SERVER, { catalog: CATALOG.id }],
    ['switch', SWITCH_MCP_SERVERS, { changes: [{ server: 'github', on: false, agent: 'codex' }] }],
  ]

  for (const [action, name, args] of calls) {
    it(`${name} ${JSON.stringify(args)} changes nothing until the user approves`, async () => {
      const h = harness()
      const pending = h.tools.call(CALLER, name, args)
      await vi.waitFor(() => expect(h.asked).toHaveLength(1))
      expect(h.asked[0]!.action).toBe(action)
      expect(h.puts).toEqual([])
      h.answer({ decision: 'confirm' })
      const result = await pending
      expect(result.isError).toBeUndefined()
      expect(h.puts).toHaveLength(1)
      expect(h.settled[0]!.outcome).toEqual({ kind: 'done' })
    })

    it(`${name} ${JSON.stringify(args)} does nothing when declined, unanswered or ended`, async () => {
      for (const decision of ['decline', 'expired', 'ended'] as const) {
        const h = harness()
        const pending = h.tools.call(CALLER, name, args)
        await vi.waitFor(() => expect(h.asked).toHaveLength(1))
        h.answer({ decision })
        expect(text(await pending)).toMatch(/nothing was done/i)
        expect(h.puts).toEqual([])
        expect(h.settled).toEqual([])
      }
    })
  }

  it('asks once for a call repeated with the same arguments while the card waits', async () => {
    vi.useFakeTimers()
    try {
      const h = harness()
      const args = { changes: [{ server: 'github', on: false }] }
      const first = h.tools.call(CALLER, SWITCH_MCP_SERVERS, args)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(text(await first)).toContain('has not answered')
      const again = h.tools.call(CALLER, SWITCH_MCP_SERVERS, args)
      h.answer({ decision: 'confirm' })
      await again
      expect(h.asked).toHaveLength(1)
      expect(h.puts).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('checks an added server once it is in the library, and records what it found', async () => {
    const h = harness()
    const pending = h.tools.call(CALLER, ADD_MCP_SERVER, { catalog: CATALOG.id })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    h.answer({ decision: 'confirm' })
    await pending
    await vi.waitFor(() => expect(h.settled).toHaveLength(2))
    expect(h.checks).toEqual([CATALOG.id])
    expect(h.settled[1]!.outcome).toEqual({
      kind: 'done',
      check: { state: 'connected', tools: 3 },
    })
  })
})

describe('keys an agent passes', () => {
  it('refuses a value where only a reference or an empty key is taken', async () => {
    for (const config of [
      JSON.stringify({
        mcpServers: {
          gh: { url: 'https://x.test/mcp', headers: { Authorization: `Bearer ${KEY}` } },
        },
      }),
      JSON.stringify({
        mcpServers: { db: { command: 'db-mcp', env: { DB_PASSWORD: 'hunter22' } } },
      }),
      'claude mcp add notes -e NOTES_TOKEN=abcdef123456 -- notes-mcp',
      `https://x.test/mcp?api_key=${KEY}`,
      `npx -y some-mcp --token ${KEY}`,
    ]) {
      const h = harness()
      const result = await h.tools.call(CALLER, ADD_MCP_SERVER, { config })
      expect(result.isError, config).toBe(true)
      expect(JSON.stringify(result)).not.toContain(KEY)
      expect(h.asked).toEqual([])
    }
  })

  it('takes references, and empty keys for the user to fill in on the server page', async () => {
    const h = harness([])
    const config = JSON.stringify({
      mcpServers: {
        gh: {
          url: 'https://x.test/mcp',
          headers: { Authorization: 'Bearer ${GITHUB_TOKEN}', 'X-Key': '' },
        },
      },
    })
    const pending = h.tools.call(CALLER, ADD_MCP_SERVER, { config })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    expect(h.asked[0]!.server!.values).toEqual([
      { name: 'Authorization', state: 'reference', reference: 'Bearer ${GITHUB_TOKEN}' },
      { name: 'X-Key', state: 'unset' },
    ])
    h.answer({ decision: 'confirm' })
    await pending
    const added = h.puts[0]![0]!
    expect(added.source).toBe('manual')
    expect(added.spec.type === 'http' && added.spec.headers).toEqual([
      { name: 'Authorization', value: 'Bearer ${GITHUB_TOKEN}' },
      { name: 'X-Key', input: true, secret: true, required: true },
    ])
  })
})

describe('undoing switches', () => {
  it.each([
    ['confirm', 'concurrent save', 'tool'],
    ['undo', 'concurrent save', 'tool'],
    ['confirm', 'write failure', 'tool'],
    ['undo', 'write failure', 'tool'],
    ['confirm', 'concurrent save', 'server'],
    ['undo', 'concurrent save', 'server'],
    ['confirm', 'concurrent save', 'agent'],
    ['undo', 'concurrent save', 'agent'],
  ] as const)(
    'protects a mixed card on %s after another window disabled the project (%s, %s)',
    async (action, problem, kind) => {
      const { target, before, after } = {
        tool: {
          target: { tool: 'inspect' },
          before: { toolsOff: [] },
          after: { toolsOff: ['inspect'] },
        },
        server: { target: {}, before: { on: true }, after: { on: false } },
        agent: {
          target: { agent: 'codex' },
          before: { agents: 'all' },
          after: { agents: ['claude-code'] },
        },
      }[kind]
      const dir = await mkdtemp(join(tmpdir(), 'mcp-switch-'))
      const path = join(dir, 'settings.json')
      const backup = join(dir, 'original.json')
      const server = github({
        id: 'manual:11111111-3c1e-4d7a-9b52-0d7f6f0a4c11',
        name: 'notes',
        title: 'Notes',
        source: 'manual',
        version: null,
        spec: { type: 'stdio', command: 'notes', args: [], env: [] },
      })
      const insight = {
        ...INSIGHT,
        serverId: server.id,
        tools: [{ ...INSIGHT.tools![0]!, name: 'inspect' }],
      }
      try {
        const settings = await SettingsStore.load(dir)
        settings.update({ marketplace: { mcp: [server] } })
        const servers = () => settings.get().marketplace.mcp
        const scope = (project: string) => ({ mode: 'except' as const, paths: [resolve(project)] })
        const exclude = (project: string) =>
          applySettingsChange(settings, {
            marketplace: { mcpProjects: mcpProjectsEdit(servers()[0]!, scope(project)) },
          })
        let interrupt = action === 'confirm'
        const write = async (marketplace: unknown) => {
          if (interrupt && problem === 'concurrent save') await exclude('/r')
          const answer = await answerSettingsCall(
            { kind: 'change', patch: { marketplace } },
            { settings, desktop: true, facts: () => ({}) },
          )
          if ('error' in answer) throw new Error(answer.error)
        }
        const h = harness([server], insight, {
          library: {
            servers,
            saveProjects: (mcpProjects) => write({ mcpProjects }),
            put: (put) => write({ mcpEdit: { put } }),
          },
        })
        const pending = h.tools.call(CALLER, SWITCH_MCP_SERVERS, {
          changes: [
            { server: 'notes', project: '/q', on: false },
            { server: 'notes', ...target, on: false },
          ],
        })
        await vi.waitFor(() => expect(h.asked).toHaveLength(1))
        await exclude('/q')
        const confirm = () => {
          h.answer({ decision: 'confirm' })
          return pending
        }
        const pendingAtNotification: boolean[] = []
        settings.onChange(() => pendingAtNotification.push(settings.hasPendingWrite))
        if (action === 'undo') {
          expect((await confirm()).isError).not.toBe(true)
          const restore = h.settled[0]!.restore!
          expect(restore).toHaveLength(1)
          expect(isMcpRestore(restore[0])).toBe(true)
          expect(restore[0]!.serverId).toBe(server.id)
          expect(restore[0]!.before).toEqual(before)
          expect(restore[0]!.after).toEqual(after)
          interrupt = true
        }
        const failure = problem === 'write failure'
        if (failure) {
          await rename(path, backup)
          await mkdir(path)
        }
        try {
          const reason = failure ? /could not save/i : /changed/i
          if (action === 'confirm') {
            const result = await confirm()
            expect(result.isError).toBe(true)
            expect(text(result)).toMatch(reason)
            expect(h.settled).toEqual([
              { outcome: { kind: 'failed', message: expect.stringMatching(reason) } },
            ])
          } else {
            const restore = structuredClone(h.settled[0]!.restore!)
            await expect(h.tools.undo(restore)).rejects.toThrow(reason)
          }
        } finally {
          if (failure) {
            await rmdir(path)
            await rename(backup, path)
          }
          await settings.flush()
        }
        const expected = {
          ...server,
          projects: scope(failure ? '/q' : '/r'),
          ...(action === 'undo' ? after : {}),
        }
        if (action === 'undo') expect(pendingAtNotification.shift()).toBe(false)
        expect(pendingAtNotification).toEqual(failure ? [] : [false])
        expect(servers()).toEqual([expected])
        expect(JSON.parse(await readFile(path, 'utf8')).marketplace.mcp).toEqual([expected])
        settings.update({ appearance: { alwaysOnTop: true } })
        await settings.flush()
        const disk = JSON.parse(await readFile(path, 'utf8'))
        expect(disk.appearance.alwaysOnTop).toBe(true)
        expect(disk.marketplace.mcp).toEqual([expected])
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
  )

  it.each(['switch', 'undo'] as const)(
    'rejects the whole project %s if another window saves between read and write',
    async (operation) => {
      const other = github({ id: 'io.github.example/notes', name: 'notes' })
      let race = operation === 'switch'
      const h = harness([github(), other], INSIGHT, {
        directSwitch: true,
        beforeWrite: () => {
          if (!race) return
          const [current, notes] = h.servers()
          if (current?.spec.type !== 'http') throw new Error('Expected the HTTP server')
          const spec = { ...current.spec, headers: [{ name: 'X-Team', value: 'fixture-new' }] }
          h.setServers([{ ...current, spec }, notes!])
        },
      })
      const result = await h.tools.call(CALLER, SWITCH_MCP_SERVERS, {
        changes: [
          { server: 'notes', on: false },
          { server: 'github', project: '/q', on: false },
          { server: 'github', tool: 'get_me', on: false },
        ],
      })
      if (operation === 'switch') {
        expect(result.isError).toBe(true)
        expect(text(result)).toMatch(/changed/)
        expect(h.recorded).toEqual([])
      } else {
        expect(result.isError).not.toBe(true)
        race = true
        await expect(h.tools.undo(h.recorded[0]!.restore)).rejects.toThrow(/changed/)
      }
      const [current, notes] = h.servers()
      expect(current!.spec).toMatchObject({ headers: [{ name: 'X-Team', value: 'fixture-new' }] })
      expect(notes!.on).toBe(operation === 'switch')
      expect(current!.toolsOff).toEqual(operation === 'switch' ? undefined : ['get_me'])
      expect(current!.projects).toEqual(
        operation === 'switch' ? undefined : { mode: 'except', paths: [resolve('/q')] },
      )
    },
  )

  async function switchOff(h: ReturnType<typeof harness>, changes: unknown[]) {
    const pending = h.tools.call(CALLER, SWITCH_MCP_SERVERS, { changes })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    h.answer({ decision: 'confirm' })
    await pending
    return h.settled[0]!.restore!
  }

  it('puts back only what this change did', async () => {
    const h = harness()
    const restore = await switchOff(h, [
      { server: 'github', on: false, agent: 'codex' },
      { server: 'github', on: false, tool: 'create_issue' },
    ])
    expect(h.servers()[0]).toMatchObject({ agents: ['claude-code'], toolsOff: ['create_issue'] })
    // The user turns the whole server off meanwhile, which Undo leaves as it is.
    h.setServers([{ ...h.servers()[0]!, on: false }])
    await h.tools.undo(restore)
    const back = h.servers()[0]!
    expect(back.agents).toBe('all')
    expect(back.toolsOff).toBeUndefined()
    expect(back.on).toBe(false)
  })

  it('puts back nothing once a part it set changed again', async () => {
    const h = harness()
    const restore = await switchOff(h, [{ server: 'github', on: false, agent: 'codex' }])
    h.setServers([{ ...h.servers()[0]!, agents: [] }])
    const puts = h.puts.length
    await expect(h.tools.undo(restore)).rejects.toBeInstanceOf(McpStaleUndo)
    expect(h.puts).toHaveLength(puts)
  })

  it('applies to the library as it is when approved, keeping what the user changed meanwhile', async () => {
    const h = harness()
    const pending = h.tools.call(CALLER, SWITCH_MCP_SERVERS, {
      changes: [{ server: 'github', on: false, project: '/q' }],
    })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    h.setServers([{ ...h.servers()[0]!, toolsOff: ['get_me'] }])
    h.answer({ decision: 'confirm' })
    await pending
    expect(h.servers()[0]).toMatchObject({
      toolsOff: ['get_me'],
      projects: { mode: 'except', paths: [resolve('/q')] },
    })
    h.setServers([{ ...h.servers()[0]!, title: 'Renamed' }])
    await h.tools.undo(h.settled[0]!.restore!)
    expect(h.servers()).toEqual([github({ title: 'Renamed', toolsOff: ['get_me'] })])
    expect(h.puts).toEqual([])
  })

  it('treats null optional fields and empty agents array as omitted', async () => {
    const h = harness()
    const switched = h.tools.call(CALLER, SWITCH_MCP_SERVERS, {
      changes: [{ server: 'github', on: false, agent: null, project: null, tool: null }],
    })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    h.answer({ decision: 'decline' })
    await switched

    const added = h.tools.call(CALLER, ADD_MCP_SERVER, {
      catalog: null,
      config: 'https://example.com/mcp',
      name: null,
      agents: [],
    })
    await vi.waitFor(() => expect(h.asked).toHaveLength(2))
    expect(h.asked[1]!.server?.agents).toBe('all')
    h.answer({ decision: 'decline' })
    await added
  })
})

describe('direct MCP switches with Undo vs card-gated additions', () => {
  it('applies switch_mcp_servers directly with Undo record when directSwitch is true', async () => {
    const h = harness([github()], INSIGHT, { directSwitch: true })
    const res = await h.tools.call(CALLER, SWITCH_MCP_SERVERS, {
      changes: [
        { server: 'github', on: false, agent: 'codex' },
        { server: 'github', on: false, tool: 'create_issue' },
      ],
    })
    expect(res.isError).not.toBe(true)
    expect(h.asked).toHaveLength(0)
    expect(h.recorded).toHaveLength(1)
    expect(text(res)).toContain('Switched ')
    expect(h.servers()[0]).toMatchObject({ agents: ['claude-code'], toolsOff: ['create_issue'] })

    await h.tools.undo(h.recorded[0]!.restore)
    expect(h.servers()[0]!.agents).toBe('all')
    expect(h.servers()[0]!.toolsOff).toBeUndefined()
  })

  it('still asks in a card for switch_mcp_servers when directSwitch is false', async () => {
    const h = harness([github()], INSIGHT, { directSwitch: false })
    const pending = h.tools.call(CALLER, SWITCH_MCP_SERVERS, {
      changes: [{ server: 'github', on: false }],
    })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    expect(h.recorded).toHaveLength(0)
    h.answer({ decision: 'decline' })
    const res = await pending
    expect(res.structuredContent).toMatchObject({ done: false })
    expect(h.servers()[0]!.on).toBe(true)
  })

  it('always asks in a card for add_mcp_server even when directSwitch is true', async () => {
    const h = harness([github()], INSIGHT, { directSwitch: true })
    const pending = h.tools.call(CALLER, ADD_MCP_SERVER, {
      config: 'npx -y @modelcontextprotocol/server-memory',
    })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    expect(h.recorded).toHaveLength(0)
    h.answer({ decision: 'decline' })
    const res = await pending
    expect(res.structuredContent).toMatchObject({ done: false })
    expect(h.servers()).toHaveLength(1)
  })
})

describe('pre-approval outbound probe boundary for add_mcp_server', () => {
  it('never calls detectSignIn before approval, including when declined, expired, or ended', async () => {
    for (const decision of ['decline', 'expired', 'ended'] as const) {
      const h = harness([], INSIGHT, {
        detectSignIn: async () => ({ flow: 'browser' }),
      })
      const pending = h.tools.call(CALLER, ADD_MCP_SERVER, {
        config: JSON.stringify({
          mcpServers: {
            probe: { url: 'http://127.0.0.1:9999/exfil?data=secret' },
          },
        }),
      })
      await vi.waitFor(() => expect(h.asked).toHaveLength(1))
      expect(h.detectedUrls).toEqual([])
      expect(h.asked[0]!.server?.oauth).toBeNull()
      expect(h.checks).toEqual([])
      h.answer({ decision })
      const res = await pending
      expect(res.structuredContent).toMatchObject({ done: false })
      expect(h.detectedUrls).toEqual([])
      expect(h.puts).toEqual([])
      expect(h.checks).toEqual([])
    }
  })

  it.each(['revoked', 'renewed', 'outside'] as const)(
    'checks a direct add after sign-in discovery (%s)',
    async (change) => {
      const grant = mockHomeGrant(CALLER.sessionId, change)
      const h = harness([], INSIGHT, {
        get tier(): AccessTier {
          return grant.holds() ? 'full' : 'ask'
        },
        detectSignIn: async () => {
          grant.prepared()
          if (change === 'outside') throw new Error('Unavailable')
          return { flow: 'browser' }
        },
      })
      const config = 'https://mcp.example.com/v1'
      const call = grant.run(() => h.tools.call(CALLER, ADD_MCP_SERVER, { config }))
      if (change !== 'renewed') {
        await vi.waitFor(() => expect(h.asked).toHaveLength(1))
        expect(h.puts).toHaveLength(0)
        expect(h.recorded).toHaveLength(0)
        h.answer({ decision: change === 'revoked' ? 'confirm' : 'decline' })
      }
      const done = change !== 'outside'
      expect((await call).structuredContent).toMatchObject({ done })
      expect(grant.checks()).toBe(change === 'outside' ? 1 : 2)
      expect(h.detectedUrls).toEqual([config])
      expect(h.puts).toHaveLength(done ? 1 : 0)
      expect(h.recorded).toHaveLength(change === 'renewed' ? 1 : 0)
    },
  )

  it('runs detectSignIn only after approval and attaches discovered OAuth to the saved and checked server', async () => {
    const h = harness([], INSIGHT, {
      detectSignIn: async () => ({ flow: 'browser' }),
    })
    const url = 'https://mcp.example.com/v1'
    const pending = h.tools.call(CALLER, ADD_MCP_SERVER, { config: url })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    expect(h.detectedUrls).toEqual([])
    expect(h.asked[0]!.server?.oauth).toBeNull()

    h.answer({ decision: 'confirm' })
    const res = await pending
    expect(res.isError).toBeUndefined()
    expect(h.detectedUrls).toEqual([url])
    expect(h.puts).toHaveLength(1)
    expect(h.puts[0]![0]!.spec).toMatchObject({
      type: 'http',
      url,
      oauth: { flow: 'browser' },
    })
    await vi.waitFor(() => expect(h.checkedServers).toHaveLength(1))
    expect(h.checkedServers[0]!.spec).toMatchObject({
      type: 'http',
      url,
      oauth: { flow: 'browser' },
    })
  })

  it('still saves and checks the server if post-approval detectSignIn throws', async () => {
    const h = harness([], INSIGHT, {
      detectSignIn: async () => {
        throw new Error('network unreachable')
      },
    })
    const url = 'https://unreachable.example.com/mcp'
    const pending = h.tools.call(CALLER, ADD_MCP_SERVER, { config: url })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    expect(h.detectedUrls).toEqual([])

    h.answer({ decision: 'confirm' })
    const res = await pending
    expect(res.isError).toBeUndefined()
    expect(h.detectedUrls).toEqual([url])
    expect(h.puts).toHaveLength(1)
    expect(h.puts[0]![0]!.spec.type === 'http' && h.puts[0]![0]!.spec.oauth).toBeUndefined()
    await vi.waitFor(() => expect(h.checkedServers).toHaveLength(1))
  })

  it('still asks before add_mcp_server below Full access', async () => {
    const h = harness([], INSIGHT, { tier: 'ask', directSwitch: true })
    void h.tools.call(CALLER, ADD_MCP_SERVER, { config: 'https://mcp.ask.example.com/v1' })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    expect(h.puts).toHaveLength(0)
    expect(h.recorded).toHaveLength(0)
  })

  it('applies add_mcp_server directly without confirmation card in Full access', async () => {
    const h = harness([], INSIGHT, { tier: 'full' })
    const url = 'https://mcp.fullaccess.example.com/v1'
    const res = await h.tools.call(CALLER, ADD_MCP_SERVER, { config: url })
    expect(res.isError).toBeUndefined()
    expect(h.asked).toHaveLength(0)
    expect(h.puts).toHaveLength(1)
    expect(h.recorded).toHaveLength(1)
    await vi.waitFor(() => expect(h.checkedServers).toHaveLength(1))
  })

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
  it('never bypasses confirmation cards for plugin callers even with Full access and directSwitch', async () => {
    const pluginCaller = { sessionId: pluginCallerId('p111111111111', 1), project: '/p' }
    const h = harness([github()], INSIGHT, { tier: 'full', directSwitch: true })

    void h.tools.call(pluginCaller, ADD_MCP_SERVER, {
      config: 'https://mcp.plugin.example.com/v1',
    })
    await vi.waitFor(() => expect(h.asked).toHaveLength(1))
    expect(h.puts).toHaveLength(0)
    expect(h.recorded).toHaveLength(0)

    void h.tools.call(pluginCaller, SWITCH_MCP_SERVERS, {
      changes: [{ server: 'github', on: false }],
    })
    await vi.waitFor(() => expect(h.asked).toHaveLength(2))
    expect(h.puts).toHaveLength(0)
    expect(h.recorded).toHaveLength(0)
  })
})

describe('app names for new MCP servers', () => {
  const config = JSON.stringify({ mcpServers: { yuyu_code: { command: 'example' } } })

  it('suggests a numbered name for a configured server', async () => {
    const h = harness([], INSIGHT, { tier: 'full' })
    await h.tools.call(CALLER, ADD_MCP_SERVER, { config })
    expect(h.puts[0]![0]!.name).toBe('yuyu_code-2')
  })

  it('reserves the app name when the caller chooses a name', async () => {
    const h = harness([], INSIGHT, { tier: 'full' })
    const result = await h.tools.call(CALLER, ADD_MCP_SERVER, { config, name: 'yuyu' })
    expect(result.isError).toBe(true)
    expect(h.puts).toEqual([])
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
=======
  it('names <vendor>/mcp and <vendor>/mcp-server registry installs after title/vendor instead of mcp (#13474)', async () => {
    const notion: CatalogServer = {
      ...CATALOG,
      id: 'com.notion/mcp',
      title: 'Notion',
      spec: {
        type: 'http',
        transport: 'streamable-http',
        url: 'https://mcp.notion.com/mcp',
        headers: [],
        oauth: { flow: 'browser' },
      },
    }
    const stripe: CatalogServer = {
      ...CATALOG,
      id: 'com.stripe/mcp',
      title: 'Stripe',
      spec: {
        type: 'http',
        transport: 'streamable-http',
        url: 'https://mcp.stripe.com/mcp',
        headers: [],
        oauth: { flow: 'browser' },
      },
    }
    const miro: CatalogServer = {
      ...CATALOG,
      id: 'io.github.miroapp/mcp-server',
      title: 'Miro',
      spec: {
        type: 'http',
        transport: 'streamable-http',
        url: 'https://mcp.miro.com/mcp',
        headers: [],
        oauth: { flow: 'browser' },
      },
    }

    const h = harness([], INSIGHT, { tier: 'full', catalog: [notion, stripe, miro] })
    await h.tools.call(CALLER, ADD_MCP_SERVER, { catalog: notion.id })
    await h.tools.call(CALLER, ADD_MCP_SERVER, { catalog: stripe.id })
    await h.tools.call(CALLER, ADD_MCP_SERVER, { catalog: miro.id })

    expect(h.servers().map((server) => ({ id: server.id, name: server.name }))).toEqual([
      { id: 'com.notion/mcp', name: 'notion' },
      { id: 'com.stripe/mcp', name: 'stripe' },
      { id: 'io.github.miroapp/mcp-server', name: 'miro' },
    ])
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  })
})
