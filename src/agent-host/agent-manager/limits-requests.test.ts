import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { AgentId } from '@shared/thread'
import type { ProgramRun } from '../adapter-install'
import { AgentManager } from '../agents'
import { ANTIGRAVITY } from '../agents/antigravity'
import type { AgentConnection } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { ProcessDriver } from '../driver'
import { TextRing } from '../ring'
import { EnvironmentService } from '../shell-env'
import { tempFolder } from '../testing/temp'
import {
  LIMITS_QUEUE_WAIT_MS,
  LIMITS_REQUEST_BATCH_MS,
  LIMITS_SLOT_HOLD_MS,
  LimitsRequestQueue,
  limitsReadConcurrency,
} from './limits-requests'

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

describe('limitsReadConcurrency', () => {
  it('computes concurrency from CPU count and 1-minute load average', () => {
    expect(limitsReadConcurrency(12, 0)).toBe(6)
    expect(limitsReadConcurrency(12, 12)).toBe(6)
    expect(limitsReadConcurrency(12, 12.1)).toBe(3)
    expect(limitsReadConcurrency(16, 0)).toBe(8)
    expect(limitsReadConcurrency(24, 0)).toBe(8)
    expect(limitsReadConcurrency(24, 30)).toBe(3)
    expect(limitsReadConcurrency(4, 0)).toBe(2)
    expect(limitsReadConcurrency(4, 6)).toBe(2)
    expect(limitsReadConcurrency(1, 0)).toBe(2)
    expect(limitsReadConcurrency(1, 4)).toBe(2)
    // Windows always reports load average 0, so only the CPU-derived limit applies.
    expect(limitsReadConcurrency(8, 0)).toBe(4)
  })
})

describe('LimitsRequestQueue', () => {
  it('recomputes concurrency dynamically before each dispatch', async () => {
    let cpus = 12
    let load = 15 // High load -> max 3
    const runs = new Map<AgentId, Deferred>()
    const started: AgentId[] = []
    const queue = new LimitsRequestQueue({
      cpuCount: () => cpus,
      load1m: () => load,
      run: (agentId) => {
        started.push(agentId)
        const d = deferred()
        runs.set(agentId, d)
        return d.promise
      },
    })

    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] as unknown as AgentId[]
    const promises = ids.map((id) => queue.request(id))
    expect(started).toEqual(['a1', 'a2', 'a3'])

    // Load drops before a1 finishes -> next drain immediately fills up to 6 concurrent reads.
    load = 2
    runs.get('a1' as AgentId)!.resolve()
    await promises[0]
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'])

    for (const [id, d] of runs) {
      if (id !== ('a1' as AgentId)) d.resolve()
    }
    await Promise.all(promises)
    cpus = 4
    expect(limitsReadConcurrency(cpus, load)).toBe(2)
  })

  it('orders FIFO within a 100 ms batch, prioritizes newer batches, and promotes re-requested agents', async () => {
    let clock = 1_000
    const runs = new Map<AgentId, Deferred>()
    const started: AgentId[] = []
    const queue = new LimitsRequestQueue({
      cpuCount: () => 4, // max 2
      load1m: () => 0,
      now: () => clock,
      run: (agentId) => {
        started.push(agentId)
        const d = deferred()
        runs.set(agentId, d)
        return d.promise
      },
    })

    // Batch 1 arrives within 100 ms: a1..a5.
    const p1 = queue.request('a1' as AgentId)
    clock += 20
    const p2 = queue.request('a2' as AgentId)
    clock += 30
    const p3 = queue.request('a3' as AgentId)
    clock += 40
    const p4 = queue.request('a4' as AgentId)
    clock += 10
    const p5 = queue.request('a5' as AgentId)
    expect(started).toEqual(['a1', 'a2'])

    // More than 100 ms later, batch 2 arrives: b1, then a4 (already queued in batch 1), then b2.
    clock += LIMITS_REQUEST_BATCH_MS + 1
    const pb1 = queue.request('b1' as AgentId)
    clock += 10
    const pa4Again = queue.request('a4' as AgentId)
    clock += 10
    const pb2 = queue.request('b2' as AgentId)

    // Finish a1, a2, then each subsequent run one at a time to observe exact dispatch order.
    const finish = async (id: string) => {
      runs.get(id as AgentId)!.resolve()
      await Promise.resolve()
      await Promise.resolve()
    }

    await finish('a1')
    expect(started).toEqual(['a1', 'a2', 'b1'])
    await finish('a2')
    expect(started).toEqual(['a1', 'a2', 'b1', 'a4'])
    await finish('b1')
    expect(started).toEqual(['a1', 'a2', 'b1', 'a4', 'b2'])
    await finish('a4')
    expect(started).toEqual(['a1', 'a2', 'b1', 'a4', 'b2', 'a3'])
    await finish('b2')
    expect(started).toEqual(['a1', 'a2', 'b1', 'a4', 'b2', 'a3', 'a5'])

    await finish('a3')
    await finish('a5')
    await Promise.all([p1, p2, p3, p4, p5, pb1, pa4Again, pb2])
  })

  it('bypasses the queue without taking a new slot when the same agent is already reading', async () => {
    const runs = new Map<AgentId, Deferred>()
    const calls: Array<{ agentId: AgentId; force?: boolean }> = []
    const queue = new LimitsRequestQueue({
      cpuCount: () => 4, // max 2
      load1m: () => 0,
      run: (agentId, options) => {
        calls.push({ agentId, force: options.force })
        const existing = runs.get(agentId)
        if (existing) return existing.promise
        const d = deferred()
        runs.set(agentId, d)
        return d.promise
      },
    })

    const p1 = queue.request('a1' as AgentId)
    const p2 = queue.request('a2' as AgentId)
    const p3 = queue.request('a3' as AgentId) // queued

    // Same agent already in flight: passed directly to run, sharing its promise and not blocking a3.
    const p1Dup = queue.request('a1' as AgentId, { force: true })
    expect(calls).toEqual([
      { agentId: 'a1', force: false },
      { agentId: 'a2', force: false },
      { agentId: 'a1', force: true },
    ])

    runs.get('a1' as AgentId)!.resolve()
    await Promise.all([p1, p1Dup])
    // Only a1's original slot was held, so releasing it immediately dispatches a3.
    expect(calls.map((c) => c.agentId)).toEqual(['a1', 'a2', 'a1', 'a3'])

    runs.get('a2' as AgentId)!.resolve()
    runs.get('a3' as AgentId)!.resolve()
    await Promise.all([p2, p3])
  })

  it('shares one queued wait for duplicate requests and merges force=true', async () => {
    const runs = new Map<AgentId, Deferred>()
    const calls: Array<{ agentId: AgentId; force?: boolean }> = []
    const queue = new LimitsRequestQueue({
      cpuCount: () => 4, // max 2
      load1m: () => 0,
      run: (agentId, options) => {
        calls.push({ agentId, force: options.force })
        const d = deferred()
        runs.set(agentId, d)
        return d.promise
      },
    })

    const p1 = queue.request('a1' as AgentId)
    const p2 = queue.request('a2' as AgentId)
    // Queued non-forced, then forced, then non-forced again.
    const p3a = queue.request('a3' as AgentId, { force: false })
    const p3b = queue.request('a3' as AgentId, { force: true })
    const p3c = queue.request('a3' as AgentId, { force: false })

    runs.get('a1' as AgentId)!.resolve()
    await p1
    expect(calls).toEqual([
      { agentId: 'a1', force: false },
      { agentId: 'a2', force: false },
      { agentId: 'a3', force: true },
    ])

    runs.get('a2' as AgentId)!.resolve()
    runs.get('a3' as AgentId)!.resolve()
    await Promise.all([p2, p3a, p3b, p3c])
  })

  it('releases a concurrency slot after 30 s while letting the slow read keep running', async () => {
    vi.useFakeTimers()
    const runs = new Map<AgentId, Deferred>()
    const started: AgentId[] = []
    const queue = new LimitsRequestQueue({
      cpuCount: () => 4, // max 2
      load1m: () => 0,
      run: (agentId) => {
        started.push(agentId)
        const d = deferred()
        runs.set(agentId, d)
        return d.promise
      },
    })

    const p1 = queue.request('a1' as AgentId)
    const p2 = queue.request('a2' as AgentId)
    const p3 = queue.request('a3' as AgentId)
    const p4 = queue.request('a4' as AgentId)
    expect(started).toEqual(['a1', 'a2'])

    let p1Settled = false
    void p1.then(() => {
      p1Settled = true
    })

    // At 30 s, a1 and a2 yield their slots so a3 and a4 start, while a1/a2 remain in flight.
    await vi.advanceTimersByTimeAsync(LIMITS_SLOT_HOLD_MS)
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4'])
    expect(p1Settled).toBe(false)

    // Resolving a1 later must not double-release a slot.
    const p5 = queue.request('a5' as AgentId)
    runs.get('a1' as AgentId)!.resolve()
    await p1
    expect(p1Settled).toBe(true)
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4'])

    runs.get('a3' as AgentId)!.resolve()
    await p3
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4', 'a5'])

    runs.get('a2' as AgentId)!.resolve()
    runs.get('a4' as AgentId)!.resolve()
    runs.get('a5' as AgentId)!.resolve()
    await Promise.all([p2, p4, p5])
  })

  it('replies cleanly after 60 s in the queue while keeping the agent queued to run later', async () => {
    vi.useFakeTimers()
    const runs = new Map<AgentId, Deferred>()
    const started: AgentId[] = []
    const queue = new LimitsRequestQueue({
      cpuCount: () => 4, // max 2
      load1m: () => 0,
      slotHoldMs: 120_000, // keep slots occupied past the 60 s queue wait
      run: (agentId) => {
        started.push(agentId)
        const d = deferred()
        runs.set(agentId, d)
        return d.promise
      },
    })

    const p1 = queue.request('a1' as AgentId)
    const p2 = queue.request('a2' as AgentId)
    const p3 = queue.request('a3' as AgentId)
    const p4 = queue.request('a4' as AgentId)
    expect(started).toEqual(['a1', 'a2'])

    let p3Settled = false
    void p3.then(() => {
      p3Settled = true
    })

    await vi.advanceTimersByTimeAsync(LIMITS_QUEUE_WAIT_MS)
    await expect(p3).resolves.toBeUndefined()
    await expect(p4).resolves.toBeUndefined()
    expect(p3Settled).toBe(true)
    expect(started).toEqual(['a1', 'a2'])

    // Even after the callers received the early reply, a3 and a4 still run when slots free up,
    // and a failure on a4 does not produce an unhandled rejection.
    runs.get('a1' as AgentId)!.resolve()
    runs.get('a2' as AgentId)!.resolve()
    await Promise.all([p1, p2])
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4'])

    runs.get('a3' as AgentId)!.resolve()
    runs.get('a4' as AgentId)!.reject(new Error('network down'))
    await Promise.resolve()
    await Promise.resolve()
  })

  it('quietly skips disabled, removed, or stopping agents and isolates failures', async () => {
    const eligible = new Set<AgentId>(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'] as unknown as AgentId[])
    const runs = new Map<AgentId, Deferred>()
    const started: AgentId[] = []
    const queue = new LimitsRequestQueue({
      cpuCount: () => 4, // max 2
      load1m: () => 0,
      isEligible: (id) => eligible.has(id),
      run: (agentId) => {
        started.push(agentId)
        const d = deferred()
        runs.set(agentId, d)
        return d.promise
      },
    })

    const p1 = queue.request('a1' as AgentId)
    const p2 = queue.request('a2' as AgentId)
    const p3 = queue.request('a3' as AgentId) // will be disabled/removed before its turn
    const p4 = queue.request('a4' as AgentId) // should still run even after a1 fails
    const p5 = queue.request('a5' as AgentId) // will be skipped when host stops
    const p6 = queue.request('a6' as AgentId)

    eligible.delete('a3' as AgentId)

    // a1 fails: caller sees the rejection, a3 is quietly skipped, and a4 starts immediately.
    runs.get('a1' as AgentId)!.reject(new Error('boom'))
    await expect(p1).rejects.toThrow('boom')
    await expect(p3).resolves.toBeUndefined()
    expect(started).toEqual(['a1', 'a2', 'a4'])

    // Host stops while a5 and a6 are still queued: both resolve cleanly without starting.
    queue.dispose()
    await expect(p5).resolves.toBeUndefined()
    await expect(p6).resolves.toBeUndefined()
    await expect(queue.request('a6' as AgentId)).resolves.toBeUndefined()
    expect(started).toEqual(['a1', 'a2', 'a4'])

    // Even if an in-flight read rejects during shutdown, no error leaks.
    runs.get('a2' as AgentId)!.reject(new Error('host stopping'))
    runs.get('a4' as AgentId)!.resolve()
    await expect(p2).resolves.toBeUndefined()
    await expect(p4).resolves.toBeUndefined()
  })

  it('records readings under the new account without blocking when login switches while queued', async () => {
    const home = await tempFolder('kettu-limits-queue-switch-')
    const program = path.join(home, 'agy')
    await writeFile(program, '#!/bin/sh\necho 1.5.31\n', { mode: 0o755 })
    const usedByEmail: Record<string, number> = {
      'old@example.com': 15,
      'new@example.com': 72,
    }
    let currentEmail = 'old@example.com'
    let logSeq = 0

    const signIn = async (email: string): Promise<void> => {
      currentEmail = email
      const folder = path.join(home, '.gemini', 'antigravity-cli', 'log')
      await mkdir(folder, { recursive: true })
      const second = String(logSeq++).padStart(2, '0')
      await writeFile(
        path.join(folder, `cli-20261230_0900${second}.log`),
        `I1230 09:00:${second}.100000 1 server_oauth.go:221] applyAuthResult: email=${email}\n`,
      )
    }

    const usageRun = (usedPercent: number): ProgramRun => {
      const stdout = JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-5h',
                    window: '5h',
                    remaining_fraction: (100 - usedPercent) / 100,
                    reset_time: '2099-01-01T05:00:00Z',
                  },
                ],
              },
            ],
          },
        },
      })
      const output = new TextRing(4096)
      output.push(stdout)
      return { code: 0, signal: null, timedOut: false, aborted: false, output, stdout }
    }

    const agyId: AgentId = 'antigravity'
    const blocker1: AgentId = 'antigravity~b1'
    const blocker2: AgentId = 'antigravity~b2'
    const settings = {
      ...DEFAULT_SETTINGS,
      locale: 'en',
      initialSetupDone: true,
      agents: { antigravity: { enabled: true, binaryPath: program } },
      addedAgents: [
        { id: blocker1, harnessId: 'antigravity', name: 'B1', configDir: path.join(home, 'b1') },
        { id: blocker2, harnessId: 'antigravity', name: 'B2', configDir: path.join(home, 'b2') },
      ],
      disabledAgents: [],
      usage: { fromComputer: false },
      downloadService: false,
    } as unknown as HostSettings

    const driver: ProcessDriver = {
      kind: 'process',
      connect: (_transport, ctx) =>
        ({
          isClosed: false,
          closed: new Promise<void>(() => {}),
          hiddenSessions: false,
          unpromptedSessions: true,
          initialize: async () => ({
            name: 'Antigravity ACP Server',
            version: '1.5.31',
            capabilities: { closeSession: true },
            authMethods: [],
            raw: null,
          }),
          newSession: async () => {
            ctx.hooks.signInShown?.('oauth-personal')
            return { sessionId: 'hidden', config: [] }
          },
          removeHidden: async () => {},
          close: () => {},
        }) as unknown as AgentConnection,
    }

    const agents = new AgentManager({
      catalog: [ANTIGRAVITY],
      platform: process.platform,
      nodeRuntime: { command: process.execPath, env: {} },
      appVersion: '1.0.0-test',
      env: new EnvironmentService({
        platform: process.platform,
        nodeRuntime: { command: process.execPath, env: {} },
        baseEnv: { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '' },
        resolve: async ({ baseEnv }) => ({
          env: baseEnv,
          source: 'inherited',
          shell: null,
          durationMs: 0,
          warning: null,
        }),
        probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
      }),
      diagnostics: new Diagnostics(),
      launcher: {
        launch: () => ({
          pid: null,
          startedAt: Date.now(),
          exited: new Promise(() => {}),
          hasExited: false,
          stop: async () => ({ code: 0, signal: null }),
          kill: async () => {},
          transport: { kind: 'stdio', stdin: null as never, stdout: null as never },
        }),
      },
      drivers: { 'acp-providers': driver },
      settings: () => settings,
      reportsDir: path.join(home, 'reports'),
      adaptersDir: path.join(home, 'adapters'),
      homeDir: home,
      detect: async () => ({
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
      probeCli: async () => ({ version: '1.5.31' }),
      runProgram: async () => usageRun(usedByEmail[currentEmail]!),
      timings: { limitsMs: 0, antigravityUsageRetryDelaysMs: [] },
      status: () => {},
      processes: () => {},
      authCommands: () => {},
    })
    managers.push(agents)
    agents.hooks = {
      liveSessions: () => 0,
      busySessions: () => 0,
      agentExited: () => {},
      signedIn: () => {},
      accountChanged: async () => {},
      optionsKnown: () => true,
      optionsSeen: () => {},
      configChanged: () => {},
    }

    // Establish initial account reading under old@example.com.
    await signIn('old@example.com')
    await agents.refreshLimits(agyId, { force: true, probePlan: false })
    expect(agents.statuses().find((s) => s.id === agyId)?.account?.email).toBe('old@example.com')
    expect(agents.limitsOf(agyId)[0]?.usedPercent).toBe(15)

    // Fill the queue's 2 slots with blockers, then queue `antigravity`.
    const hold1 = deferred()
    const hold2 = deferred()
    const queue = new LimitsRequestQueue({
      cpuCount: () => 4, // max 2
      load1m: () => 0,
      isEligible: (id) => agents.has(id) && !agents.isDisabled(id),
      run: (id, opts) => {
        if (id === blocker1) return hold1.promise
        if (id === blocker2) return hold2.promise
        return agents.refreshLimits(id, { ...opts, probePlan: false })
      },
    })

    const pB1 = queue.request(blocker1)
    const pB2 = queue.request(blocker2)
    const pAgy = queue.request(agyId, { force: true })

    // While `antigravity` is queued, switching login does not wait for the queue (slot.limitsRun is null).
    await signIn('new@example.com')
    await agents.checkSharedAccount(agyId)

    // Release blockers so the queued read runs after the switch.
    hold1.resolve()
    hold2.resolve()
    await Promise.all([pB1, pB2, pAgy])

    const status = agents.statuses().find((s) => s.id === agyId)
    expect(status?.account?.email).toBe('new@example.com')
    expect(agents.limitsOf(agyId)[0]?.usedPercent).toBe(72)
  })
})
