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
  const count = options?.count ?? 11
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

  const agentByTransport = new WeakMap<object, AgentId>()
  const driver: ProcessDriver = {
    kind: 'process',
    reads: { limits: true },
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
  it('keeps at most 8 idle quota-only programs and stops the oldest idle one with idle stop diagnostics', async () => {
    const { agents, ids, running, stoppedOrder, diagnostics } = await createCodexManager({
      count: 11,
    })
    const eventSpy = vi.spyOn(diagnostics, 'event')
    expect(MAX_IDLE_WARM_PROGRAMS).toBe(8)

    // Start first 8 sequentially for limits reads -> all 8 stay warm.
    for (const id of ids.slice(0, 8)) {
      await agents.refreshLimits(id, { force: true })
    }
    expect([...running]).toEqual(ids.slice(0, 8))
    expect(stoppedOrder).toEqual([])

    // 9th finishes -> oldest idle (ids[0]) is stopped immediately with 'idle stop'.
    await agents.refreshLimits(ids[8]!, { force: true })
    await vi.waitFor(() => {
      expect(running.size).toBe(8)
    })
    expect(stoppedOrder).toEqual([ids[0]])
    expect(eventSpy).toHaveBeenCalledWith(ids[0], 'idle stop')

    // 10th finishes -> ids[1] stops; 11th finishes -> ids[2] stops.
    await agents.refreshLimits(ids[9]!, { force: true })
    await agents.refreshLimits(ids[10]!, { force: true })
    await vi.waitFor(() => {
      expect(stoppedOrder).toEqual([ids[0], ids[1], ids[2]])
    })
    expect([...running]).toEqual(ids.slice(3, 11))
  })

  it('spares any program ever requested via public ensureReady, noteRuntimeUse, reading, signing in, or keepRunning', async () => {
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
    const { agents, ids, running } = await createCodexManager({
      count: 13,
      extraDefs: [keepDef],
      onReadLimits: async (agentId) => {
        if (agentId === ids[2]) {
          const wait = deferred<PlanLimit[]>()
          heldReads.set(agentId, wait)
          return wait.promise
        }
        return [sampleLimit(30)]
      },
    })

    // ids[0]: started for limits, then borrowed via public ensureReady (without any user session).
    await agents.refreshLimits(ids[0]!, { force: true })
    await agents.ensureReady(ids[0]!)

    // ids[1]: started directly via public ensureReady (never opened a session).
    await agents.ensureReady(ids[1]!)

    // ext-keep: external keepRunning -> must never be counted or evicted.
    await agents.ensureReady(keepDef.id)

    // ids[2]: actively reading limits -> must not be counted or evicted while reading.
    const activeRead = agents.refreshLimits(ids[2]!, { force: true })
    await vi.waitFor(() => {
      expect(heldReads.has(ids[2]!)).toBe(true)
    })

    // ids[3]: signing in -> must not be evicted while signInAbort is active.
    await agents.refreshLimits(ids[3]!, { force: true })
    const slots = Reflect.get(agents, 'slots') as Map<
      AgentId,
      { signInAbort: AbortController | null }
    >
    slots.get(ids[3]!)!.signInAbort = new AbortController()

    // Now finish 9 pure quota-only programs: ids[4..12].
    for (const id of ids.slice(4, 13)) {
      await agents.refreshLimits(id, { force: true })
    }
    await vi.waitFor(() => {
      expect(running.has(ids[4]!)).toBe(false)
    })

    // ids[4] was the oldest pure quota-only idle program and got evicted;
    // ids[0] (borrowed via ensureReady), ids[1] (started via ensureReady), ext-keep, ids[2] (reading),
    // ids[3] (signing in), and ids[5..12] stay running.
    expect(running.has(ids[0]!)).toBe(true)
    expect(running.has(ids[1]!)).toBe(true)
    expect(running.has(keepDef.id)).toBe(true)
    expect(running.has(ids[2]!)).toBe(true)
    expect(running.has(ids[3]!)).toBe(true)
    for (const id of ids.slice(5, 13)) expect(running.has(id)).toBe(true)

    // Finish ids[2]'s read -> now 9 pure quota-only idle programs (ids[5..12], ids[2]),
    // so ids[5] is evicted while ids[0] and ids[1] STILL stay warm until the 5-minute idle timer.
    heldReads.get(ids[2]!)!.resolve([sampleLimit(50)])
    await activeRead
    await vi.waitFor(() => {
      expect(running.has(ids[5]!)).toBe(false)
    })
    expect(running.has(ids[0]!)).toBe(true)
    expect(running.has(ids[1]!)).toBe(true)

    // After 5 minutes (idleMs), ids[0], ids[1], and the remaining idle programs stop normally.
    slots.get(ids[3]!)!.signInAbort = null
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    await vi.waitFor(() => {
      expect(running.has(ids[0]!)).toBe(false)
      expect(running.has(ids[1]!)).toBe(false)
      expect(running.has(ids[2]!)).toBe(false)
    })
    expect(running.has(keepDef.id)).toBe(true)
  })

  it('refreshes recency when an already-warm program reads again so another older one stops first', async () => {
    const { agents, ids, running, stoppedOrder } = await createCodexManager({ count: 10 })
    for (const id of ids.slice(0, 8)) {
      await agents.refreshLimits(id, { force: true })
    }
    // Re-read ids[0] so ids[1] becomes the oldest idle warm program.
    await agents.refreshLimits(ids[0]!, { force: true })
    await agents.refreshLimits(ids[8]!, { force: true })
    await vi.waitFor(() => {
      expect(stoppedOrder).toEqual([ids[1]])
    })
    expect(running.has(ids[0]!)).toBe(true)
    for (const id of ids.slice(2, 9)) expect(running.has(id)).toBe(true)
  })
})
