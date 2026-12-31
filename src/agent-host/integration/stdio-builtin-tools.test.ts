// An agent that takes MCP servers over stdio alone, as Doubao CLI does, reaches Kettu's own tools
// through the bridge, and opens its sessions no worse where it cannot.

import { execFile } from 'node:child_process'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { promisify } from 'node:util'
import {
  agent,
  methods,
  RequestError,
  type McpServer,
  type SessionUpdate,
} from '@agentclientprotocol/sdk/unstable'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  ToolListChangedNotificationSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentId } from '@shared/agents'
import type { MarketServer } from '@shared/marketplace'
import { isBuiltInReplyCardKind, parseReplyCard, REPLY_CARD_KINDS } from '@shared/reply-cards'
import { MARKETPLACE_CARDS } from '@shared/yuyu/features'
import { takesOwnServer } from '@shared/own-server'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { mcpTargetOf } from '@shared/yuyu/mcp-key-targets'
import { inProcessTransport } from '../acp/connection'
import type { ExitInfo } from '../agent-process'
import type { AgentLauncher } from '../agent-manager/deps'
import * as ownMcp from '../host/session-own-mcp'
import { LineTransport } from '../mcp-router/transports'
import { startTestHost, type TestHost } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []
const lines: Duplex[] = []
const remotes: http.Server[] = []

afterEach(async () => {
  for (const line of lines.splice(0)) line.destroy()
  for (const host of hosts.splice(0)) await host.stop()
  for (const server of remotes.splice(0)) server.close()
})

interface Asked {
  method: 'new' | 'load'
  servers: McpServer[]
}

interface ScriptedOptions {
  /** Whether it takes MCP servers over HTTP. */
  http?: boolean
  /** Throws, or rejects, to refuse a session for its servers. */
  refuses?(servers: McpServer[]): void | Promise<void>
  /** Whether its process keeps each session open until it ends, and loads none it has open. */
  keeps?: boolean
  refuseSavedMode?: boolean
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
  /** Ends the process it started last, as a crash does. */
  crash: () => void = () => {}
  private sessions = 0
  private held: Promise<void> | null = null

  constructor(
    private readonly agentIds: readonly AgentId[],
    private readonly takes: ScriptedOptions,
  ) {}

  /** Keeps its next answer back until the function returned is called. */
  holdNext(): () => void {
    let answer!: () => void
    this.held = new Promise((resolve) => (answer = resolve))
    return answer
  }

  readonly launcher: AgentLauncher = {
    launch: (def) => {
      const scripted = this.agentIds.includes(def.id)
      const transport = inProcessTransport(
        // The host starts the fake agent as well, for titles.
        scripted ? this.serve() : agent({ name: 'titles' }),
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
      if (scripted) this.crash = () => void exit({ code: 1, signal: null })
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
    const take = async (
      method: Asked['method'],
      sessionId: string,
      servers: McpServer[],
    ): Promise<void> => {
      this.asked.push({ method, servers })
      await this.takes.refuses?.(servers)
      if (method === 'load' && this.takes.refuseSavedMode)
        throw new RequestError(-32602, 'This permission mode is unavailable.')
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
      .onRequest(methods.agent.session.new, async (ctx) => {
        const sessionId = `scripted-${++this.sessions}`
        await take('new', sessionId, ctx.params.mcpServers)
        if (this.takes.refuseSavedMode)
          return {
            sessionId,
            modes: {
              currentModeId: 'default',
              availableModes: [{ id: 'default', name: 'Always ask' }],
            },
          }
        return { sessionId }
      })
      .onRequest(methods.agent.session.load, async (ctx) => {
        await take('load', ctx.params.sessionId, ctx.params.mcpServers)
        return {}
      })
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        const { sessionId, prompt } = ctx.params
        const text = prompt.map((block) => (block.type === 'text' ? block.text : '')).join('')
        const turn = this.prompts.push(text)
        const { held } = this
        this.held = null
        await held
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
            content: { type: 'text', text: `answer ${turn}` },
          } as SessionUpdate,
        })
        return { stopReason: 'end_turn' as const }
      })
  }
}

const BRIDGE = process.execPath

/** A command server with one tool that answers with its folder, and one that never does. */
const SERVER = `
const tool = (name) => ({ name, inputSchema: { type: 'object' } })
const answers = ({ name, protocolVersion } = {}) => ({
  initialize: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } },
  'tools/list': { tools: [tool('ping'), tool('never')] },
  'tools/call': name === 'ping' && { content: [{ type: 'text', text: process.cwd() }] },
})
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const result = answers(params)[method]
  if (id !== undefined && result) console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
})
`

interface StartOptions {
  agentId?: AgentId
  /** Another agent a session can go on with. */
  otherId?: AgentId
  /** Whether the user turned Kettu's own tools off for the agent. */
  off?: boolean
  /** Whether the project is a repository, whose `main` a worktree is cut from. */
  repository?: boolean
  mcpBridgePath?: string
}

async function start(takes: ScriptedOptions = {}, options: StartOptions = {}) {
  const { agentId = 'doubao', otherId, off = false, repository = false, ...rest } = options
  const agentIds = otherId ? [agentId, otherId] : [agentId]
  const scripted = new ScriptedAgent(agentIds, takes)
  const host = await startTestHost({
    fakeAs: agentIds,
    launcher: scripted.launcher,
    mcpBridgePath: BRIDGE,
    ...rest,
  })
  hosts.push(host)
  if (repository) {
    const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: host.project })
    await git('init', '--initial-branch=main')
    const identity = ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.com']
    await git(...identity, 'commit', '--allow-empty', '-m', 'First')
  }
  const update = (changes: Partial<HostSettings>): Promise<void> => {
    const { settings } = host.host as unknown as { settings: HostSettings }
    return host.host.updateSettings({ ...settings, ...changes })
  }
  const turnOff = (ids: AgentId[]): Promise<void> => update({ mcp: { kettu: { off: ids } } })
  if (off) await turnOff([agentId])
  const window = host.connect()
  const target = { agentId, projectPath: host.project }
  const open = async (preparedId?: string, worktree?: { base: string }) => {
    const { id } = await window.request('sessions.create', { ...target, preparedId, worktree })
    const snapshot = await window.open(id)
    const watchedFrom = window.events.length
    /** Sends `text`, to `next` as the agent the session goes on with if given. */
    const chat = async (text: string, next?: AgentId): Promise<string> => {
      const turn = scripted.prompts.length + 1
      const message = { sessionId: id, content: [{ type: 'text' as const, text }] }
      if (next) await window.request('sessions.switchAgent', { ...message, agentId: next })
      else await window.request('sessions.prompt', message)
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
    /** Has it let go as its time out of view ends, `shown` in its place. */
    const release = async (shown?: string): Promise<void> => {
      await window.request('sessions.show', { sessionIds: shown ? [shown] : [] })
      const outOfView = 0 as 1 // At once, where the shortest the user can choose is a minute.
      await update({ idleSessions: { release: 'custom', outOfView, inView: 30, limit: null } })
      await window.untilStatus(id, 'closed')
      await update({ idleSessions: DEFAULT_SETTINGS.idleSessions })
    }
    return { chat, id, release, reopen, snapshot, watchedFrom }
  }
  /** A draft, `replace` rather than one that opens. */
  const prepare = async (replace = false): Promise<string> =>
    (await window.request('sessions.prepare', { ...target, replace })).id
  return { ...(await open()), host, open, prepare, scripted, turnOff, update, window }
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

const envOf = (server: McpServer | undefined): Record<string, string> => {
  if (!server || !('env' in server)) throw new Error('No bridge')
  return Object.fromEntries(server.env.map(({ name, value }) => [name, value]))
}

const tokenOf = ({ servers }: Asked): string => envOf(servers[0]).KETTU_MCP_TOKEN!

/** Connects as a session's bridge program does: the status it gets, and its line with a 101. */
const dial = (server: McpServer | undefined): Promise<{ status?: number; line?: Duplex }> =>
  new Promise((resolve, reject) => {
    const { KETTU_MCP_TOKEN: token, KETTU_MCP_URL: url } = envOf(server)
    const [, , name] = (server as { args: string[] }).args
    http
      .get(`${url}/bridge/${name}`, {
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'kettu-mcp',
          Authorization: `Bearer ${token}`,
        },
      })
      .on('upgrade', ({ statusCode }, line) => {
        lines.push(line)
        resolve({ status: statusCode, line })
      })
      .on('response', (response) => resolve({ status: response.resume().statusCode }))
      .on('error', reject)
  })

/** An agent's client of one of a session's servers, over the bridge it starts for it. */
async function bridge(server: McpServer | undefined): Promise<Client> {
  const { line } = await dial(server)
  const client = new Client({ name: 'stdio-agent', version: '1' })
  await client.connect(new LineTransport(line!))
  return client
}

const ended = (client: Client): Promise<void> =>
  new Promise((resolve) => (client.onclose = resolve))

/** What a server's tool answers over a bridge; null once the server lists and runs nothing. */
async function answers(client: Client, name: string): Promise<CallToolResult | null> {
  const { tools } = await client.listTools()
  const result = (await client.callTool({ name, arguments: {} })) as CallToolResult
  expect(result.isError === true).toBe(tools.length === 0)
  return result.isError ? null : result
}

/** The session a bridge to Kettu's own tools works for; null while it reaches none of them. */
const worksFor = async (client: Client): Promise<unknown> =>
  (await answers(client, 'get_session'))?.structuredContent?.id ?? null

/** What tells an agent of the tools, so a message without it promises none. */
const GUIDE = /own tools are on the kettu MCP server/

it('follows the built-in reply card setting in each new session', async () => {
  expect(MARKETPLACE_CARDS).toBe(false)
  const { host, open, prepare, update, window, scripted } = await start()
  const service = host.host.artifactService
  const cards = service['deps'].replyCards!
  await update({ replyCards: 'auto' })
  const automatic = await (await open()).chat('Compare the results')
  for (const kind of REPLY_CARD_KINDS) {
    if (isBuiltInReplyCardKind(kind)) {
      if (kind !== 'table') expect(automatic).toContain(`ui ${kind}`)
    } else {
      expect(automatic).not.toContain(`ui ${kind}`)
      expect(parseReplyCard(kind, '| Name |\n|---|\n| Before |', true).type).toBe(kind)
    }
  }
  expect(automatic).not.toContain('ui table')
  expect(automatic).toContain('Default to plain Markdown')
  expect(automatic).toContain('Draw one only when the reply')
  expect(automatic).toContain('Never wrap up work with a card')
  expect(automatic).not.toContain('Use one without being asked')
  expect(automatic).not.toMatch(/ui [\w-]+\//)
  expect(cards()).toEqual({ mode: 'auto', offers: [] })
  const client = await bridge(scripted.asked.at(-1)!.servers[0])
  expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain('save_card')
  await client.close()
  await expect(window.request('cards.list', undefined)).rejects.toMatchObject({
    code: 'unknown_method',
  })

  const prepared = await prepare()
  const before = scripted.asked.length
  await update({ replyCards: 'off' })
  expect(await (await open(prepared)).chat('Compare the results')).not.toContain('ui chart')
  expect(scripted.asked.length).toBeGreaterThan(before)
  await update({ replyCards: 'ask' })
  const requested = await (await open()).chat('Draw a chart')
  expect(requested).toContain('Use a card only when the user explicitly asks')
  expect(requested).toContain('ui chart')
})

it('hands a stdio-only agent a bridge as a session starts, and another as it loads', async () => {
  const { chat, reopen, scripted } = await start({}, { agentId: 'kimi' })
  await chat('hello')
  const first = scripted.asked[0]!.servers[0]
  const over = ended(await bridge(first))
  await reopen()
  await over
  expect((await dial(first)).status).toBe(401)
  await chat('again')

  expect(scripted.asked).toEqual([
    { method: 'new', servers: [bridged('kimi')] },
    { method: 'load', servers: [bridged('kimi')] },
  ])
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

// As Doubao CLI does: one process serves all its sessions and closes none before it ends, so one
// that Kettu let go is opened again with the bridges it was first opened with.
describe('an agent that keeps its sessions open until its process ends', () => {
  /** A session with a bridge to Kettu's own tools. */
  async function open(options: StartOptions = {}) {
    const started = await start({ keeps: true }, options)
    const { chat, id, scripted, window } = started
    await chat('hello')
    const [server] = scripted.asked[0]!.servers
    const tools = await bridge(server)
    expect(await worksFor(tools)).toBe(id)
    const resume = async (): Promise<void> => {
      await window.open(id)
      await chat('again')
    }
    return { ...started, resume, server, tools }
  }

  it.each(['idle', 'busy', 'a draft'])(
    'serves one let go while idle its tools again, the other session being %s',
    async (kind) => {
      const { id, open: another, prepare, release, resume, scripted, tools, window } = await open()
      const answer = kind === 'busy' ? scripted.holdNext() : () => {}
      let answered: Promise<unknown> | undefined
      if (kind === 'a draft') {
        await prepare()
        await release()
      } else {
        const other = await another()
        const before = scripted.prompts.length
        answered = other.chat('hi')
        await (kind === 'busy'
          ? Promise.all([
              window.untilStatus(other.id, 'running'),
              vi.waitFor(() => expect(scripted.prompts.length).toBeGreaterThan(before)),
            ])
          : answered)
        await release(other.id)
      }
      expect(await worksFor(tools)).toBeNull()
      const others = await bridge(scripted.asked[1]!.servers[0])
      await resume()
      expect(await worksFor(tools)).toBe(id)
      expect((await others.listTools()).tools).not.toEqual([])
      answer()
      await answered
      expect(scripted.processes).toBe(1)
    },
  )

  it.each([
    ['closed', 'sessions.close'],
    ['archived', 'sessions.archive'],
  ] as const)(
    'refuses every call while one is %s, and none once it is back',
    async (how, method) => {
      const { id, resume, server, tools, window } = await open()
      await window.request(method, { sessionId: id })
      expect(await worksFor(tools)).toBeNull()
      // A bridge started with its token meanwhile reaches a server with nothing on it.
      const late = await bridge(server)
      expect((await late.listTools()).tools).toEqual([])
      await expect(late.callTool({ name: 'get_session', arguments: {} })).rejects.toThrow()
      if (how === 'archived') await window.request('sessions.unarchive', { sessionId: id })
      await resume()
      expect(await worksFor(tools)).toBe(id)
    },
  )

  it('retires the old bridge when Doubao continues in a new session after refusing a mode', async () => {
    const { chat, id, scripted, reopen, window } = await start({
      keeps: true,
      refuseSavedMode: true,
    })
    await chat('first')
    const old = await bridge(scripted.asked[0]!.servers[0])
    const closed = vi.fn()
    old.onclose = closed
    await reopen()
    await window.request('sessions.prompt', {
      sessionId: id,
      content: [{ type: 'text', text: 'next' }],
    })
    await window.untilStatus(id, 'ready', 'failed')
    expect(scripted.asked.map((a) => a.method)).toEqual(['new', 'load', 'load', 'new'])
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
    expect(await worksFor(await bridge(scripted.asked.at(-1)!.servers[0]))).toBe(id)
  })

  it('ends the token of one deleted while it is let go', async () => {
    const { id, release, server, tools, window } = await open()
    await release()
    const over = ended(tools)
    await window.request('sessions.delete', { sessionId: id })
    await over
    expect((await dial(server)).status).toBe(401)
  })

  it('ends the token of one that goes on with another agent, and gives a new one back there', async () => {
    const { chat, id, release, scripted, server, tools, window } = await open({ otherId: 'kimi' })
    await release()
    const over = ended(tools)
    await window.open(id)
    await chat('hi', 'kimi')
    await over
    expect((await dial(server)).status).toBe(401)
    await chat('back', 'doubao')
    // The one it left is still open in the process, with bridges that ended.
    const { method, servers } = scripted.asked.at(-1)!
    expect(method).toBe('new')
    expect(await worksFor(await bridge(servers[0]))).toBe(id)
  })

  it('ends every token as the process exits, and gives new ones for the next', async () => {
    const { id, open: another, release, resume, scripted, server, tools } = await open()
    const other = await another()
    await other.chat('hi')
    const next = scripted.asked[1]!.servers[0]
    const others = await bridge(next)
    await release()
    const over = [ended(tools), ended(others)]
    scripted.crash()
    await Promise.all(over)
    expect((await dial(server)).status).toBe(401)
    expect((await dial(next)).status).toBe(401)
    await resume()
    expect(scripted.processes).toBe(2)
    expect(await worksFor(await bridge(scripted.asked.at(-1)!.servers[0]))).toBe(id)
  })

  it('serves none once it is open again after the user turned the tools off meanwhile', async () => {
    const { id, release, reopen, resume, tools, turnOff } = await open()
    await release()
    await turnOff(['doubao'])
    await resume()
    expect(await worksFor(tools)).toBeNull()
    await turnOff([])
    expect(await worksFor(tools)).toBeNull()
    await reopen()
    await resume()
    expect(await worksFor(tools)).toBe(id)
  })

  /** A session with two Marketplace servers, and a bridge to each and to Kettu's own tools. */
  async function openWithServers(worktree?: { base: string }) {
    const {
      host,
      open: another,
      scripted,
      update,
      window,
    } = await start({ keeps: true }, { repository: worktree !== undefined })
    const script = path.join(host.dir, 'server.cjs')
    await writeFile(script, SERVER)
    const install = (off?: string): Promise<void> => {
      const servers = ['kept', 'gone'].map((name) => ({
        id: `manual:${name}`,
        name,
        title: name,
        source: 'manual' as const,
        version: null,
        spec: { type: 'stdio' as const, command: process.execPath, args: [script], env: [] },
        agents: 'all' as const,
        on: name !== off,
      }))
      return update({ marketplace: { mcp: servers, skills: [] } })
    }
    await install()
    const session = await another(undefined, worktree)
    await session.chat('hello')
    const { servers } = scripted.asked[1]!
    const [own, kept, gone] = await Promise.all(servers.map(bridge))
    const clients = { own: own!, kept: kept!, gone: gone! }
    return { ...session, ...clients, host, install, scripted, servers, window }
  }

  it('serves its Marketplace servers again as well, but not one turned off meanwhile', async () => {
    const { chat, gone, id, install, kept, own, release, servers, window } = await openWithServers()
    for (const client of [kept, gone]) expect(await answers(client, 'ping')).not.toBeNull()

    await release()
    for (const client of [kept, gone]) expect(await answers(client, 'ping')).toBeNull()
    await install('gone')
    await window.open(id)
    await chat('again')
    expect(await worksFor(own)).toBe(id)
    expect(await answers(kept, 'ping')).not.toBeNull()
    expect(await answers(gone, 'ping')).toBeNull()
    expect((await (await bridge(servers[2])).listTools()).tools).toEqual([])
  })

  // Its next message opens another session of the agent's, in a new worktree.
  it('runs its Marketplace servers in the new folder once its worktree was deleted', async () => {
    const { chat, host, id, kept, scripted, window } = await openWithServers({ base: 'main' })
    const { sessions } = host.host
    const runsIn = async (client: Client) => (await answers(client, 'ping'))?.content
    const folder = async () => [
      { type: 'text', text: await realpath(window.summary(id)!.worktree!.path) },
    ]
    const first = await folder()
    expect(await runsIn(kept)).toEqual(first)

    await sessions.removeWorktree(id, 'delete', await sessions.inspectWorktreeToRemove(id))
    await chat('again')
    const { method, servers } = scripted.asked.at(-1)!
    expect(method).toBe('new')
    expect(await folder()).not.toEqual(first)
    expect(await runsIn(await bridge(servers[1]))).toEqual(await folder())
  })

  // It tells no server that the turn was stopped, and ends the turn only once each has answered.
  it('ends what its servers run as the user stops the turn', async () => {
    const { id, kept, scripted, window } = await openWithServers()
    const answer = scripted.holdNext()
    const before = scripted.prompts.length
    const content = [{ type: 'text' as const, text: 'go' }]
    await window.request('sessions.prompt', { sessionId: id, content })
    await window.untilStatus(id, 'running')
    await vi.waitFor(() => expect(scripted.prompts.length).toBeGreaterThan(before))
    const call = kept.callTool({ name: 'never', arguments: {} })
    // Read after the call, so the call was taken once this is answered.
    await kept.listTools()
    await window.request('sessions.cancel', { sessionId: id })
    expect((await call).isError).toBe(true)
    expect(window.summary(id)!.status).toBe('running')
    answer()
    await window.untilStatus(id, 'ready')
  })
})

/** A server at an address of its own, which notes the key each request came with. */
async function remote() {
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const { id, method, params } = JSON.parse(body || '{}')
      if (id === undefined) return res.writeHead(req.method === 'POST' ? 202 : 405).end()
      seen.push(String(req.headers.authorization))
      const answers: Record<string, unknown> = {
        initialize: {
          protocolVersion: params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 's', version: '1' },
        },
        'tools/list': { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] },
        'tools/call': { content: [{ type: 'text', text: 'pong' }] },
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: answers[method] }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  remotes.push(server)
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` }
}

describe('a Marketplace server whose key waits for its user', () => {
  const ID = 'manual:notes'
  const KEY = 'fixture-key-0001'
  type Place = 'one' | 'two'

  /** A session with a bridge to a server that takes a key: a command, or one at an address. */
  async function openWithKey(kind: 'command' | 'address', refuses?: ScriptedOptions['refuses']) {
    const { host, open: another, scripted, update, window } = await start({ keeps: true, refuses })
    const input = { input: true as const, secret: true, required: true }
    const name = kind === 'command' ? 'NOTES_KEY' : 'Authorization'
    const starts = path.join(host.dir, 'starts')
    const script = path.join(host.dir, 'notes.cjs')
    const started = '`${process.env.NOTES_KEY} at ${process.argv[2]}\\n`'
    await writeFile(starts, '')
    await writeFile(
      script,
      `require('node:fs').appendFileSync(${JSON.stringify(starts)}, ${started})\n${SERVER}`,
    )
    const addresses = { one: await remote(), two: await remote() }
    const at = (place: Place): MarketServer => ({
      id: ID,
      name: 'notes',
      title: 'Notes',
      source: 'manual',
      version: null,
      spec:
        kind === 'command'
          ? {
              type: 'stdio',
              command: process.execPath,
              args: [script, place],
              env: [{ name, ...input }],
            }
          : {
              type: 'http',
              transport: 'streamable-http',
              url: addresses[place].url,
              headers: [{ name, ...input }],
            },
      agents: 'all',
      on: true,
    })
    /** Has the server at `place`, its key given for it at each of `places`. */
    const put = async (place: Place, ...places: Place[]): Promise<void> => {
      host.host.setMarketKeys(
        { [ID]: { [name]: KEY } },
        ...(Array.from({ length: 9 }) as undefined[]),
        { [ID]: { [name]: places.map((each) => mcpTargetOf(at(each))) } },
      )
      await update({ marketplace: { mcp: [at(place)], skills: [] } })
    }
    /** The keys the server started or was asked with since the last time, and where. */
    const used = async (): Promise<string[]> => {
      const uses = (await readFile(starts, 'utf8')).split('\n').filter(Boolean)
      await writeFile(starts, '')
      for (const place of ['one', 'two'] as const) {
        uses.push(...addresses[place].seen.splice(0).map((key) => `${key} at ${place}`))
      }
      return [...new Set(uses)]
    }
    const running = async () =>
      (await window.request('market.mcpInstances', { serverId: ID })).filter((one) => one.running)
    /** Another session, and what its agent was handed for it. */
    const open = async () => {
      const session = await another()
      await session.chat('hello')
      return { ...session, servers: scripted.asked.at(-1)!.servers }
    }

    await put('one', 'one')
    const session = await open()
    const client = await bridge(session.servers[1])
    expect(await answers(client, 'ping')).not.toBeNull()
    expect(await used()).toEqual([`${KEY} at one`])
    return { ...session, client, open, put, running, used, window }
  }

  /** What an agent hears that calls the server's tool in vain. */
  const refusal = async (client: Client): Promise<string> =>
    client
      .callTool({ name: 'ping', arguments: {} })
      .then(JSON.stringify, (error: Error) => error.message)

  it.each([
    ['another command', 'command', 'two'],
    ['the same command', 'command', 'one'],
    ['another address', 'address', 'two'],
    ['the same address', 'address', 'one'],
  ] as const)(
    'runs for no bridge its agent keeps until the key is given for %s',
    async (_, kind, place) => {
      const { client, put, running, servers, used } = await openWithKey(kind)
      const given = place === 'two' ? (['one'] as const) : []
      await put(place, ...given)
      expect(await running()).toEqual([])
      // The agent starts its bridges again after a stopped turn, and goes on only if they open.
      const again = await bridge(servers[1])
      const changed = vi.fn()
      again.setNotificationHandler(ToolListChangedNotificationSchema, changed)
      const heard: string[] = []
      for (const each of [client, again]) {
        await each.listTools()
        heard.push(await refusal(each))
      }
      expect(await used()).toEqual([])
      const waits =
        'MCP error -32000: notes waits until its saved keys are confirmed in Yuyu Code for the address, headers or command it has now'
      expect(heard).toEqual([waits, waits])
      expect(changed).not.toHaveBeenCalled()

      await put(place, ...given, place)
      for (const each of [client, again]) expect(await answers(each, 'ping')).not.toBeNull()
      expect(await used()).toEqual([`${KEY} at ${place}`])
      expect(changed).toHaveBeenCalled()
    },
  )

  it.each(['command', 'address'] as const)(
    'is handed to no session that opens before the key is given for another %s',
    async (kind) => {
      const { open, put, used } = await openWithKey(kind)
      await put('two', 'one')
      const { servers } = await open()
      const [own, ...others] = servers
      for (const server of others) await refusal(await bridge(server))
      expect(await used()).toEqual([])
      expect(others).toEqual([])
      // Its agent may ask for the server by its name all the same.
      const byName = await bridge({ ...own, args: ['mcp', 'connect', 'notes'] } as McpServer)
      expect((await byName.listTools()).tools).toEqual([])
      expect(await refusal(byName)).toBe('MCP error -32601: tools/call is not offered here')
      expect(await used()).toEqual([])

      await put('two', 'one', 'two')
      const { servers: later } = await open()
      expect(await answers(await bridge(later[1]), 'ping')).not.toBeNull()
      expect(await used()).toEqual([`${KEY} at two`])
    },
  )

  it.each([true, false])(
    'checks for an MCP key confirmed during startup exactly once (confirmed: %s)',
    async (confirmed) => {
      const handed = Promise.withResolvers<string[]>()
      const resume = Promise.withResolvers<void>()
      let pause = false
      const { open, put, window } = await openWithKey('command', (servers) => {
        if (!pause) return
        handed.resolve(servers.map((server) => server.name))
        return resume.promise
      })
      await put('two', 'one')
      pause = true
      const opening = open()
      try {
        expect(await handed.promise).not.toContain('notes')
        if (confirmed) await put('two', 'one', 'two')
      } finally {
        resume.resolve()
      }
      const { id, snapshot, watchedFrom } = await opening
      const expected = confirmed ? ['notes'] : []
      expect(window.thread(id).session.mcpChanged ?? []).toEqual(expected)
      // Creation can finish before the port subscribes, so count the initial view as well.
      const hints = window.events
        .slice(watchedFrom)
        .flatMap((event) =>
          event.type === 'session.patches' && event.batch.sessionId === id
            ? event.batch.patches.flatMap((patch) =>
                patch.op === 'session.update' ? (patch.changes.mcpChanged ?? []) : [],
              )
            : [],
        )
      expect([...(snapshot.session.mcpChanged ?? []), ...hints]).toEqual(expected)
    },
  )

  it('does not prompt for a key confirmed before the agent receives its MCP list', async () => {
    const { open, put, window } = await openWithKey('command')
    await put('two', 'one')
    const read = ownMcp.sessionOwnMcp
    const discovery = vi.spyOn(ownMcp, 'sessionOwnMcp').mockImplementationOnce(async (options) => {
      await put('two', 'one', 'two')
      return read(options)
    })
    try {
      const { id, servers } = await open()
      expect(servers.map((server) => server.name)).toContain('notes')
      expect(window.thread(id).session.mcpChanged ?? []).toEqual([])
    } finally {
      discovery.mockRestore()
    }
  })

  it('is told to the sessions that opened without it once the key is given', async () => {
    const { chat, id, open, put, window } = await openWithKey('command')
    await put('two', 'one')
    const other = await open()
    const told = () => [id, other.id].map((each) => window.thread(each).session.mcpChanged ?? [])
    await vi.waitFor(() => expect(told()).toEqual([['notes'], []]))
    await window.request('sessions.applyMcp', { sessionId: id })
    await chat('again')
    expect(told()).toEqual([[], []])

    await put('two', 'one', 'two')
    await vi.waitFor(() => expect(told()).toEqual([['notes'], ['notes']]))
  })

  it('goes on over the bridge of a session that was let go meanwhile', async () => {
    const { chat, client, id, put, release, used, window } = await openWithKey('command')
    const reopen = async (): Promise<void> => {
      await window.open(id)
      await chat('again')
    }
    await release()
    await put('two', 'one')
    await reopen()
    expect(await answers(client, 'ping')).toBeNull()
    expect(await used()).toEqual([])

    await release()
    await put('two', 'one', 'two')
    await reopen()
    expect(await answers(client, 'ping')).not.toBeNull()
    expect(await used()).toEqual([`${KEY} at two`])
  })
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

it('serves no tools to a bridge of an open session that starts while they are off', async () => {
  const { chat, id, scripted, turnOff } = await start()
  await chat('hello')
  const [server] = scripted.asked[0]!.servers
  await turnOff(['doubao'])
  const client = await bridge(server)
  expect((await client.listTools()).tools).toEqual([])
  await expect(client.callTool({ name: 'get_session', arguments: {} })).rejects.toThrow()
  await turnOff([])
  expect(await worksFor(await bridge(server))).toBe(id)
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

// New session drops its draft for another as the user picks another folder, and the draft's token
// ends with it.
it('hands the bridge to the next session after a draft that was dropped as it opened', async () => {
  let refuses: ScriptedOptions['refuses']
  const { chat, open, prepare, scripted } = await start({
    refuses: (servers) => refuses?.(servers),
  })
  await chat('hello')
  let connect!: () => void
  const dropped = new Promise<void>((resolve) => (connect = resolve))
  refuses = async ([server]) => {
    refuses = undefined
    await dropped
    if ((await dial(server)).status === 101) return
    // As Doubao CLI does when a server does not start.
    const data = {
      reason: 'mcp_server_start_failed',
      servers: [{ name: 'kettu', state: 'failed' }],
    }
    throw new RequestError(-32603, 'MCP servers failed to start', data)
  }
  const first = expect(prepare()).rejects.toThrow()
  await vi.waitFor(() => expect(scripted.asked).toHaveLength(2))
  await prepare(true)
  connect()
  await first
  expect(await (await open()).chat('hi')).toMatch(GUIDE)
  expect(scripted.asked).toEqual(
    Array.from({ length: 4 }, () => ({ method: 'new', servers: [bridged('doubao')] })),
  )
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

it.each(['profer', 'doubao'] as const)(
  'lists and describes the plan tool consistently over HTTP for %s',
  async (agentId) => {
    const { scripted, chat } = await start({ http: true }, { agentId })
    const guide = await chat('hello')
    const own = scripted.asked[0]!.servers[0]!
    if (!('url' in own)) throw new Error('Expected the HTTP server')
    const client = new Client({ name: 'test', version: '1' })
    try {
      const headers = Object.fromEntries(own.headers.map(({ name, value }) => [name, value]))
      await client.connect(
        new StreamableHTTPClientTransport(new URL(own.url), { requestInit: { headers } }),
      )
      const { tools } = await client.listTools()
      expect(tools.length).toBeGreaterThan(0)
      expect(tools.some((t) => t.name === 'set_plan')).toBe(agentId !== 'profer')
      expect(guide.includes('set_plan')).toBe(agentId !== 'profer')
    } finally {
      await client.close()
    }
  },
)

it('replaces a prepared Profer session when switching one routed server for another', async () => {
  const { prepare, update, scripted, open } = await start({ http: true }, { agentId: 'profer' })
  const select = (name: string) =>
    update({
      marketplace: {
        skills: [],
        mcp: [
          {
            name,
            id: 'manual:' + name,
            title: name,
            source: 'manual',
            version: null,
            on: true,
            agents: ['profer'],
            spec: {
              type: 'http',
              transport: 'streamable-http',
              url: 'https://example.org/' + name,
              headers: [],
            },
          },
        ],
      },
    })
  await select('first')
  const id = await prepare()
  await vi.waitFor(() =>
    expect(scripted.asked.at(-1)?.servers.map((s) => s.name)).toEqual(['kettu', 'first']),
  )
  const count = scripted.asked.length
  await select('second')
  const next = await open(id)
  await next.chat('hello')
  expect(scripted.asked.length).toBeGreaterThan(count)
  expect(scripted.asked.at(-1)?.servers.map((s) => s.name)).toEqual(['kettu', 'second'])
})
