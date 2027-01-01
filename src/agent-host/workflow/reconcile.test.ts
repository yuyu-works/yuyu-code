// Regression tests for #12888: step session archive notifications and reconciliation of
// abandoned local working/picking rounds whose session is archived/failed or worktree is gone.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import type { AgentManager } from '../agents'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import {
  JsonFile,
  parseSessionsFile,
  returnedFile,
  type SessionRecord,
  type SessionsFile,
  type WorktreeRecord,
} from '../storage'
import {
  TaskEngine,
  type TaskEngineDeps,
  type TaskSessionHooksRef,
  type TaskSessions,
} from './engine'
import { AbandonedRoundChecks } from './reconcile'
import { parseWorkflow } from './format'
import type { TaskGit } from './git'
import type { ResolvedWorkflow, WorkflowLibrary } from './library'
import type { TaskRecord } from './model'
import type { WorkflowAgent } from './picks'

const SIMPLE_WORKFLOW = `format: 1
name: Ship Fix
steps:
  - id: build
    name: Build
    prompt: Build and verify the fix.
    outcomes:
      - name: Done
        to: review
  - id: review
    name: Review
    prompt: Review the fix.
    outcomes:
      - name: Approved
        end: done
`

const tmpDirs: string[] = []
const engines: TaskEngine[] = []
const sessionManagers: SessionManager[] = []

afterEach(async () => {
  for (const engine of engines.splice(0)) engine.close()
  for (const sm of sessionManagers.splice(0)) {
    sm.shutdown()
    await sm.flush()
  }
  for (const dir of tmpDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function makeWorkflow(): ResolvedWorkflow {
  const parsed = parseWorkflow(SIMPLE_WORKFLOW, () => {})
  if (!parsed.workflow) throw new Error('Workflow parse failed')
  return {
    id: 'ship-fix',
    name: parsed.workflow.name,
    source: 'user',
    hash: 'hash-ship-fix',
    workflow: parsed.workflow,
  }
}

function makeAgent(id: AgentId = 'claude-code'): WorkflowAgent {
  return {
    id,
    name: 'Claude Code',
    harness: 'claude-code',
    disabled: false,
    missing: false,
    account: null,
    apiKey: false,
    kettu: true,
    models: [{ value: 'sonnet', name: 'Sonnet', note: null, efforts: ['medium'] }],
    defaultModel: 'sonnet',
    efforts: ['medium'],
    limits: () => [],
    skills: new Set(),
    mcp: new Set(),
  }
}

async function createEngineHarness(options?: {
  now?: () => number
  storeInitial?: TaskRecord[]
  summaries?: Map<string, SessionSummary>
  liveSessions?: Set<string>
  existingWorktrees?: Set<string>
  folderExists?: (record: WorktreeRecord) => Promise<boolean>
  onSend?: TaskSessions['send']
  createWorktree?: NonNullable<TaskEngineDeps['worktrees']>['create']
  load?: boolean
}) {
  let clock = 1_000
  const now = options?.now ?? (() => clock)
  const store = new Map<string, TaskRecord>(
    (options?.storeInitial ?? []).map((task) => [task.id, structuredClone(task)]),
  )
  const sessions = options?.liveSessions ?? new Set<string>()
  const summaries = options?.summaries ?? new Map<string, SessionSummary>()
  const existingWorktrees = options?.existingWorktrees ?? new Set<string>()
  const sent: { sessionId: string; text: string }[] = []
  let seq = 0
  let sessSeq = 0
  let wtSeq = 0

  const resolved = makeWorkflow()
  const library = {
    resolve: async () => resolved,
    pins: () => ({}),
    autoPick: () => ({ allowed: true }),
    autoModelPool: () => null,
  } as unknown as WorkflowLibrary

  const git: TaskGit = {
    isRepo: async () => true,
    head: async () => 'deadbeef',
    uncommitted: async () => [],
    contains: async () => true,
    merging: async () => false,
    conflicts: async () => [],
    merge: async () => ({ merged: true, conflicts: [], error: null }),
  } as unknown as TaskGit

  const engine = new TaskEngine({
    store: {
      put: async (task) => {
        store.set(task.id, structuredClone(task))
        return null
      },
      all: async () => [...store.values()].map((task) => structuredClone(task)),
      remove: async (taskId) => {
        store.delete(taskId)
        return null
      },
    },
    library,
    sessions: {
      createStep: async (params) => {
        const id = `step-sess-${++sessSeq}`
        sessions.add(id)
        const summary = {
          id,
          agentId: params.agentId,
          projectPath: params.projectPath,
          scratch: false,
          title: params.title,
          status: 'running',
          attention: 'none',
          permissionCount: 0,
          createdAt: now(),
          updatedAt: now(),
          parentId: null,
          origin: 'task',
          routine: null,
          task: params.task,
          description: null,
          missing: false,
          branch: params.worktree?.branch ?? null,
          pr: null,
          prs: [],
          cache: null,
          model: null,
          effort: null,
          pinnedAt: null,
          archivedAt: null,
          acpSessionId: null,
          plan: null,
        } as SessionSummary
        summaries.set(id, summary)
        engine.sessionCreated(id, params.task)
        return summary
      },
      send: async (sessionId, text, due, opts) => {
        sent.push({ sessionId, text })
        if (options?.onSend) return options.onSend(sessionId, text, due, opts)
        return 'sent'
      },
      cancel: async () => {},
      withdrawPending: () => {},
      delete: async (sessionId) => {
        sessions.delete(sessionId)
        summaries.delete(sessionId)
      },
      has: (sessionId) => sessions.has(sessionId),
      summary: (sessionId) => (sessions.has(sessionId) ? (summaries.get(sessionId) ?? null) : null),
    },
    titleTask: async () => 'Ship Fix Task',
    worktrees: {
      create:
        options?.createWorktree ??
        (async (_project, req) => {
          const wt: WorktreeRecord = {
            path: `/wt/task-${++wtSeq}`,
            branch: req.branch ?? `kettu/task-${wtSeq}`,
            base: req.base,
            baseOid: 'deadbeef',
          }
          existingWorktrees.add(wt.path)
          return wt
        }),
      inspect: async () => {
        throw new Error('Not inspected')
      },
      remove: async ({ record }) => {
        existingWorktrees.delete(record.path)
        return { removed: true }
      },
      folderExists: options?.folderExists ?? (async (record) => existingWorktrees.has(record.path)),
    },
    git,
    documents: {
      written: async () => ({ ok: false, why: 'not_found' }),
      openComments: async () => [],
    },
    resolveProject: async (p) => p,
    agents: () => [makeAgent()],
    optionsOf: (pick): Record<string, string | boolean> =>
      pick.model ? { model: pick.model } : {},
    pickOf: (agentId, opts) => ({
      agentId,
      model: typeof opts.model === 'string' ? opts.model : null,
      effort: null,
    }),
    events: {
      changed: () => {},
      removed: () => {},
      attention: () => {},
    },
    defaultStepAgent: () => ({ mode: 'auto' }),
    log: () => {},
    now,
    random: () => (++seq).toString(16).padStart(12, '0'),
  })
  engines.push(engine)
  if (options?.load !== false) await engine.load()
  const settle = async () => {
    for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  return {
    engine,
    store,
    sessions,
    summaries,
    existingWorktrees,
    sent,
    setNow: (value: number) => {
      clock = value
    },
    settle,
  }
}

async function startBuild(h: Awaited<ReturnType<typeof createEngineHarness>>) {
  const task = await h.engine.start({
    workflowId: 'ship-fix',
    projectPath: '/repo',
    text: 'Build in the task worktree',
    agentId: 'claude-code',
    options: {},
  })
  await h.settle()
  return h.store.get(task.id)!
}

describe('worktree availability while a step runs', () => {
  it.each(['running', 'awaiting_permission'] as const)(
    'keeps the original %s step bound when its drive briefly disappears',
    async (status) => {
      const h = await createEngineHarness()
      const task = await startBuild(h)
      const sid = task.rounds[0]!.sessionId!
      const folder = task.lanes[0]!.worktree!.path
      h.summaries.set(sid, {
        ...h.summaries.get(sid)!,
        status,
        permissionCount: status === 'awaiting_permission' ? 1 : 0,
      })
      h.existingWorktrees.delete(folder)
      await h.engine.reconcileAbandonedRounds()
      await h.settle()
      h.existingWorktrees.add(folder)
      expect(h.engine.get(task.id).rounds[0]).toMatchObject({ state: 'working', sessionId: sid })
      expect(h.store.get(task.id)!.lanes[0]!.state).toBe('open')
      const result = await h.engine.report(sid, {
        outcome: 'Done',
        note: 'The drive is back.',
        artifactId: null,
      })
      expect(result.accepted).toBe(true)
    },
  )

  it('rechecks a missing worktree before retry and reuses the remounted folder', async () => {
    const h = await createEngineHarness()
    const task = await startBuild(h)
    const sid = task.rounds[0]!.sessionId!
    const folder = task.lanes[0]!.worktree!.path
    h.summaries.set(sid, { ...h.summaries.get(sid)!, status: 'closed' })
    h.existingWorktrees.delete(folder)
    await h.engine.reconcileAbandonedRounds()
    await h.settle()
    expect(h.engine.get(task.id).rounds[0]?.state).toBe('stuck')
    h.existingWorktrees.add(folder)
    await h.engine.retry(task.id, 'build', null)
    await h.settle()
    const view = h.engine.get(task.id)
    expect(view.worktreePath).toBe(folder)
    expect(view.rounds.at(-1)?.state).toBe('working')
  })
})

describe('background worktree reconciliation', () => {
  it('shares one slow probe without delaying reads of another task', async () => {
    const gate = Promise.withResolvers<boolean>()
    let slowPath = ''
    let probes = 0
    const h = await createEngineHarness({
      folderExists: async (record) => {
        if (record.path !== slowPath) return true
        probes++
        return gate.promise
      },
    })
    const slow = await startBuild(h)
    const other = await startBuild(h)
    slowPath = slow.lanes[0]!.worktree!.path
    const seen: string[] = []
    const read = async () => {
      await h.engine.syncCircuitBreakers()
      seen.push(h.engine.get(other.id).id)
    }
    const reads = Promise.all([read(), read()])
    try {
      await h.settle()
      expect(seen).toEqual([other.id, other.id])
      expect(probes).toBe(1)
    } finally {
      gate.resolve(true)
      await reads
      await h.settle()
    }
  })

  it('finishes boot while a worktree probe is still pending', async () => {
    const h = await createEngineHarness()
    const task = await startBuild(h)
    h.engine.close()
    const gate = Promise.withResolvers<boolean>()
    const again = await createEngineHarness({
      storeInitial: [task],
      liveSessions: h.sessions,
      summaries: h.summaries,
      folderExists: () => gate.promise,
      load: false,
    })
    let loaded = false
    const load = again.engine.load().then(() => {
      loaded = true
    })
    try {
      await again.settle()
      expect(loaded).toBe(true)
    } finally {
      gate.resolve(true)
      await load
      await again.settle()
    }
  })

  it('does not apply a delayed disk result to a replacement session', async () => {
    const gate = Promise.withResolvers<boolean>()
    const entered = Promise.withResolvers<void>()
    let slow = false
    const h = await createEngineHarness({
      folderExists: async () => {
        if (!slow) return true
        entered.resolve()
        return gate.promise
      },
    })
    const task = await startBuild(h)
    slow = true
    const scan = h.engine.reconcileAbandonedRounds()
    await entered.promise
    const live = (h.engine as unknown as { tasks: Map<string, TaskRecord> }).tasks.get(task.id)!
    const summary = h.summaries.get(live.rounds[0]!.sessionId!)!
    live.rounds[0]!.sessionId = 'replacement'
    h.sessions.add('replacement')
    h.summaries.set('replacement', { ...summary, id: 'replacement', status: 'closed' })
    gate.resolve(false)
    await scan
    await h.settle()
    expect(h.engine.get(task.id).rounds[0]?.state).toBe('working')
  })
})

describe('healthy recovery after repeated host crashes', () => {
  it('keeps a breaker that trips during the grace period resumable across another crash', async () => {
    const h = await createEngineHarness()
    const task = await startBuild(h)
    const sid = task.rounds[0]!.sessionId!
    h.engine.close()
    h.summaries.set(sid, { ...h.summaries.get(sid)!, status: 'closed' })
    task.circuitBreaker = { maxRounds: null, maxDurationMinutes: 1, tripped: null, pausedMs: 0 }
    const restart = async (stored: TaskRecord) => {
      const next = await createEngineHarness({
        storeInitial: [stored],
        liveSessions: h.sessions,
        summaries: h.summaries,
        existingWorktrees: h.existingWorktrees,
        load: false,
      })
      await next.engine.load({ hold: true })
      return next
    }
    const interrupted = await restart(task)
    interrupted.setNow(task.createdAt + 60_001)
    await interrupted.engine.syncCircuitBreakers()
    interrupted.engine.close()
    const again = await restart(interrupted.store.get(task.id)!)
    expect(again.sent).toEqual([])
    await again.engine.extendCircuitBreaker(task.id, { unlimited: true })
    await again.settle()
    expect(again.sent.map((entry) => entry.sessionId)).toEqual([sid])
  })

  it('starts the grace period at readiness and skips a step already retried by hand', async () => {
    const h = await createEngineHarness()
    const task = await startBuild(h)
    const sid = task.rounds[0]!.sessionId!
    h.engine.close()
    h.summaries.set(sid, { ...h.summaries.get(sid)!, status: 'closed' })
    const again = await createEngineHarness({
      storeInitial: [task],
      liveSessions: h.sessions,
      summaries: h.summaries,
      existingWorktrees: h.existingWorktrees,
      load: false,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await again.engine.load({ hold: true, deferRemote: true })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(again.sent).toEqual([])
      again.engine.startRemote()
      await again.engine.retry(task.id, 'build', null)
      await again.settle()
      expect(again.sent.map((entry) => entry.sessionId)).toEqual([sid])
      await vi.advanceTimersByTimeAsync(60_000)
      await again.settle()
      expect(again.sent).toHaveLength(1)
    } finally {
      again.engine.close()
      vi.useRealTimers()
    }
  })

  it('does not persist a temporary hold across another crash during the grace period', async () => {
    const h = await createEngineHarness()
    const task = await startBuild(h)
    const sid = task.rounds[0]!.sessionId!
    h.engine.close()
    h.summaries.set(sid, { ...h.summaries.get(sid)!, status: 'closed' })
    const restart = async (stored: TaskRecord) => {
      const next = await createEngineHarness({
        storeInitial: [stored],
        liveSessions: h.sessions,
        summaries: h.summaries,
        existingWorktrees: h.existingWorktrees,
        load: false,
      })
      await next.engine.load({ hold: true })
      return next
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const interrupted = await restart(task)
      await vi.advanceTimersByTimeAsync(30_000)
      interrupted.engine.close()
      const healthy = await restart(interrupted.store.get(task.id)!)
      await vi.advanceTimersByTimeAsync(59_999)
      expect(interrupted.sent).toEqual([])
      expect(healthy.sent).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await healthy.settle()
      expect(healthy.sent.map((entry) => entry.sessionId)).toEqual([sid])
      healthy.engine.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('resumes unrelated queued and working steps once while leaving a failed step alone', async () => {
    const h = await createEngineHarness()
    const queued = await startBuild(h)
    const working = await startBuild(h)
    const failed = await startBuild(h)
    h.engine.close()
    const sid = working.rounds[0]!.sessionId!
    const bad = failed.rounds[0]!.sessionId!
    h.sessions.delete(queued.rounds[0]!.sessionId!)
    Object.assign(queued.rounds[0]!, { state: 'queued', sessionId: null, startedAt: null })
    h.summaries.set(sid, { ...h.summaries.get(sid)!, status: 'closed' })
    h.summaries.set(bad, { ...h.summaries.get(bad)!, status: 'failed', error: 'Agent exited' })
    const again = await createEngineHarness({
      storeInitial: [queued, working, failed],
      liveSessions: h.sessions,
      summaries: h.summaries,
      existingWorktrees: h.existingWorktrees,
      load: false,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await again.engine.load({ hold: true })
      await vi.advanceTimersByTimeAsync(59_999)
      expect(again.sent).toEqual([])
      expect(again.engine.get(queued.id).rounds[0]?.sessionId).toBeNull()
      for (const task of [queued, working]) {
        expect(again.store.get(task.id)?.needing).toBe(task.needing)
        expect(again.store.get(task.id)?.unread).toBe(task.unread)
      }
      await vi.advanceTimersByTimeAsync(1)
      await again.settle()
      expect(again.sent.map((entry) => entry.sessionId)).toEqual([sid])
      expect(again.engine.get(queued.id).rounds[0]?.state).toBe('working')
      expect(again.engine.get(failed.id).rounds[0]?.state).toBe('stuck')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(again.sent).toHaveLength(1)
      expect(again.engine.get(queued.id).rounds).toHaveLength(1)
    } finally {
      again.engine.close()
      vi.useRealTimers()
    }
  })
})

describe('workflow abandoned round reconciliation (#12888)', () => {
  it('notifies WorkflowEngine when SessionManager.archive archives a step session and freezes elapsed timer', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-wf-archive-'))
    tmpDirs.push(dir)
    let clock = 10_000
    const taskHooks: TaskSessionHooksRef = { current: null }

    const stepRecord: SessionRecord = {
      id: 'step-sess-1',
      agentId: 'claude-code',
      acpSessionId: 'acp-step-1',
      projectPath: '/repo',
      title: '[Build] Fix',
      createdAt: 10_000,
      updatedAt: 10_000,
      lastViewedAt: 10_000,
      parentId: null,
      origin: 'task',
      description: null,
      branch: 'kettu/task-1',
      hasMessages: true,
      lastTurn: { reason: 'failed', endedAt: 12_000, error: 'Model exited unexpectedly' },
    }
    const file = path.join(dir, 'state', 'sessions.json')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ version: 1, sessions: [stepRecord] }))

    const agents = {
      hooks: null,
      has: () => true,
      name: () => 'Claude Code',
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities: { prompt: {} }, limits: [] }),
      runtime: () => null,
      context: () => false,
      contextEstimates: () => false,
      usesRouter: () => false,
    } as unknown as AgentManager

    const sm = new SessionManager({
      platform: 'darwin',
      agents,
      projects: { list: () => [], add: async () => {} } as unknown as Projects,
      scratch: { contains: () => false } as unknown as ScratchFolders,
      file: new JsonFile<SessionsFile>({
        file,
        version: 1,
        migrations: {},
        parse: parseSessionsFile,
        empty: () => ({ version: 1, sessions: [] }),
        log: () => {},
        debounceMs: 0,
      }),
      returned: returnedFile(dir, () => {}),
      portOpen: () => true,
      threads: null,
      reportsDir: path.join(dir, 'reports'),
      diagnostics: new Diagnostics(),
      git: () => null,
      events: new Proxy({}, { get: () => () => {} }) as unknown as SessionEvents,
      settings: () => ({ startModes: {} }) as never,
      task: taskHooks,
      now: () => clock,
    })
    sessionManagers.push(sm)
    await sm.load()

    const h = await createEngineHarness({ now: () => clock })
    taskHooks.current = h.engine

    const started = await h.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'Fix stuck workflow',
      agentId: 'claude-code',
      options: {},
    })
    await h.settle()

    const firstRound = h.engine.get(started.id).rounds[0]!
    expect(firstRound.state).toBe('working')
    expect(firstRound.sessionId).toBe('step-sess-1')
    expect(firstRound.endedAt).toBeNull()
    expect(h.engine.get(started.id).running).toBe(true)

    // Archive the failing step session through SessionManager.archive.
    clock = 25_000
    await sm.archive('step-sess-1')
    await h.settle()

    // Even hours later, the round stays settled with its frozen endedAt timestamp.
    clock = 25_000 + 10 * 3_600_000
    const settled = h.engine.get(started.id)
    expect(settled.running).toBe(false)
    expect(settled.needsYou).toBe(true)
    expect(settled.error).toBe(true)
    expect(settled.steps[0]?.state).toBe('error')
    expect(settled.rounds[0]?.state).toBe('stuck')
    expect(settled.rounds[0]?.stuck).toEqual({
      reason: 'session_gone',
      detail: 'Step session was archived.',
    })
    expect(settled.rounds[0]?.endedAt).toBe(25_000)

    // sendFromKettu refuses archived step sessions rather than reviving them.
    await expect(sm.sendFromKettu('step-sess-1', 'Please report now')).rejects.toThrow()

    // Clean cancellation works and allows deleting the task.
    const cancelled = await h.engine.cancel(started.id)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.endedAt).toBe(clock)
    await h.engine.delete(started.id)
    expect(h.engine.list()).toHaveLength(0)
  })

  it('reconciles working rounds whose failing step session was archived and worktree deleted, and allows clean retry', async () => {
    const h = await createEngineHarness()
    const started = await h.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'Fix abandoned worktree task',
      agentId: 'claude-code',
      options: {},
    })
    await h.settle()

    const before = h.engine.get(started.id)
    const sid = before.rounds[0]!.sessionId!
    const wtPath = before.worktreePath!
    expect(before.running).toBe(true)
    expect(h.existingWorktrees.has(wtPath)).toBe(true)

    // Simulate step session failed + archived AND worktree deleted out of band.
    const prevSummary = h.summaries.get(sid)!
    h.summaries.set(sid, {
      ...prevSummary,
      status: 'failed',
      error: 'Agent process crashed',
      archivedAt: 5_000,
      worktree: {
        path: wtPath,
        branch: before.branch!,
        base: 'HEAD',
        baseOid: 'deadbeef',
        state: 'gone',
      },
    })
    h.existingWorktrees.delete(wtPath)

    h.setNow(8_000)
    await h.engine.syncCircuitBreakers()

    const reconciled = h.engine.get(started.id)
    expect(reconciled.running).toBe(false)
    expect(reconciled.error).toBe(true)
    expect(reconciled.steps[0]?.state).toBe('error')
    expect(reconciled.rounds[0]?.state).toBe('stuck')
    expect(reconciled.rounds[0]?.stuck?.reason).toBe('session_gone')
    expect(reconciled.rounds[0]?.endedAt).toBe(8_000)
    expect(h.store.get(started.id)?.lanes[0]?.state).toBe('removed')

    // Retrying creates a fresh worktree and fresh step session cleanly.
    h.setNow(9_000)
    await h.engine.retry(started.id, 'build', 'Try again')
    await h.settle()

    const retried = h.engine.get(started.id)
    expect(retried.running).toBe(true)
    expect(retried.rounds).toHaveLength(2)
    expect(retried.rounds[0]?.state).toBe('stopped')
    expect(retried.rounds[1]?.state).toBe('working')
    expect(retried.rounds[1]?.sessionId).not.toBe(sid)
    expect(retried.worktreePath).not.toBe(wtPath)
    expect(h.existingWorktrees.has(retried.worktreePath!)).toBe(true)
  })

  it('reconciles failed step sessions and missing worktrees on working/picking rounds without touching healthy running sessions', async () => {
    const h = await createEngineHarness()
    const failedTask = await h.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'Failed step task',
      agentId: 'claude-code',
      options: {},
    })
    const missingWtTask = await h.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'Missing worktree task',
      agentId: 'claude-code',
      options: {},
    })
    const healthyTask = await h.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'Healthy running task',
      agentId: 'claude-code',
      options: {},
    })
    await h.settle()

    // 1. Mark failedTask's session as closed after a failed turn.
    const failedSid = h.engine.get(failedTask.id).rounds[0]!.sessionId!
    h.summaries.set(failedSid, {
      ...h.summaries.get(failedSid)!,
      status: 'closed',
      lastTurn: { reason: 'failed', endedAt: 3_000, error: 'Upstream 500' },
    })

    // yuyu: Explicit removal still ends a live pick. A temporarily absent folder does not.
    const wtTaskRecord = h.store.get(missingWtTask.id)!
    const liveWtTask = (h.engine as unknown as { tasks: Map<string, TaskRecord> }).tasks.get(
      missingWtTask.id,
    )!
    liveWtTask.rounds[0]!.state = 'picking'
    const wt = wtTaskRecord.lanes[0]!.worktree!
    const pickingSid = liveWtTask.rounds[0]!.sessionId!
    h.summaries.set(pickingSid, {
      ...h.summaries.get(pickingSid)!,
      worktree: { ...wt, state: 'removed' },
    })
    h.existingWorktrees.delete(wt.path)

    h.setNow(15_000)
    await h.engine.reconcileAbandonedRounds()

    const failedView = h.engine.get(failedTask.id)
    expect(failedView.running).toBe(false)
    expect(failedView.rounds[0]?.state).toBe('stuck')
    expect(failedView.rounds[0]?.stuck).toEqual({ reason: 'no_report', detail: 'Upstream 500' })
    expect(failedView.rounds[0]?.endedAt).toBe(15_000)

    const wtView = h.engine.get(missingWtTask.id)
    expect(wtView.running).toBe(false)
    expect(wtView.rounds[0]?.state).toBe('stuck')
    expect(wtView.rounds[0]?.stuck?.reason).toBe('start_failed')
    expect(wtView.rounds[0]?.endedAt).toBe(15_000)

    // 3. Healthy active session remains untouched and running.
    const healthyView = h.engine.get(healthyTask.id)
    expect(healthyView.running).toBe(true)
    expect(healthyView.rounds[0]?.state).toBe('working')
    expect(healthyView.rounds[0]?.endedAt).toBeNull()
  })

  it('reconciles archived or missing-worktree rounds on boot without sending resume prompts', async () => {
    const h1 = await createEngineHarness()
    const started = await h1.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'Boot abandoned task',
      agentId: 'claude-code',
      options: {},
    })
    await h1.settle()
    const persisted = h1.store.get(started.id)!
    const sid = persisted.rounds[0]!.sessionId!
    const archivedSummary: SessionSummary = {
      ...h1.summaries.get(sid)!,
      status: 'failed',
      archivedAt: 4_000,
    }
    h1.engine.close()

    // Reboot engine with the archived session and deleted worktree (not in existingWorktrees).
    const h2 = await createEngineHarness({
      now: () => 20_000,
      storeInitial: [persisted],
      liveSessions: new Set([sid]),
      summaries: new Map([[sid, archivedSummary]]),
      existingWorktrees: new Set(),
    })
    await h2.settle()

    expect(h2.sent).toEqual([])
    const view = h2.engine.get(started.id)
    expect(view.running).toBe(false)
    expect(view.steps[0]?.state).toBe('error')
    expect(view.rounds[0]?.state).toBe('stuck')
    expect(view.rounds[0]?.stuck?.reason).toBe('session_gone')
    expect(view.rounds[0]?.endedAt).toBe(20_000)
  })

  it('preserves heldByUser rounds across periodic reconcile and boot without marking no_report or waking them', async () => {
    const h1 = await createEngineHarness()
    const heldTask = await h1.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'Held by user task',
      agentId: 'claude-code',
      options: {},
    })
    await h1.settle()
    const sid = h1.engine.get(heldTask.id).rounds[0]!.sessionId!
    h1.engine.turnEnded(sid, { byUser: false, cancelled: true, cancelledByUser: true })
    await h1.settle()
    expect(h1.engine.get(heldTask.id).rounds[0]).toMatchObject({
      state: 'working',
      stuck: null,
      heldByUser: 'stopped',
    })

    // Even if the step session is ready/closed with an older failed turn, reconcile keeps it held.
    const idleSummary: SessionSummary = {
      ...h1.summaries.get(sid)!,
      status: 'closed',
      lastTurn: { reason: 'failed', endedAt: 3_000, error: 'Old transient error' },
    }
    h1.summaries.set(sid, idleSummary)
    h1.setNow(10_000)
    await h1.engine.reconcileAbandonedRounds()
    expect(h1.engine.get(heldTask.id).rounds[0]).toMatchObject({
      state: 'working',
      stuck: null,
      heldByUser: 'stopped',
    })

    // Reboot with the held round persisted: stays held and receives no resume prompt.
    const persisted = h1.store.get(heldTask.id)!
    const wtPath = persisted.lanes[0]!.worktree!.path
    h1.engine.close()

    const h2 = await createEngineHarness({
      now: () => 20_000,
      storeInitial: [persisted],
      liveSessions: new Set([sid]),
      summaries: new Map([[sid, idleSummary]]),
      existingWorktrees: new Set([wtPath]),
    })
    await h2.settle()
    expect(h2.sent).toEqual([])
    const afterBoot = h2.engine.get(heldTask.id)
    expect(afterBoot.running).toBe(false)
    expect(afterBoot.needsYou).toBe(false)
    expect(afterBoot.rounds[0]).toMatchObject({
      state: 'working',
      stuck: null,
      heldByUser: 'stopped',
    })

    // Fatal disappearance (archived session) still reconciles to session_gone.
    h2.summaries.set(sid, { ...idleSummary, archivedAt: 21_000 })
    h2.setNow(22_000)
    await h2.engine.reconcileAbandonedRounds()
    expect(h2.engine.get(heldTask.id).rounds[0]).toMatchObject({
      state: 'stuck',
      stuck: { reason: 'session_gone' },
    })
  })

  it('does not re-stick a just-retried round whose session summary still holds the prior failed turn', async () => {
    const h = await createEngineHarness()
    const task = await h.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'Retry reconcile test',
      agentId: 'claude-code',
      options: {},
    })
    await h.settle()
    const sid = h.engine.get(task.id).rounds[0]!.sessionId!
    const originalStartedAt = h.engine.get(task.id).rounds[0]!.startedAt

    // Turn fails at t=3_000 and reconcile sticks the round.
    h.summaries.set(sid, {
      ...h.summaries.get(sid)!,
      status: 'ready',
      updatedAt: 3_000,
      lastTurn: { reason: 'failed', endedAt: 3_000, error: 'Transient 502' },
    })
    h.setNow(4_000)
    await h.engine.reconcileAbandonedRounds()
    expect(h.engine.get(task.id).rounds[0]).toMatchObject({
      state: 'stuck',
      stuck: { reason: 'no_report', detail: 'Transient 502' },
    })

    // User clicks Retry at t=5_000; before the async prompt flips session status to 'running',
    // summary still carries status='ready' (or 'failed') and the old lastTurn.endedAt=3_000.
    h.setNow(5_000)
    await h.engine.retry(task.id, 'build', null)
    await h.engine.reconcileAbandonedRounds()
    expect(h.engine.get(task.id).rounds[0]).toMatchObject({
      state: 'working',
      stuck: null,
      startedAt: originalStartedAt,
    })

    // Even when status was still 'failed' from the prior turn, reconcile must not re-stick it.
    h.summaries.set(sid, {
      ...h.summaries.get(sid)!,
      status: 'failed',
      updatedAt: 3_000,
      lastTurn: { reason: 'failed', endedAt: 3_000, error: 'Transient 502' },
    })
    h.setNow(5_500)
    await h.engine.reconcileAbandonedRounds()
    expect(h.engine.get(task.id).rounds[0]).toMatchObject({
      state: 'working',
      stuck: null,
      startedAt: originalStartedAt,
    })

    // A genuinely new failure after retry (endedAt > resumedAt) IS still caught.
    h.summaries.set(sid, {
      ...h.summaries.get(sid)!,
      status: 'closed',
      updatedAt: 6_500,
      lastTurn: { reason: 'failed', endedAt: 6_500, error: 'Second failure' },
    })
    h.setNow(7_000)
    await h.engine.reconcileAbandonedRounds()
    expect(h.engine.get(task.id).rounds[0]).toMatchObject({
      state: 'stuck',
      stuck: { reason: 'no_report', detail: 'Second failure' },
    })
  })

  it('checks live session state under lock so a resumed session is not killed', async () => {
    const h = await createEngineHarness()
    const task = await h.engine.start({
      workflowId: 'ship-fix',
      projectPath: '/repo',
      text: 'TOCTOU reconcile test',
      agentId: 'claude-code',
      options: {},
    })
    await h.settle()
    const sid = h.engine.get(task.id).rounds[0]!.sessionId!

    // A stale summary looks failed before acquiring the lock.
    h.summaries.set(sid, {
      ...h.summaries.get(sid)!,
      status: 'closed',
      updatedAt: 3_000,
      lastTurn: { reason: 'failed', endedAt: 3_000, error: 'Old failure' },
    })

    // The session recovers before the engine gets the lock.
    const liveTask = (h.engine as unknown as { tasks: Map<string, TaskRecord> }).tasks.get(task.id)!
    const stuckEvents: string[] = []
    const save = vi.fn()
    const pump = vi.fn()
    await new AbandonedRoundChecks().reconcile({
      signal: new AbortController().signal,
      tasks: new Map([[task.id, liveTask]]),
      sessions: {
        has: (id) => h.summaries.has(id),
        summary: (id) => h.summaries.get(id) ?? null,
      },
      worktrees: {
        folderExists: async (wt) => h.existingWorktrees.has(wt.path),
      },
      host: {
        bySession: new Map([[sid, { taskId: task.id, roundId: liveTask.rounds[0]!.id }]]),
        clearRoundTracking: () => {},
        stick: (round, reason, detail) => {
          stuckEvents.push(`${reason}:${detail ?? ''}`)
          round.state = 'stuck'
          round.stuck = { reason, detail }
          round.endedAt = 4_500
        },
        now: () => 4_500,
      },
      locked: async (fn) => {
        // Right before acquiring engine.locked(), the session becomes active again.
        h.summaries.set(sid, {
          ...h.summaries.get(sid)!,
          status: 'running',
          updatedAt: 4_000,
        })
        return fn()
      },
      save,
      pump,
      warn: vi.fn(),
    })
    await h.settle()
    expect(save).not.toHaveBeenCalled()
    expect(pump).not.toHaveBeenCalled()
    expect(stuckEvents).toEqual([])
    expect(liveTask.rounds[0]).toMatchObject({
      state: 'working',
      stuck: null,
      endedAt: null,
    })
  })
})
