// Session-layer regression test for GitHub #2742:
// When a stored DevEco Code conversation resumes on a new process and the agent replays prior
// turns during `session/resume`, the new user prompt must sit directly before the new reply
// without duplicating any earlier turn.

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  agent,
  methods,
  type AgentContext,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk/unstable'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { AgentId, ConfigOption } from '@shared/thread'
import { AcpConnection, inProcessTransport } from '../acp/connection'
import type { AgentManager } from '../agents'
import type { ConnectionHooks } from '../connection'
import { Diagnostics } from '../diagnostics'
import { setLocale } from '../i18n'
import type { Projects } from '../projects'
import { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { JsonFile, parseSessionsFile, returnedFile, type SessionsFile } from '../storage'
import type { StoredThread } from '../threads/model'
import type { ThreadStore } from '../threads/store'
import type { SessionEvents, SessionManagerDeps } from './deps'

const DEVECO_CONFIG: SessionConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'deepseek/deepseek-v4-pro',
    options: [{ value: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro' }],
  },
  {
    id: 'mode',
    name: 'Session Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'build',
    options: [
      { value: 'build', name: 'build' },
      { value: 'plan', name: 'plan' },
    ],
  },
]

interface RecordedTurn {
  user: string
  thought?: string
  tool?: { id: string; title: string; output: string }
  reply: string
}

let dir: string
let managers: SessionManager[] = []
let connections: AcpConnection[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-deveco-resume-'))
  managers = []
  connections = []
  setLocale('en')
})

afterEach(async () => {
  for (const mgr of managers.splice(0)) {
    mgr.shutdown()
    await mgr.flush()
  }
  for (const conn of connections.splice(0)) {
    conn.close()
  }
  setLocale('en')
  await rm(dir, { recursive: true, force: true })
})

async function createDevEcoHarness() {
  const agentId: AgentId = 'deveco'
  const newCalls: string[] = []
  const resumeCalls: string[] = []
  const promptCalls: Array<{ sessionId: string; text: string }> = []
  const persistedHistory = new Map<string, RecordedTurn[]>()
  let nextAcpSeq = 0

  const hooks: ConnectionHooks = {
    traffic: () => {},
    account: () => {},
    signInShown: () => {},
    ignored: () => {},
    log: () => {},
  }

  async function spawnFakeDevEcoProcess() {
    const app = agent({ name: 'fake-deveco' })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: 1,
        agentInfo: { name: 'DevEco Code', version: '0.3.1' },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {}, fork: {}, close: {} },
        },
      }))
      .onRequest(methods.agent.session.new, () => {
        const sessionId = `deveco-acp-${++nextAcpSeq}`
        newCalls.push(sessionId)
        persistedHistory.set(sessionId, [])
        return { sessionId, configOptions: DEVECO_CONFIG }
      })
      .onRequest(methods.agent.session.resume, async (ctx) => {
        const { sessionId } = ctx.params
        resumeCalls.push(sessionId)
        await ctx.client.notify(methods.client.session.update, {
          sessionId,
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'review', description: 'Review diff' }],
          },
        })
        const history = persistedHistory.get(sessionId) ?? []
        let msgSeq = 0
        for (const turn of history) {
          const userId = `u-${++msgSeq}`
          const assistantId = `a-${msgSeq}`
          await ctx.client.notify(methods.client.session.update, {
            sessionId,
            update: {
              sessionUpdate: 'user_message_chunk',
              messageId: userId,
              content: { type: 'text', text: turn.user },
            },
          })
          if (turn.thought) {
            await ctx.client.notify(methods.client.session.update, {
              sessionId,
              update: {
                sessionUpdate: 'agent_thought_chunk',
                messageId: assistantId,
                content: { type: 'text', text: turn.thought },
              },
            })
          }
          if (turn.tool) {
            await ctx.client.notify(methods.client.session.update, {
              sessionId,
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: turn.tool.id,
                title: turn.tool.title,
                kind: 'read',
                status: 'pending',
              },
            })
            await ctx.client.notify(methods.client.session.update, {
              sessionId,
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: turn.tool.id,
                status: 'completed',
                content: [{ type: 'content', content: { type: 'text', text: turn.tool.output } }],
              },
            })
          }
          await ctx.client.notify(methods.client.session.update, {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              messageId: assistantId,
              content: { type: 'text', text: turn.reply },
            },
          })
        }
        return { configOptions: DEVECO_CONFIG }
      })
      .onRequest(methods.agent.session.close, () => ({}))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        const { sessionId } = ctx.params
        const text = ctx.params.prompt
          .map((block) => (block.type === 'text' ? block.text : ''))
          .filter(Boolean)
          .join('\n')
        promptCalls.push({ sessionId, text })
        const turns = persistedHistory.get(sessionId) ?? []
        const turnNumber = turns.length + 1
        const reply = `Reply #${turnNumber}: ${text}`
        const turn: RecordedTurn = { user: text, reply }

        if (turnNumber === 2) {
          turn.thought = 'Thinking about turn 2'
          turn.tool = { id: 'tc-turn-2', title: 'Read index.ts', output: 'export const ok = true' }
          await emitTurn2Extras(ctx.client, sessionId, turn)
        }
        await ctx.client.notify(methods.client.session.update, {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: `live-a-${turnNumber}`,
            content: { type: 'text', text: reply },
          },
        })
        turns.push(turn)
        persistedHistory.set(sessionId, turns)
        return { stopReason: 'end_turn' as const }
      })

    const connection = AcpConnection.connect(inProcessTransport(app), {
      ...hooks,
      agentId,
      name: 'DevEco Code',
      home: dir,
    })
    connections.push(connection)
    const init = await connection.initialize('1.0.0')
    return { agentId, connection, init, kettu: false }
  }

  let activeRuntime = await spawnFakeDevEcoProcess()

  const summaryListeners = new Set<(summary: SessionSummary) => void>()

  const agents = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'DevEco Code',
    runningConfig: () => null,
    environmentConfig: () => null,
    sessionsChanged: () => {},
    restoreConfig: (_id: AgentId, config: ConfigOption[]) => config,
    status: () => ({
      id: agentId,
      state: 'ready',
      capabilities: activeRuntime.init.capabilities,
      limits: [],
    }),
    whileOpening: <T>(_id: AgentId, start: Promise<T>) => start,
    runtime: () => activeRuntime,
    ensureReady: async () => activeRuntime,
    signedIn: () => {},
    authRequired: () => {},
    context: () => false,
    hasContext: () => false,
    contextEstimates: () => false,
    usesRouter: () => true,
    onExit: () => () => {},
    onSignedIn: () => () => {},
    onAccountChanged: () => () => {},
  } as unknown as AgentManager

  const scratchRoot = path.join(dir, 'scratch')
  await mkdir(scratchRoot, { recursive: true })
  const scratch = new ScratchFolders(scratchRoot, process.platform)
  await scratch.ready()

  const projects = {
    add: async () => ({ path: '', name: '' }),
    list: () => [],
    find: () => null,
    resolveDirectory: async (folder: string) => folder,
    has: () => false,
    git: () => null,
    onChanged: () => () => {},
  } as unknown as Projects

  const storedThreads = new Map<string, StoredThread>()
  const threads: Partial<ThreadStore> = {
    load: async (id) => storedThreads.get(id) ?? null,
    origins: async () => [],
    putOrigin: async () => {},
    page: async (id) => {
      const stored = storedThreads.get(id)
      if (!stored) return null
      return {
        head: stored.head,
        session: stored.session,
        entries: stored.entries.map((item) => item.entry),
        from: 0,
        older: null,
        total: stored.entries.length,
        hasTool: stored.entries.some((item) => item.entry.kind === 'tool'),
        plan: null,
      }
    },
    write: async (id, change) => {
      const prev = storedThreads.get(id)
      const byId = new Map<string, StoredThread['entries'][number]>()
      if (!change.replace && prev) {
        for (const item of prev.entries) byId.set(item.entry.id, item)
      }
      for (const item of change.entries) byId.set(item.entry.id, item)
      storedThreads.set(id, {
        head: change.head,
        session: change.session ??
          prev?.session ?? {
            title: null,
            config: [],
            commands: [],
            usage: null,
            subagent: null,
            context: null,
            sideChat: null,
            speed: null,
            lastRequest: null,
          },
        entries: [...byId.values()].sort((a, b) => a.pos - b.pos),
        setAside: change.setAside ?? prev?.setAside ?? [],
      })
    },
    flush: async () => {},
  }

  const file = new JsonFile<SessionsFile>({
    file: path.join(dir, 'state', 'sessions.json'),
    version: 1,
    migrations: {},
    parse: parseSessionsFile,
    empty: () => ({ version: 1, sessions: [] }),
    log: () => {},
    debounceMs: 0,
    retryMs: 60_000,
  })

  const events = new Proxy(
    {
      summary: (summary: SessionSummary) => {
        for (const listener of summaryListeners) listener(summary)
      },
    },
    {
      get: (target, prop) => (prop in target ? target[prop as keyof typeof target] : () => {}),
    },
  ) as unknown as SessionEvents

  const deps: SessionManagerDeps = {
    file,
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: threads as ThreadStore,
    agents,
    projects,
    scratch,
    diagnostics: new Diagnostics(),
    git: () => null,
    events,
    platform: process.platform,
    reportsDir: path.join(dir, 'reports'),
    settings: () =>
      ({
        locale: 'en',
        startModes: {},
        sessionTitles: false,
        promptSuggestions: false,
        startedSessions: { working: 5, reports: 10, unarchived: null },
        lightModel: { agent: null, model: null },
      }) as unknown as ReturnType<SessionManagerDeps['settings']>,
  }

  const sessions = new SessionManager(deps)
  managers.push(sessions)
  await sessions.load()

  const waitForReady = async (sessionId: string) => {
    const initial = await sessions.open(sessionId)
    if (initial.session.status === 'ready') return initial
    await new Promise<void>((resolve, reject) => {
      const listener = (summary: SessionSummary) => {
        if (summary.id !== sessionId) return
        if (summary.status === 'ready') {
          summaryListeners.delete(listener)
          resolve()
        } else if (
          summary.status === 'failed' ||
          summary.status === 'closed' ||
          summary.status === 'auth_required'
        ) {
          summaryListeners.delete(listener)
          reject(
            new Error(`Session entered ${summary.status} state: ${summary.error ?? 'unknown'}`),
          )
        }
      }
      summaryListeners.add(listener)
    })
    return await sessions.open(sessionId)
  }

  const replaceProcess = async () => {
    activeRuntime.connection.close()
    activeRuntime = await spawnFakeDevEcoProcess()
  }

  return {
    sessions,
    newCalls,
    resumeCalls,
    promptCalls,
    waitForReady,
    replaceProcess,
  }
}

async function emitTurn2Extras(
  client: AgentContext,
  sessionId: string,
  turn: RecordedTurn,
): Promise<void> {
  if (turn.thought) {
    await client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'live-a-2',
        content: { type: 'text', text: turn.thought },
      },
    })
  }
  if (turn.tool) {
    await client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: turn.tool.id,
        title: turn.tool.title,
        kind: 'read',
        status: 'pending',
      },
    })
    await client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: turn.tool.id,
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: turn.tool.output } }],
      },
    })
  }
}

describe('DevEco Code session resume after process restart (#2742)', () => {
  it('keeps the new user prompt directly before the new reply without duplicating prior turns', async () => {
    const h = await createDevEcoHarness()
    const created = await h.sessions.create({ agentId: 'deveco', projectPath: null })
    const sessionId = created.id

    await h.sessions.prompt(sessionId, [{ type: 'text', text: 'First question' }])
    await h.waitForReady(sessionId)

    await h.sessions.prompt(sessionId, [{ type: 'text', text: 'Second question' }])
    await h.waitForReady(sessionId)

    // Process exits / session goes idle and is evicted from memory, then a fresh DevEco process takes over.
    await h.sessions.close(sessionId)
    await h.replaceProcess()

    await h.sessions.queue(
      sessionId,
      [{ type: 'text', text: 'Third question' }],
      undefined,
      undefined,
      undefined,
      { requestId: 'req-turn-3' },
    )
    const snap = await h.waitForReady(sessionId)

    expect(h.newCalls).toHaveLength(1)
    expect(h.resumeCalls).toHaveLength(1)
    expect(h.promptCalls.map((call) => call.text)).toEqual([
      'First question',
      'Second question',
      'Third question',
    ])

    expect(snap.session.commands.map((command) => command.name)).toEqual(['review'])

    const summary = snap.entries.map((entry) => {
      if (entry.kind === 'user') {
        const text = entry.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
        return `user:${text}`
      }
      if (entry.kind === 'agent') return `agent:${entry.markdown}`
      if (entry.kind === 'thought') return `thought:${entry.markdown}`
      if (entry.kind === 'tool') return `tool:${entry.title}`
      return entry.kind
    })

    expect(summary).toEqual([
      'user:First question',
      'agent:Reply #1: First question',
      'turn_end',
      'user:Second question',
      'thought:Thinking about turn 2',
      'tool:Read index.ts',
      'agent:Reply #2: Second question',
      'turn_end',
      'user:Third question',
      'agent:Reply #3: Third question',
      'turn_end',
    ])
  })
})
