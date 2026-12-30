import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanLimit } from '@shared/agent-host'
import { DEFAULT_SETTINGS, type AddedAgent, type HostSettings } from '@shared/settings'
import type { AgentId } from '@shared/thread'
import type { ExitInfo } from '../agent-process'
import { AgentManager } from '../agents'
import { CODEX } from '../agents/codex'
import { configFolders, type AgentDefinition, type Detection } from '../catalog'
import type { AgentConnection, AgentInit } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { ProcessDriver } from '../driver'
import { EnvironmentService } from '../shell-env'
import { hostSettings } from '../../main/settings-schema'
import { tempFolder } from '../testing/temp'
import { MAX_IDLE_WARM_PROGRAMS } from './warm-programs'

const IDLE_MS = 5 * 60_000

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

const managers: AgentManager[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const agents of managers.splice(0)) await agents.stopAll()
})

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

async function createCodexManager(options?: {
  count?: number
  onReadLimits?: (agentId: AgentId) => Promise<PlanLimit[]>
  extraDefs?: AgentDefinition[]
}) {
  const root = await tempFolder('kettu-warm-programs-')
  const program = path.join(root, 'codex')
  await writeFile(program, '')
  const count = options?.count ?? 6
  const addedIds = Array.from({ length: count - 1 }, (_, i) => `codex~acct${i + 1}` as AgentId)
  const ids: AgentId[] = ['codex', ...addedIds]
  const addedAgents: AddedAgent[] = addedIds.map((id, i) => ({
    id,
    name: `Codex ${i + 1}`,
    configDir: path.join(root, `codex-${i + 1}`),
    created: false,
  }))
  const liveByAgent = new Map<AgentId, number>()
  const running = new Set<AgentId>()
  const stoppedOrder: AgentId[] = []
  const diagnostics = new Diagnostics()

  const settings: HostSettings = {
    ...hostSettings(DEFAULT_SETTINGS, 'en'),
    checkAgentUpdates: false,
    agents: Object.fromEntries([
      ['codex', { enabled: true }],
      ...(options?.extraDefs ?? []).map((def) => [def.id, { enabled: true }]),
    ]),
    addedAgents,
    usage: { fromComputer: false },
    initialSetupDone: true,
    downloadService: false,
  }

  let nextAgent: AgentId = 'codex'
  const driver: ProcessDriver = {
    kind: 'process',
    reads: { limits: true },
    connect: (_transport, ctx) => {
      const agentId = nextAgent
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
            name: 'Codex',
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
        readLimits: async () =>
          options?.onReadLimits ? options.onReadLimits(agentId) : [sampleLimit(20)],
        newSession: async () => ({ sessionId: `s-${agentId}`, config: [] }),
        closeSession: async () => {},
        close: () => {
          closed = true
        },
      } as unknown as AgentConnection
    },
  }

  const env = new EnvironmentService({
    platform: process.platform,
    nodeRuntime: { command: process.execPath, env: {} },
    baseEnv: { PATH: '', HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, '.codex') },
    resolve: async ({ baseEnv }) => ({
      env: baseEnv,
      source: 'inherited',
      shell: null,
      durationMs: 0,
      warning: null,
    }),
    probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
  })
  const catalog = [CODEX, ...(options?.extraDefs ?? [])]
  env.setConfigFolders(configFolders(catalog, settings))
  const agents = new AgentManager({
    catalog,
    platform: process.platform,
    nodeRuntime: { command: process.execPath, env: {} },
    appVersion: '0.0.0-test',
    env,
    diagnostics,
    launcher: {
      launch: (def, _spec, env) => {
        const matched = addedAgents.find((a) => a.configDir === env.CODEX_HOME)
        const agentId = def.id === 'codex' ? (matched?.id ?? 'codex') : def.id
        nextAgent = agentId
        running.add(agentId)
        let resolveExit!: (info: ExitInfo) => void
        const exited = new Promise<ExitInfo>((resolve) => (resolveExit = resolve))
        let stopped = false
        const stop = async (): Promise<ExitInfo> => {
          if (!stopped) {
            stopped = true
            running.delete(agentId)
            stoppedOrder.push(agentId)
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
    },
    drivers: { 'codex-app-server': driver, acp: driver },
    settings: () => settings,
    reportsDir: path.join(root, 'reports'),
    adaptersDir: path.join(root, 'adapters'),
    homeDir: root,
    timings: { idleMs: IDLE_MS, limitsMs: 0 },
    detect: async (): Promise<Detection> => ({
      state: 'available',
      spec: {
        command: program,
        args: [],
        env: {},
        shell: false,
        display: { command: program, args: [], env: {} },
      },
      adapter: null,
    }),
    probeCli: async () => ({ version: '1.0.0' }),
    status: () => {},
    processes: () => {},
    authCommands: () => {},
  })
  managers.push(agents)

  agents.hooks = {
    liveSessions: (id) => liveByAgent.get(id) ?? 0,
    busySessions: (id) => liveByAgent.get(id) ?? 0,
    agentExited: () => {},
    signedIn: () => {},
    accountChanged: async () => {},
    optionsKnown: () => true,
    optionsSeen: () => {},
    configChanged: () => {},
  }

  return { agents, ids, running, stoppedOrder, liveByAgent, diagnostics }
}

describe('WarmPrograms', () => {
  it('keeps at most 3 idle quota-only programs and stops the oldest idle one with idle stop diagnostics', async () => {
    const { agents, ids, running, stoppedOrder, diagnostics } = await createCodexManager({
      count: 6,
    })
    const eventSpy = vi.spyOn(diagnostics, 'event')
    expect(MAX_IDLE_WARM_PROGRAMS).toBe(3)

    // Start first 3 sequentially for limits reads -> all 3 stay warm.
    for (const id of ids.slice(0, 3)) {
      await agents.refreshLimits(id, { force: true })
    }
    expect([...running]).toEqual(ids.slice(0, 3))
    expect(stoppedOrder).toEqual([])

    // 4th finishes -> oldest idle (ids[0]) is stopped immediately with 'idle stop'.
    await agents.refreshLimits(ids[3]!, { force: true })
    await vi.waitFor(() => {
      expect(running.size).toBe(3)
    })
    expect(stoppedOrder).toEqual([ids[0]])
    expect(eventSpy).toHaveBeenCalledWith(ids[0], 'idle stop')

    // 5th finishes -> ids[1] stops; 6th finishes -> ids[2] stops.
    await agents.refreshLimits(ids[4]!, { force: true })
    await agents.refreshLimits(ids[5]!, { force: true })
    await vi.waitFor(() => {
      expect(stoppedOrder).toEqual([ids[0], ids[1], ids[2]])
    })
    expect([...running]).toEqual(ids.slice(3, 6))
  })

  it('does not evict programs that have had a user session, are reading, signing in, or keepRunning', async () => {
    vi.useFakeTimers()
    const heldReads = new Map<AgentId, Deferred<PlanLimit[]>>()
    const keepDef: AgentDefinition = {
      id: 'ext-keep' as AgentDefinition['id'],
      name: 'External Keep',
      registryId: 'ext-keep',
      protocol: 'acp',
      launch: { kind: 'binary', command: 'ext-keep', args: [] },
      install: { hint: 'detect.hint.codex', url: 'https://example.com' },
      external: {
        connect: () => ({}) as AgentConnection,
        keepRunning: () => true,
      },
    }
    const { agents, ids, running, liveByAgent } = await createCodexManager({
      count: 7,
      extraDefs: [keepDef],
      onReadLimits: async (agentId) => {
        if (agentId === ids[1]) {
          const wait = deferred<PlanLimit[]>()
          heldReads.set(agentId, wait)
          return wait.promise
        }
        return [sampleLimit(30)]
      },
    })

    // ids[0]: opened a user session, then closed it -> must stay warm for full 5 minutes.
    await agents.ensureReady(ids[0]!)
    liveByAgent.set(ids[0]!, 1)
    agents.sessionsChanged(ids[0]!)
    liveByAgent.set(ids[0]!, 0)
    agents.sessionsChanged(ids[0]!)

    // ext-keep: external keepRunning -> must never be counted or evicted.
    await agents.ensureReady(keepDef.id)

    // ids[1]: actively reading limits -> must not be counted or evicted while reading.
    const activeRead = agents.refreshLimits(ids[1]!, { force: true })
    await vi.waitFor(() => {
      expect(heldReads.has(ids[1]!)).toBe(true)
    })

    // ids[2]: signing in -> must not be evicted while signInAbort is active.
    await agents.ensureReady(ids[2]!)
    const slots = Reflect.get(agents, 'slots') as Map<
      AgentId,
      { signInAbort: AbortController | null }
    >
    slots.get(ids[2]!)!.signInAbort = new AbortController()

    // Now finish 4 pure quota-only programs: ids[3], ids[4], ids[5], ids[6].
    for (const id of ids.slice(3, 7)) {
      await agents.refreshLimits(id, { force: true })
    }
    await vi.waitFor(() => {
      expect(running.has(ids[3]!)).toBe(false)
    })

    // ids[3] was the oldest pure quota-only idle program and got evicted;
    // ids[0] (had user session), ext-keep, ids[1] (reading), ids[2] (signing in), and ids[4..6] stay running.
    expect(running.has(ids[0]!)).toBe(true)
    expect(running.has(keepDef.id)).toBe(true)
    expect(running.has(ids[1]!)).toBe(true)
    expect(running.has(ids[2]!)).toBe(true)
    expect(running.has(ids[4]!)).toBe(true)
    expect(running.has(ids[5]!)).toBe(true)
    expect(running.has(ids[6]!)).toBe(true)

    // Finish ids[1]'s read -> now 4 pure quota-only idle programs (ids[4], ids[5], ids[6], ids[1]),
    // so ids[4] is evicted, while ids[0] (had user session) STILL remains until 5 minutes pass!
    heldReads.get(ids[1]!)!.resolve([sampleLimit(50)])
    await activeRead
    await vi.waitFor(() => {
      expect(running.has(ids[4]!)).toBe(false)
    })
    expect(running.has(ids[0]!)).toBe(true)

    // After 5 minutes (idleMs), ids[0] and the remaining idle warm programs stop normally.
    slots.get(ids[2]!)!.signInAbort = null
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    await vi.waitFor(() => {
      expect(running.has(ids[0]!)).toBe(false)
      expect(running.has(ids[1]!)).toBe(false)
      expect(running.has(ids[5]!)).toBe(false)
      expect(running.has(ids[6]!)).toBe(false)
    })
    expect(running.has(keepDef.id)).toBe(true)
  })

  it('refreshes recency when an already-warm program reads again so another older one stops first', async () => {
    const { agents, ids, running, stoppedOrder } = await createCodexManager({ count: 5 })
    for (const id of ids.slice(0, 3)) {
      await agents.refreshLimits(id, { force: true })
    }
    // Re-read ids[0] so ids[1] becomes the oldest idle warm program.
    await agents.refreshLimits(ids[0]!, { force: true })
    await agents.refreshLimits(ids[3]!, { force: true })
    await vi.waitFor(() => {
      expect(stoppedOrder).toEqual([ids[1]])
    })
    expect(running.has(ids[0]!)).toBe(true)
    expect(running.has(ids[2]!)).toBe(true)
    expect(running.has(ids[3]!)).toBe(true)
  })
})
