import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanLimit } from '@shared/agent-host'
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

  let nextAgentForLaunch: AgentId = 'codex'
  const launcher: AgentLauncher = {
    launch: (_def, _spec, env) => {
      const home = env.CODEX_HOME
      const matched = addedAgents.find((a) => a.configDir === home)
      const agentId = matched?.id ?? 'codex'
      nextAgentForLaunch = agentId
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
      return {
        pid: null,
        startedAt: Date.now(),
        exited,
        get hasExited() {
          return stopped
        },
        stop,
        kill: async () => void (await stop()),
        transport: { kind: 'stdio', stdin: new PassThrough(), stdout: new PassThrough() },
      }
    },
  }

  const driver: ProcessDriver = {
    kind: 'process',
    reads: { limits: true },
    connect: (_transport, ctx) => {
      const agentId = nextAgentForLaunch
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
            capabilities: { authStatus: true, closeSession: true },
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
    expect(maxOpenPrograms).toBeLessThanOrEqual(4 + 3)
    await vi.waitFor(() => {
      expect(openPrograms.size).toBe(3)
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
      expect(readStarted).toEqual(blockers)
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

  it('spares an agent that served a user session while capping quota-only programs at 3', async () => {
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
    // Open and close a real user session on codex so its runtime is marked as session-used.
    const session = await window.request('sessions.create', {
      agentId: 'codex',
      projectPath: host.project,
    })
    await window.request('sessions.close', { sessionId: session.id })
    expect(openPrograms.has('codex')).toBe(true)

    // Run 8 quota-only accounts through the RPC queue.
    await Promise.all(
      ids.slice(1, 9).map((agentId) => window.request('agents.refreshLimits', { agentId })),
    )

    // codex (had a user session) stays warm alongside the 3 newest quota-only programs.
    await vi.waitFor(() => {
      expect(openPrograms.size).toBe(4)
    })
    expect(openPrograms.has('codex')).toBe(true)
  })
})
