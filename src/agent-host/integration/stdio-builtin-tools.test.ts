// An agent that takes MCP servers over stdio alone, as Doubao CLI does, reaches Kettu's own tools
// through the bridge, and opens its sessions no worse where it cannot.

import http from 'node:http'
import {
  agent,
  methods,
  RequestError,
  type McpServer,
  type SessionUpdate,
} from '@agentclientprotocol/sdk/unstable'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentId } from '@shared/agents'
import { takesOwnServer } from '@shared/own-server'
import type { HostSettings } from '@shared/settings'
import { inProcessTransport } from '../acp/connection'
import type { ExitInfo } from '../agent-process'
import type { AgentLauncher } from '../agents'
import type { ArtifactService } from '../artifacts/service'
import { startTestHost, type TestHost } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

interface Asked {
  method: 'new' | 'load'
  servers: McpServer[]
}

interface ScriptedOptions {
  /** Whether it takes MCP servers over HTTP. */
  http?: boolean
  /** Throws to refuse a session for its servers. */
  refuses?(servers: McpServer[]): void
  /** Whether its process keeps each session open until it ends, and loads none it has open. */
  keeps?: boolean
}

/** An agent that records what its sessions are handed, and may refuse them for it. */
class ScriptedAgent {
  readonly asked: Asked[] = []
  /** The servers each session last opened with. */
  readonly running = new Map<string, McpServer[]>()
  readonly prompts: string[] = []
  processes = 0
  /** Whether it compacts its context as it answers. */
  compacts = false
  private sessions = 0

  constructor(
    private readonly agentId: AgentId,
    private readonly takes: ScriptedOptions,
  ) {}

  readonly launcher: AgentLauncher = {
    launch: (def) => {
      const transport = inProcessTransport(
        // The host starts the fake agent as well, for titles.
        def.id === this.agentId ? this.serve() : agent({ name: 'titles' }),
      )
      let hasExited = false
      let resolveExit!: (info: ExitInfo) => void
      const exited = new Promise<ExitInfo>((resolve) => (resolveExit = resolve))
      const exit = (info: ExitInfo): Promise<ExitInfo> => {
        if (!hasExited) transport.close()
        hasExited = true
        resolveExit(info)
        return exited
      }
      return {
        pid: null,
        startedAt: Date.now(),
        transport,
        exited,
        get hasExited() {
          return hasExited
        },
        stop: () => exit({ code: 0, signal: null }),
        kill: async () => void (await exit({ code: null, signal: 'SIGKILL' })),
      }
    },
  }

  private serve() {
    this.processes++
    const open = new Set<string>()
    const take = (method: Asked['method'], sessionId: string, servers: McpServer[]): void => {
      this.asked.push({ method, servers })
      this.takes.refuses?.(servers)
      if (this.takes.keeps && open.has(sessionId)) {
        const data = { reason: 'session_already_open' }
        throw new RequestError(-32901, 'The session is busy.', data)
      }
      open.add(sessionId)
      this.running.set(sessionId, servers)
    }
    return agent({ name: 'scripted' })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: 1,
        agentInfo: { name: 'scripted', version: '1.0.0' },
        agentCapabilities: {
          loadSession: true,
          ...(this.takes.http ? { mcpCapabilities: { http: true, sse: false } } : {}),
        },
        authMethods: [],
      }))
      .onRequest(methods.agent.session.new, (ctx) => {
        const sessionId = `scripted-${++this.sessions}`
        take('new', sessionId, ctx.params.mcpServers)
        return { sessionId }
      })
      .onRequest(methods.agent.session.load, (ctx) => {
        take('load', ctx.params.sessionId, ctx.params.mcpServers)
        return {}
      })
      .onRequest(methods.agent.session.prompt, (ctx) => {
        const { sessionId, prompt } = ctx.params
        this.prompts.push(prompt.map((block) => (block.type === 'text' ? block.text : '')).join(''))
        if (this.compacts) {
          ctx.client.notify(methods.client.session.update, {
            sessionId,
            update: {
              sessionUpdate: 'compaction_update',
              compactionId: 'c-1',
              status: 'completed',
            },
          })
        }
        ctx.client.notify(methods.client.session.update, {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `answer ${this.prompts.length}` },
          } as SessionUpdate,
        })
        return { stopReason: 'end_turn' as const }
      })
  }
}

const BRIDGE = process.execPath

interface StartOptions {
  agentId?: AgentId
  /** Whether the user turned Kettu's own tools off for the agent. */
  off?: boolean
  mcpBridgePath?: string
}

async function start(takes: ScriptedOptions = {}, options: StartOptions = {}) {
  const { agentId = 'doubao', off = false, ...rest } = options
  const scripted = new ScriptedAgent(agentId, takes)
  const host = await startTestHost({
    fakeAs: [agentId],
    launcher: scripted.launcher,
    mcpBridgePath: BRIDGE,
    ...rest,
  })
  hosts.push(host)
  const turnOff = (ids: AgentId[]): Promise<void> => {
    const { settings } = host.host as unknown as { settings: HostSettings }
    return host.host.updateSettings({ ...settings, mcp: { kettu: { off: ids } } })
  }
  if (off) await turnOff([agentId])
  const window = host.connect()
  const target = { agentId, projectPath: host.project }
  const open = async (preparedId?: string) => {
    const { id } = await window.request('sessions.create', { ...target, preparedId })
    await window.open(id)
    const chat = async (text: string): Promise<string> => {
      const turn = scripted.prompts.length + 1
      await window.request('sessions.prompt', { sessionId: id, content: [{ type: 'text', text }] })
      await window.untilEntry(
        id,
        (entry) => entry.kind === 'agent' && entry.markdown.includes(`answer ${turn}`),
      )
      await window.untilStatus(id, 'ready')
      return scripted.prompts[turn - 1]!
    }
    const reopen = async (): Promise<void> => {
      await window.request('sessions.close', { sessionId: id })
      await window.open(id)
    }
    return { chat, id, reopen }
  }
  const prepare = async (): Promise<string> => (await window.request('sessions.prepare', target)).id
  return { ...(await open()), host, open, prepare, scripted, turnOff, window }
}

/** The one server of a bridged session, for the token its environment alone may hold. */
const bridged = (agentId: AgentId) => ({
  name: 'kettu',
  command: BRIDGE,
  args: ['mcp', 'connect', 'kettu:session', '--agent', agentId],
  env: [
    { name: 'KETTU_MCP_URL', value: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/) },
    { name: 'KETTU_MCP_TOKEN', value: expect.stringMatching(/^\S{20,}$/) },
  ],
})

const envOf = ({ servers }: Pick<Asked, 'servers'>, wanted: string): string => {
  const [server] = servers
  if (!server || !('env' in server)) throw new Error('No bridge')
  return server.env.find(({ name }) => name === wanted)!.value
}

const tokenOf = (asked: Pick<Asked, 'servers'>): string => envOf(asked, 'KETTU_MCP_TOKEN')

/** The status a session's bridge program is answered with as it connects. */
const connects = (asked: Asked): Promise<number | undefined> =>
  new Promise((resolve, reject) => {
    const headers = {
      Connection: 'Upgrade',
      Upgrade: 'kettu-mcp',
      Authorization: `Bearer ${tokenOf(asked)}`,
    }
    http
      .get(`${envOf(asked, 'KETTU_MCP_URL')}/bridge/kettu:session`, { headers })
      .on('upgrade', ({ statusCode }, socket) => {
        socket.destroy()
        resolve(statusCode)
      })
      .on('response', (response) => resolve(response.resume().statusCode))
      .on('error', reject)
  })

/** What tells an agent of the tools, so a message without it promises none. */
const GUIDE = /own tools are on the kettu MCP server/

it('hands a stdio-only agent one bridge as a session starts and as it loads', async () => {
  const { chat, reopen, scripted } = await start()
  await chat('hello')
  await reopen()
  await chat('again')

  expect(scripted.asked).toEqual([
    { method: 'new', servers: [bridged('doubao')] },
    { method: 'load', servers: [bridged('doubao')] },
  ])
  const [first, second] = scripted.asked.map(tokenOf)
  expect(second).not.toBe(first)
})

it('tells a stdio-only agent of the tools once, and again after it compacts its context', async () => {
  const { chat, reopen, scripted } = await start()
  const first = await chat('first')
  expect(first).toMatch(GUIDE)
  // It may ask the user for each call, so it is not told to call one for every step of a plan.
  expect(first).not.toContain('set_plan')
  await reopen()
  scripted.compacts = true
  expect(await chat('second')).not.toMatch(GUIDE)
  scripted.compacts = false
  expect(await chat('third')).toMatch(GUIDE)
})

it('tells a stdio-only agent of the tools in a session that began as an imported one', async () => {
  const { chat, host, id } = await start()
  // A session imported from Claude Code keeps this as it moves to another agent.
  const { records } = host.host.sessions as unknown as {
    records: Map<string, { instructionsAhead?: true }>
  }
  records.get(id)!.instructionsAhead = true
  expect(await chat('hello')).toMatch(GUIDE)
})

// As Doubao CLI does: one process serves all its sessions and closes none before it ends.
it('gives a session a live bridge again though the process that had it keeps it open', async () => {
  const { chat, host, id, reopen, scripted } = await start({ keeps: true })
  await chat('hello')
  await reopen()
  await chat('again')

  const { artifactService } = host.host as unknown as { artifactService: ArtifactService }
  const [servers] = scripted.running.values()
  expect(tokenOf({ servers: servers! })).toBe(artifactService.bridgeAccess(id)!.token)
})

it('goes on in the process that keeps a session open while it serves another', async () => {
  const { chat, open, reopen, scripted } = await start({ keeps: true })
  await chat('hello')
  await reopen()
  const other = await open()
  await other.chat('hi')
  await chat('again')
  expect(scripted.processes).toBe(1)
})

it('hands an agent that takes MCP over HTTP the same server as without a bridge', async () => {
  const { chat, id, scripted } = await start({ http: true })
  const told = await chat('hello')
  expect(told).toMatch(GUIDE)
  expect(told).toContain('set_plan')
  expect(scripted.asked).toEqual([
    {
      method: 'new',
      servers: [
        {
          type: 'http',
          name: 'kettu',
          url: expect.stringMatching(
            new RegExp(`^http://127\\.0\\.0\\.1:\\d+/mcp\\?scope=session&session=${id}$`),
          ),
          headers: [{ name: 'Authorization', value: expect.stringMatching(/^Bearer \S{20,}$/) }],
        },
      ],
    },
  ])
})

it.each<[string, StartOptions]>([
  ['OpenClaw, which refuses every server', { agentId: 'openclaw' }],
  ['an agent the user turned the tools off for', { off: true }],
  ['a build without the bridge', { mcpBridgePath: undefined }],
])('hands %s nothing, and it chats', async (_what, options) => {
  const { chat, scripted } = await start({}, options)
  expect(await chat('hello')).not.toMatch(GUIDE)
  expect(scripted.asked).toEqual([{ method: 'new', servers: [] }])
})

// One process serves all its sessions, so its next start can be hours away.
it('hands no tools from the next session on once they are off, a prepared one included', async () => {
  const { chat, open, prepare, scripted, turnOff, window } = await start()
  await chat('hello')
  for (const off of [true, false]) {
    const prepared = await prepare()
    await turnOff(off ? ['doubao'] : [])
    const next = await open(prepared)
    const told = await next.chat('hi')
    expect(scripted.asked.at(-1)).toEqual({
      method: 'new',
      servers: off ? [] : [bridged('doubao')],
    })
    expect(GUIDE.test(told)).toBe(!off)
    const agents = await window.request('agents.list', undefined)
    const status = agents.find(({ id }) => id === 'doubao')!
    // The Marketplace says a change waits for the next start while the two differ.
    expect(status.kettuServer).toEqual({ runs: !off, active: !off, bridged: true })
    expect(status.followsTerminals).toBe(!off)
  }
  expect(scripted.processes).toBe(1)
})

it('lets no bridge of an open session connect while the tools are off', async () => {
  const { chat, scripted, turnOff } = await start()
  await chat('hello')
  const [asked] = scripted.asked
  expect(await connects(asked!)).toBe(101)
  await turnOff(['doubao'])
  expect(await connects(asked!)).toBe(403)
  await turnOff([])
  expect(await connects(asked!)).toBe(101)
})

const refuses = (servers: McpServer[]): void => {
  if (servers.length > 0) throw RequestError.invalidParams({ mcpServers: servers })
}

it('opens a session without the bridge for an agent that refuses it, and says why', async () => {
  const { chat, host, reopen, scripted } = await start({ refuses })
  expect(await chat('hello')).not.toMatch(GUIDE)
  await reopen()
  await chat('again')

  expect(scripted.asked).toEqual([
    { method: 'new', servers: [bridged('doubao')] },
    { method: 'new', servers: [] },
    { method: 'load', servers: [] },
  ])
  const log = host.host.diagnostics.logEntries().map(({ message }) => message)
  expect(log.filter((message) => message.includes('refused'))).toEqual([
    expect.stringMatching(/own MCP server.*Invalid params/),
  ])
  expect(log.join('\n')).not.toContain(tokenOf(scripted.asked[0]!))
})

it('opens a session once for an agent that asks for a sign-in', async () => {
  const { id, scripted, window } = await start({
    refuses: () => {
      throw RequestError.authRequired({})
    },
  })
  await window.untilStatus(id, 'auth_required')
  expect(scripted.asked).toHaveLength(1)
})

// The app offers the switch that turns the tools off for an agent by what its status says.
it.each<[string, ScriptedOptions, StartOptions, boolean]>([
  ['gets them through the bridge', {}, {}, true],
  ['gets them through the bridge once they are on', {}, { off: true }, true],
  ['takes MCP over HTTP', { http: true }, {}, true],
  ['refused the bridge', { refuses }, {}, false],
  ['has no bridge in this build', {}, { mcpBridgePath: undefined }, false],
])('reports whether an agent that %s takes the tools', async (_what, takes, options, able) => {
  const { window } = await start(takes, options)
  const status = (await window.request('agents.list', undefined)).find(({ id }) => id === 'doubao')!
  expect(takesOwnServer(status)).toBe(able)
  expect(status.kettuServer.runs).toBe(!options.off)
  // Clients from before the bridge go by this alone.
  expect(status.capabilities.mcpHttp).toBe(takes.http === true)
})
