import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanLimit } from '@shared/agent-host'
import type { ContextBreakdown } from '@shared/context'
import { DEFAULT_SETTINGS, type AddedAgent, type HostSettings } from '@shared/settings'
import type { AgentId } from '@shared/thread'
import type { ExitInfo } from '../agent-process'
import type { AgentLauncher } from '../agent-manager/deps'
import type { AgentConnection, AgentInit } from '../connection'
import type { ProcessDriver } from '../driver'
import { hostSettings } from '../../main/settings-schema'
import { startTestHost, type TestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

interface Deferred<T = void> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: Error): void
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

function buildTwentyAgentIds(): { ids: AgentId[]; added: (root: string) => AddedAgent[] } {
  const addedIds = Array.from({ length: 19 }, (_, i) => `codex~acct${i + 1}` as AgentId)
  return {
    ids: ['codex', ...addedIds],
    added: (root) =>
      addedIds.map((id, i) => ({
        id,
        name: `Account ${i + 1}`,
        configDir: path.join(root, `codex-${i + 1}`),
        created: false,
      })),
  }
}

async function startFakeCodexHost(options: {
  cpuCount: number
  onReadLimits: (agentId: AgentId) => Promise<PlanLimit[]>
  onLaunch?: (agentId: AgentId) => void
  onStop?: (agentId: AgentId) => void
  onDeleteSession?: (agentId: AgentId, acpSessionId: string) => Promise<void>
  onArchiveSession?: (agentId: AgentId, acpSessionId: string) => Promise<void>
  onReadContext?: (agentId: AgentId, acpSessionId: string) => Promise<ContextBreakdown | null>
}) {
  const root = await tempFolder('kettu-limits-host-')
  const { ids, added } = buildTwentyAgentIds()
  const addedAgents = added(root)
  const settings: HostSettings = {
    ...hostSettings(DEFAULT_SETTINGS, 'en'),
    checkAgentUpdates: false,
    agents: { codex: { enabled: true } },
    addedAgents,
    usage: { fromComputer: false },
    initialSetupDone: true,
    downloadService: false,
  }

  const agentByTransport = new WeakMap<object, AgentId>()
  const launcher: AgentLauncher = {
    launch: (_def, _spec, env) => {
      const home = env.CODEX_HOME
      const matched = addedAgents.find((a) => a.configDir === home)
      const agentId = matched?.id ?? 'codex'
      options.onLaunch?.(agentId)
      let resolveExit!: (info: ExitInfo) => void
      const exited = new Promise<ExitInfo>((resolve) => (resolveExit = resolve))
      let stopped = false
      const stop = async (): Promise<ExitInfo> => {
        if (!stopped) {
          stopped = true
          options.onStop?.(agentId)
          resolveExit({ code: 0, signal: null })
        }
        return exited
      }
      const transport = {
        kind: 'stdio' as const,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
      }
      agentByTransport.set(transport, agentId)
      return {
        pid: null,
        startedAt: Date.now(),
        exited,
        get hasExited() {
          return stopped
        },
        stop,
        kill: async () => void (await stop()),
        transport,
      }
    },
  }

  const driver: ProcessDriver = {
    kind: 'process',
    reads: { limits: true, context: true },
    connect: (transport, ctx) => {
      const agentId = agentByTransport.get(transport as object) ?? 'codex'
      let closed = false
      return {
        get isClosed() {
          return closed
        },
        closed: new Promise<void>(() => {}),
        hiddenSessions: false,
        unpromptedSessions: true,
        initialize: async (): Promise<AgentInit> =>
          ({
            name: 'Codex App Server',
            version: '1.0.0',
            authMethods: [],
            capabilities: {
              authStatus: true,
              closeSession: true,
              deleteSession: true,
              archiveSession: true,
            },
          }) as unknown as AgentInit,
        readAuthStatus: async () => {
          ctx.hooks.account({
            kind: 'account',
            id: `acct-${agentId}`,
            email: `${agentId}@example.com`,
            label: 'Plus',
          })
        },
        readLimits: () => options.onReadLimits(agentId),
        newSession: async () => ({ sessionId: `s-${agentId}`, config: [] }),
        closeSession: async () => {},
        deleteSession: async (acpSessionId: string) => {
          if (closed) throw new Error('Connection closed before deleteSession')
          await options.onDeleteSession?.(agentId, acpSessionId)
        },
        archiveSession: async (acpSessionId: string) => {
          if (closed) throw new Error('Connection closed before archiveSession')
          await options.onArchiveSession?.(agentId, acpSessionId)
        },
        readContext: async (acpSessionId: string) => {
          if (closed) throw new Error('Connection closed before readContext')
          if (options.onReadContext) return options.onReadContext(agentId, acpSessionId)
          return {
            model: 'codex',
            used: 120,
            size: 1000,
            categories: [],
            lists: [],
            observedAt: Date.now(),
          }
        },
        register: () => {},
        unregister: () => {},
        close: () => {
          closed = true
        },
      } as unknown as AgentConnection
    },
  }

  const host = await startTestHost({
    userDataPath: root,
    settings,
    fakeAs: ['codex'],
    protocols: { codex: 'codex-app-server' },
    drivers: { 'codex-app-server': driver },
    launcher,
    agentTimings: { limitsMs: 0, idleMs: 5 * 60_000 },
    limitsRequests: { cpuCount: () => options.cpuCount, load1m: () => 0 },
  })
  hosts.push(host)
  return { host, ids }
}

function sampleLimit(usedPercent: number): PlanLimit {
  const now = Date.now()
  return {
    window: 'five_hour',
    label: '5-hour',
    usedPercent,
    resetsAt: now + 3_600_000,
    state: 'ok',
    observedAt: now,
  }
}

describe('host agents.refreshLimits queue integration', () => {
  it('caps concurrent starts and reads across 20 simultaneous RPC requests', async () => {
    let active = 0
    let maxActive = 0
    const openPrograms = new Set<AgentId>()
    let maxOpenPrograms = 0
    const pending = new Map<AgentId, Deferred<PlanLimit[]>>()
    const started: AgentId[] = []

    const { host, ids } = await startFakeCodexHost({
      cpuCount: 8, // max 4 concurrent
      onLaunch: (agentId) => {
        openPrograms.add(agentId)
        maxOpenPrograms = Math.max(maxOpenPrograms, openPrograms.size)
      },
      onStop: (agentId) => {
        openPrograms.delete(agentId)
      },
      onReadLimits: async (agentId) => {
        active++
        maxActive = Math.max(maxActive, active)
        started.push(agentId)
        const wait = deferred<PlanLimit[]>()
        pending.set(agentId, wait)
        try {
          return await wait.promise
        } finally {
          active--
        }
      },
    })

    const window = host.connect()
    const requests = ids.map((agentId) => window.request('agents.refreshLimits', { agentId }))

    // Wait until the first wave of 4 fills every concurrency slot.
    await vi.waitFor(() => {
      expect(started.length).toBe(4)
    })
    expect(maxActive).toBe(4)

    // Drain each wave as reads complete and confirm active count never exceeds 4.
    let nextIndex = 0
    while (nextIndex < ids.length) {
      await vi.waitFor(() => {
        expect(started.length).toBeGreaterThan(nextIndex)
      })
      const id = started[nextIndex++]!
      expect(maxActive).toBeLessThanOrEqual(4)
      pending.get(id)!.resolve([sampleLimit(nextIndex)])
    }

    await Promise.all(requests)
    expect(started).toHaveLength(20)
    expect(maxActive).toBe(4)
    expect(maxOpenPrograms).toBeLessThanOrEqual(4 + 8)
    await vi.waitFor(() => {
      expect(openPrograms.size).toBe(8)
    })
  })

  it('runs post-login checks and Bot pre-run quota checks immediately while the RPC queue is full', async () => {
    const reads = new Map<AgentId, Deferred<PlanLimit[]>>()
    const readStarted: AgentId[] = []

    const { host, ids } = await startFakeCodexHost({
      cpuCount: 4, // max 2 concurrent
      onReadLimits: (agentId) => {
        readStarted.push(agentId)
        const wait = deferred<PlanLimit[]>()
        reads.set(agentId, wait)
        return wait.promise
      },
    })

    const window = host.connect()
    const blockers = ids.slice(0, 2)
    const queued = ids.slice(2, 6)
    const loginTarget = ids[10]!
    const botTarget = ids[11]!

    // Fill all 2 queue slots and queue 4 more behind them.
    const rpcPromises = [...blockers, ...queued].map((agentId) =>
      window.request('agents.refreshLimits', { agentId }),
    )
    await vi.waitFor(() => {
      expect(readStarted).toHaveLength(blockers.length)
      expect(new Set(readStarted)).toEqual(new Set(blockers))
    })

    // 1. Post-login check (`agents.refreshAccount` with afterSignIn) bypasses the RPC queue.
    const loginCheck = window.request('agents.refreshAccount', {
      agentId: loginTarget,
      afterSignIn: true,
    })
    await vi.waitFor(() => {
      expect(readStarted).toContain(loginTarget)
    })
    reads.get(loginTarget)!.resolve([sampleLimit(25)])
    await loginCheck

    // 2. Bot pre-run quota check (`bots.deps.refreshAgentLimits`) bypasses the RPC queue.
    const bots = Reflect.get(host.host, 'bots') as object
    const botDeps = Reflect.get(bots, 'deps') as {
      refreshAgentLimits: (id: AgentId) => Promise<void>
    }
    const botCheck = botDeps.refreshAgentLimits(botTarget)
    await vi.waitFor(() => {
      expect(readStarted).toContain(botTarget)
    })
    reads.get(botTarget)!.resolve([sampleLimit(40)])
    await botCheck

    // None of the 4 queued RPC requests started ahead of the blockers.
    for (const q of queued) {
      expect(readStarted).not.toContain(q)
    }

    // Release blockers and remaining queued reads.
    for (const id of blockers) reads.get(id)!.resolve([sampleLimit(10)])
    for (const q of queued) {
      await vi.waitFor(() => {
        expect(reads.has(q)).toBe(true)
      })
      reads.get(q)!.resolve([sampleLimit(15)])
    }
    await Promise.all(rpcPromises)
  })

  it('spares an agent that served a user session while capping quota-only programs at 8', async () => {
    const openPrograms = new Set<AgentId>()
    const { host, ids } = await startFakeCodexHost({
      cpuCount: 8,
      onLaunch: (agentId) => {
        openPrograms.add(agentId)
      },
      onStop: (agentId) => {
        openPrograms.delete(agentId)
      },
      onReadLimits: async () => [sampleLimit(35)],
    })

    const window = host.connect()
    // Open and close a real user session on codex so its runtime is marked as non-limits-used.
    const session = await window.request('sessions.create', {
      agentId: 'codex',
      projectPath: host.project,
    })
    await window.request('sessions.close', { sessionId: session.id })
    expect(openPrograms.has('codex')).toBe(true)

    // Run 12 quota-only accounts through the RPC queue.
    await Promise.all(
      ids.slice(1, 13).map((agentId) => window.request('agents.refreshLimits', { agentId })),
    )

    // codex (had a user session) stays warm alongside the 8 newest quota-only programs.
    await vi.waitFor(() => {
      expect(openPrograms.size).toBe(9)
    })
    expect(openPrograms.has('codex')).toBe(true)
  })

  it('does not evict the oldest quota-only Codex program while sessions.delete waits before deleteSession', async () => {
    const openPrograms = new Set<AgentId>()
    let deletedAcpSession: string | null = null
    const { host, ids } = await startFakeCodexHost({
      cpuCount: 8,
      onLaunch: (agentId) => {
        openPrograms.add(agentId)
      },
      onStop: (agentId) => {
        openPrograms.delete(agentId)
      },
      onReadLimits: async () => [sampleLimit(25)],
      onDeleteSession: async (_agentId, acpSessionId) => {
        deletedAcpSession = acpSessionId
      },
    })

    const window = host.connect()
    // Persist a session owned by codex, then close and stop codex so its next runtime starts purely for limits.
    const session = await window.request('sessions.create', {
      agentId: 'codex',
      projectPath: host.project,
    })
    await window.request('sessions.close', { sessionId: session.id })
    const agents = Reflect.get(host.host, 'agents') as { stop(id: AgentId): Promise<void> }
    await agents.stop('codex')
    expect(openPrograms.has('codex')).toBe(false)

    // Start 8 quota-only programs with codex as the oldest idle one.
    for (const agentId of ids.slice(0, 8)) {
      await window.request('agents.refreshLimits', { agentId })
    }
    expect(openPrograms.size).toBe(8)
    expect(openPrograms.has('codex')).toBe(true)

    // Pause sessions.delete right between ensureReady('codex') and runtime.connection.deleteSession().
    const usage = Reflect.get(host.host, 'usage') as {
      syncAgents(agentIds: readonly AgentId[]): Promise<void>
    }
    const enteredSync = deferred<void>()
    const releaseSync = deferred<void>()
    const origSync = usage.syncAgents.bind(usage)
    usage.syncAgents = async (agentIds) => {
      enteredSync.resolve()
      await releaseSync.promise
      return origSync(agentIds)
    }

    const deleting = window.request('sessions.delete', { sessionId: session.id })
    await enteredSync.promise

    // While sessions.delete is paused before deleteSession, finish 2 more quota reads (10 programs total > 8).
    await window.request('agents.refreshLimits', { agentId: ids[8]! })
    await window.request('agents.refreshLimits', { agentId: ids[9]! })

    // codex must still be running (not evicted by warm-program trimming).
    expect(openPrograms.has('codex')).toBe(true)
    releaseSync.resolve()
    await deleting
    expect(deletedAcpSession).toBe('s-codex')
    expect(openPrograms.has('codex')).toBe(true)
  })

  it('does not evict the oldest quota-only Codex program while readContext is in progress', async () => {
    const openPrograms = new Set<AgentId>()
    const { host, ids } = await startFakeCodexHost({
      cpuCount: 8,
      onLaunch: (agentId) => {
        openPrograms.add(agentId)
      },
      onStop: (agentId) => {
        openPrograms.delete(agentId)
      },
      onReadLimits: async () => [sampleLimit(25)],
    })

    const window = host.connect()
    const session = await window.request('sessions.create', {
      agentId: 'codex',
      projectPath: host.project,
    })
    await window.request('sessions.close', { sessionId: session.id })
    const agents = Reflect.get(host.host, 'agents') as { stop(id: AgentId): Promise<void> }
    await agents.stop('codex')

    // Start 8 quota-only programs with codex as the oldest idle one.
    for (const agentId of ids.slice(0, 8)) {
      await window.request('agents.refreshLimits', { agentId })
    }
    expect(openPrograms.has('codex')).toBe(true)

    // Pause readContext between ensureReady('codex') and withHiddenSession / connection.readContext.
    const sessions = Reflect.get(host.host, 'sessions') as object
    const mappedCwd = Reflect.get(sessions, 'mappedCwd') as {
      contextOptions: (...args: unknown[]) => Promise<unknown>
    }
    const enteredOptions = deferred<void>()
    const releaseOptions = deferred<void>()
    const origContextOptions = mappedCwd.contextOptions.bind(mappedCwd)
    mappedCwd.contextOptions = async (...args: unknown[]) => {
      enteredOptions.resolve()
      await releaseOptions.promise
      return origContextOptions(...args)
    }

    const reading = window.request('sessions.context', { sessionId: session.id })
    await enteredOptions.promise

    // Finish 2 more quota reads (10 total > 8) while readContext is paused before withHiddenSession.
    await window.request('agents.refreshLimits', { agentId: ids[8]! })
    await window.request('agents.refreshLimits', { agentId: ids[9]! })

    expect(openPrograms.has('codex')).toBe(true)
    releaseOptions.resolve()
    const breakdown = await reading
    expect(breakdown).toMatchObject({ model: 'codex', used: 120, size: 1000 })
    expect(openPrograms.has('codex')).toBe(true)
  })

  it('does not evict the oldest quota-only Codex program during syncUpstreamArchive via runtime()', async () => {
    const openPrograms = new Set<AgentId>()
    const enteredArchive = deferred<void>()
    const releaseArchive = deferred<void>()
    let archivedAcpSession: string | null = null
    const { host, ids } = await startFakeCodexHost({
      cpuCount: 8,
      onLaunch: (agentId) => {
        openPrograms.add(agentId)
      },
      onStop: (agentId) => {
        openPrograms.delete(agentId)
      },
      onReadLimits: async () => [sampleLimit(25)],
      onArchiveSession: async (_agentId, acpSessionId) => {
        enteredArchive.resolve()
        await releaseArchive.promise
        archivedAcpSession = acpSessionId
      },
    })

    const window = host.connect()
    const session = await window.request('sessions.create', {
      agentId: 'codex',
      projectPath: host.project,
    })
    await window.request('sessions.close', { sessionId: session.id })
    const agents = Reflect.get(host.host, 'agents') as { stop(id: AgentId): Promise<void> }
    await agents.stop('codex')

    // Start 8 quota-only programs with codex as the oldest idle one.
    for (const agentId of ids.slice(0, 8)) {
      await window.request('agents.refreshLimits', { agentId })
    }
    expect(openPrograms.has('codex')).toBe(true)

    // sessions.archive calls syncUpstreamArchive, which reads agents.runtime('codex') directly without ensureReady.
    const archiving = window.request('sessions.archive', { sessionId: session.id })
    await enteredArchive.promise

    // Finish 2 more quota reads (10 total > 8) while archiveSession is in flight.
    await window.request('agents.refreshLimits', { agentId: ids[8]! })
    await window.request('agents.refreshLimits', { agentId: ids[9]! })

    expect(openPrograms.has('codex')).toBe(true)
    releaseArchive.resolve()
    await archiving
    expect(archivedAcpSession).toBe('s-codex')
    expect(openPrograms.has('codex')).toBe(true)
  })
})
