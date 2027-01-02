import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentStatus, PlanLimit, SessionSummary } from '@shared/agent-host'
import {
  grantLevelOfScope,
  grantLevelOfWorkflowPermission,
  minGrantLevel,
  remoteBotPermissionMode,
  requestedModeGrantLevel,
} from '@shared/bot-grants'
import type { BotGrantLevel, BotRemoteCall } from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { HOST_REQUEST_LIMITS } from '@shared/host-request-limits'
import { encodeProviderModelChoice } from '@shared/agent-providers'
import type { NotificationTemplates } from '@shared/message-templates'
import type { HostSyncRoutineItem } from '@shared/config-sync-bridge'
import type { LimitView } from '@shared/plan-limits'
import type { Platform } from '@shared/platform'
import type { ConfigOption } from '@shared/thread'
import {
  FAILED_RUN_STATUSES,
  RECENT_RUNS,
  runDigest,
  WORKING_RUNS,
  type Routine,
  type RoutineHold,
  type RoutineRun,
  type RoutineView,
} from '@shared/routines'
import { nextRuns, validateSchedule } from '@shared/schedule'
import type { AgentManager } from '../agents'
import { BotManager, type BotSessionBridge } from '../bots/manager'
import { BotStorage } from '../bots/storage'
import type { AgentConnection } from '../connection'
import { Diagnostics } from '../diagnostics'
import { setLocale } from '../i18n'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import { trustedBotWorkSource } from '../sessions/native-caller'
import { RunRemovals } from '../sessions/run-removals'
import {
  returnedFile,
  routinesFile,
  sessionsFile,
  type JsonFile,
  type RoutinesFile,
  type SessionRecord,
} from '../storage'
import type { ThreadStore } from '../threads/store'
import type { RoutineCallName, RoutineCalls, RoutineRunStats } from './calls'
import type { RoutineSessionHooksRef, RoutineSessions, RunTurnResult } from './hooks'
import { runViewed } from '../host/routine-sessions'
import { RoutinesManager, type RoutineBotBridge } from './manager'
import { runWithBotStartLock } from './time-limit'
import { DELETE_ROUTINE, RUN_ROUTINE, routineActions, RoutineTools, UPDATE_ROUTINE } from './tools'

const ID = 'r-0123456789ab'
const NOW = Date.UTC(2026, 10, 25, 12)

const ROUTINE: Routine = {
  id: ID,
  name: 'Weekly check',
  prompt: 'Check the dependencies',
  agentId: 'claude-code',
  projectPath: '/p',
  options: [],
  trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
  scope: { level: 'read', web: false },
  timeLimitMinutes: 60,
  keptRunSessions: 100,
  enabled: true,
  createdAt: NOW,
  updatedAt: NOW,
  checkedThrough: NOW,
}

const ENDED: RunTurnResult = {
  stopReason: 'end_turn',
  error: null,
  output: 'Done',
  usage: null,
  changedFiles: [],
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
}

const ACTIVE = new Set<RoutineRun['status']>(['queued', 'starting', 'running', 'waiting'])

/** The thread worker's run records, whose calls a test can hold until it releases them. */
class FakeRuns {
  readonly runs = new Map<string, RoutineRun>()
  private readonly gates = new Map<RoutineCallName, Promise<void>>()
  private readonly waits = new Map<RoutineCallName, number>()
  /** What the next call of fails, as with a damaged database. */
  failNext: RoutineCallName | null = null

  hold(name: RoutineCallName): () => void {
    const gate = deferred()
    this.gates.set(name, gate.promise)
    return () => {
      this.gates.delete(name)
      gate.resolve()
    }
  }

  waiting(name: RoutineCallName): number {
    return this.waits.get(name) ?? 0
  }

  async routine<K extends RoutineCallName>(
    name: K,
    params: RoutineCalls[K]['params'],
  ): Promise<RoutineCalls[K]['result']> {
    const gate = this.gates.get(name)
    if (gate) {
      this.waits.set(name, this.waiting(name) + 1)
      await gate
      this.waits.set(name, this.waiting(name) - 1)
    } else {
      await Promise.resolve()
    }
    if (this.failNext === name) {
      this.failNext = null
      throw new Error('database disk image is malformed')
    }
    return this.answer(name, params) as RoutineCalls[K]['result']
  }

  private answer(name: RoutineCallName, params: unknown): unknown {
    const of = (routineId: string): RoutineRun[] =>
      [...this.runs.values()].filter((run) => run.routineId === routineId)
    switch (name) {
      case 'put': {
        const { run } = params as RoutineCalls['put']['params']
        this.runs.set(run.id, { ...run })
        return { seq: this.runs.size }
      }
      case 'page': {
        const { routineId } = params as RoutineCalls['page']['params']
        return { runs: of(routineId).reverse(), older: null }
      }
      case 'stats': {
        const runs = of((params as RoutineCalls['stats']['params']).routineId)
        const stats: RoutineRunStats = {
          runs: runs.length,
          sessions: runs.filter((run) => run.sessionId !== null).length,
          unseenFailed: runs.filter((run) => !run.seen && FAILED_RUN_STATUSES.includes(run.status))
            .length,
          unseenEnded: runs.filter((run) => !run.seen && !ACTIVE.has(run.status)).length,
          last: runs.at(-1) ?? null,
          active: runs.find((run) => ACTIVE.has(run.status)) ?? null,
          recent: runs.slice(-RECENT_RUNS).reverse().map(runDigest),
        }
        return stats
      }
      case 'clearSession': {
        const { sessionId } = params as RoutineCalls['clearSession']['params']
        const cleared: RoutineRun[] = []
        for (const run of this.runs.values()) {
          if (run.sessionId !== sessionId) continue
          run.sessionId = null
          cleared.push({ ...run })
        }
        return cleared
      }
      case 'remove': {
        const { routineId } = params as RoutineCalls['remove']['params']
        for (const run of of(routineId)) this.runs.delete(run.id)
        return null
      }
      case 'active':
        return []
      case 'beyond': {
        const { routineId, keep } = params as RoutineCalls['beyond']['params']
        const kept = of(routineId).flatMap((run) =>
          run.sessionId === null ? [] : [{ runId: run.id, sessionId: run.sessionId }],
        )
        return kept.slice(0, Math.max(0, kept.length - keep))
      }
      case 'markSeen': {
        const { routineId, sessionId, unopened } = params as RoutineCalls['markSeen']['params']
        const marked = of(routineId).filter(
          (run) =>
            (!run.seen || (run.unopened && !unopened)) &&
            !ACTIVE.has(run.status) &&
            (sessionId === undefined || run.sessionId === sessionId),
        )
        for (const run of marked) {
          run.seen = true
          if (unopened) run.unopened = true
          else delete run.unopened
        }
        return marked.map((run) => ({ ...run }))
      }
      case 'deliver': {
        const { runId, delivery } = params as RoutineCalls['deliver']['params']
        const run = this.runs.get(runId)
        if (run) this.runs.set(runId, { ...run, delivery })
        return run ? { ...run, delivery } : null
      }
    }
  }
}

function setup(overrides?: {
  file?: JsonFile<RoutinesFile>
  threads?: ThreadStore | null
  /** The sessions there are, as another manager left them. */
  live?: Set<string>
  initialRoutines?: Routine[]
  now?: number
  timeZone?: () => string
  bots?: RoutineBotBridge
  platform?: Platform
  timings?: { minuteMs: number }
  limits?: () => readonly PlanLimit[]
  limitView?: () => LimitView
  pausePercent?: () => number
  modelOption?: (agentId: string) => ConfigOption | undefined
  isOfficialDisabled?: (agentId: string) => boolean
  readLimits?: (agentId: string) => Promise<void>
  onCancel?: (sessionId: string, manager: RoutinesManager) => Promise<void> | void
  inFront?: (sessionId: string) => boolean
  onDeleteSession?: (sessionId: string) => Promise<void> | void
  /** Called once a run's session is there, before its start is over. */
  onCreated?: (sessionId: string) => Promise<void> | void
  onStop?: (sessionId: string) => Promise<void> | void
  /** Whether the list of sessions can be written. */
  flushSessions?: () => boolean
  summaryOf?: (sessionId: string) => SessionSummary | null
  mayBeDamaged?: (sessionId: string) => boolean
  sessionSummary?: (
    params: Parameters<RoutineSessions['createRun']>[0],
    id: string,
  ) => SessionSummary
}) {
  const store = new FakeRuns()
  const saved: RoutinesFile[] = []
  const file =
    overrides?.file ??
    ({
      status: 'ok',
      backupPath: null,
      load: async () => ({
        version: 1,
        routines: (overrides?.initialRoutines ?? [ROUTINE]).map((routine) => ({ ...routine })),
      }),
      save: (data: RoutinesFile) => saved.push(structuredClone(data)),
      flush: async () => {},
      flushWritten: async () => true,
    } as unknown as JsonFile<RoutinesFile>)
  // What a client shows, fed by the events alone.
  const shown = new Map<string, RoutineView>()
  const events: string[] = []
  const runEvents: RoutineRun[] = []
  const attention: string[] = []
  const said: { title: string; body: string; full: string | undefined }[] = []
  const paused: (NotificationTemplates & { agentId: string; title: string; body: string })[] = []
  const live = overrides?.live ?? new Set<string>()
  const held = new Set<string>()
  let sessionCount = live.size
  let project: Promise<void> = Promise.resolve()
  let creating: Promise<void> = Promise.resolve()
  let now = overrides?.now ?? NOW
  let timer: (() => void) | null = null
  let timerDelay: number | null = null
  const createdRuns: Parameters<RoutineSessions['createRun']>[0][] = []
  const cancelledSessions: string[] = []
  const addNotice = vi.fn()
  const deletedSessions: string[] = []
  const stoppedSessions: string[] = []
  const keptSessions = new Map<string, string>()
  /** Why a session stays: known at once, or only after a look at its messages and worktree. */
  const holds = new Map<string, string>()
  const settledHolds = new Map<string, string>()
  /** Sessions whose entry in the list did not read. */
  const unreadable = new Set<string>()
  const sessions: RoutineSessions = {
    addNotice,
    // A session starts after its folder is resolved, as the sessions manager starts one.
    createRun: async (params) => {
      createdRuns.push(params)
      await creating
      const id = `s-${++sessionCount}`
      live.add(id)
      manager.hooks.sessionCreated(id, params.routine)
      await overrides?.onCreated?.(id)
      return overrides?.sessionSummary
        ? overrides.sessionSummary(params, id)
        : ({ id, branch: null } as SessionSummary)
    },
    cancel: async (sessionId) => {
      cancelledSessions.push(sessionId)
      await overrides?.onCancel?.(sessionId, manager)
    },
    // A deleted session leaves the index before the delete settles.
    delete: async (sessionId) => {
      deletedSessions.push(sessionId)
      if (overrides?.onDeleteSession) {
        await overrides.onDeleteSession(sessionId)
        return
      }
      live.delete(sessionId)
      manager.hooks.sessionGone(sessionId)
    },
    stop: async (sessionId) => {
      stoppedSessions.push(sessionId)
      await overrides?.onStop?.(sessionId)
    },
    mustStay: async (sessionId) => held.has(sessionId),
    keep: async (sessionId, name) => {
      keptSessions.set(sessionId, name)
      live.delete(sessionId)
    },
    flush: async () => overrides?.flushSessions?.() ?? true,
    has: (sessionId) => live.has(sessionId),
    mayBeDamaged: (sessionId) => overrides?.mayBeDamaged?.(sessionId) ?? false,
    runHold: (sessionId) => holds.get(sessionId) ?? null,
    settledRunHold: async (sessionId) =>
      holds.get(sessionId) ?? settledHolds.get(sessionId) ?? null,
    isUnreadable: (sessionId) => unreadable.has(sessionId),
    inFront: (sessionId) => overrides?.inFront?.(sessionId) ?? false,
    summary: (sessionId) => overrides?.summaryOf?.(sessionId) ?? null,
  }
  const manager: RoutinesManager = new RoutinesManager({
    userDataPath: '/data',
    file,
    threads:
      overrides && 'threads' in overrides
        ? (overrides.threads ?? null)
        : (store as unknown as ThreadStore),
    sessions,
    agents: {
      limits: () => overrides?.limits?.() ?? [],
      modelOption: (agentId) => overrides?.modelOption?.(agentId),
      readLimits: async (agentId) => {
        await overrides?.readLimits?.(agentId)
      },
      name: () => 'Claude Code',
      ...(overrides?.isOfficialDisabled
        ? { isOfficialDisabled: overrides.isOfficialDisabled }
        : {}),
    },
    ...(overrides?.bots ? { bots: overrides.bots } : {}),
    ...(overrides?.platform ? { platform: overrides.platform } : {}),
    ...(overrides?.timeZone ? { timeZone: overrides.timeZone } : {}),
    ...(overrides?.timings ? { timings: overrides.timings } : {}),
    ...(overrides?.limitView ? { limitView: overrides.limitView } : {}),
    ...(overrides?.pausePercent ? { pausePercent: overrides.pausePercent } : {}),
    log: () => {},
    events: {
      changed: (view) => {
        events.push(`changed ${view.id}`)
        shown.set(view.id, view)
      },
      removed: (routineId) => {
        events.push(`removed ${routineId}`)
        shown.delete(routineId)
      },
      run: (run) => runEvents.push(run),
      working: () => {},
      attention: (kind, sessionId, title, body, full) => {
        attention.push(`${kind} ${sessionId}`)
        said.push({ title, body, full })
      },
      paused: (agentId, title, body, templates) =>
        paused.push({ agentId, title, body, ...templates }),
    },
    resolveProject: async (folder) => {
      await project
      return folder
    },
    clock: {
      now: () => now,
      setTimeout: (callback, ms) => {
        timer = callback
        timerDelay = ms
        return 1
      },
      clearTimeout: () => {
        timer = null
      },
    },
  })
  const holdProject = (): (() => void) => {
    const gate = deferred()
    project = gate.promise
    return gate.resolve
  }
  /** Holds the next sessions' start until it is released or fails. */
  const holdCreate = (): { release: () => void; fail: (error: Error) => void } => {
    let release!: () => void
    let fail!: (error: Error) => void
    creating = new Promise<void>((resolve, reject) => {
      release = resolve
      fail = reject
    })
    return { release, fail }
  }
  /** Moves the clock to `at` and fires the scheduler's timer. */
  const advance = (at: number): void => {
    now = at
    const fire = timer
    timer = null
    fire?.()
  }
  /** 仅推进逻辑时钟，不触发调度器定时回调，用于校验超时墙钟计算。 */
  const setNow = (at: number): void => {
    now = at
  }
  /** Starts a run and its first turn; resolves with its session. */
  const running = async (): Promise<string> => {
    await manager.load()
    await manager.runNow(ID)
    await settle()
    const sessionId = [...live][0]!
    manager.hooks.turnStarted(sessionId)
    await settle()
    expect(shown.get(ID)?.activeRun?.status).toBe('running')
    return sessionId
  }
  return {
    manager,
    sessions,
    store,
    saved,
    shown,
    events,
    runEvents,
    paused,
    attention,
    said,
    live,
    held,
    createdRuns,
    cancelledSessions,
    addNotice,
    deletedSessions,
    stoppedSessions,
    keptSessions,
    holds,
    settledHolds,
    unreadable,
    holdProject,
    holdCreate,
    advance,
    setNow,
    timerDelay: () => timerDelay,
    running,
  }
}

describe('Routine confirmation cards', () => {
  async function openCard(tool: string, input: object, initial = ROUTINE, withRun = false) {
    const h = setup({ initialRoutines: [initial] })
    await h.manager.load()
    if (withRun) await h.running()
    const answer = deferred()
    const ask = vi.fn(() => ({
      entryId: 'card',
      answer: answer.promise.then(() => ({ decision: 'confirm' as const })),
    }))
    const settled = vi.fn()
    const tools = new RoutineTools({
      ...routineActions(() => h.manager, vi.fn()),
      agents: () => [],
      agentOptions: () => null,
      readOptions: async () => {},
      sessionAgent: () => ROUTINE.agentId,
      sessionProject: () => ROUTINE.projectPath,
      project: async (value) => value,
      ask,
      settle: settled,
    })
    const caller = { sessionId: 'chat', project: '/p' }
    const pending = tools.call(caller, tool, { routine: ID, ...input })
    await settle()
    expect(ask).toHaveBeenCalledTimes(1)
    const confirm = async () => {
      answer.resolve()
      const result = await pending
      expect(ask).toHaveBeenCalledTimes(1)
      return result
    }
    return { ...h, confirm, settled }
  }

  it.each([
    ['run', RUN_ROUTINE, {}],
    ['disable', UPDATE_ROUTINE, { enabled: false }],
    ['enable', UPDATE_ROUTINE, { enabled: true }],
    ['delete', DELETE_ROUTINE, {}],
    ['rename', UPDATE_ROUTINE, { name: 'Nightly check' }],
  ] as const)('refuses to %s a routine edited after asking', async (action, tool, input) => {
    const h = await openCard(tool, input, { ...ROUTINE, enabled: action !== 'enable' })
    const revised = await h.manager.update(ID, {
      projectPath: '/b',
      prompt: 'Check project B',
      scope: { level: 'edit', web: false },
    })
    expect((await h.confirm()).isError).toBe(true)
    expect(h.settled).toHaveBeenCalledWith(
      'chat',
      'card',
      expect.objectContaining({ kind: 'failed' }),
    )
    expect((await h.manager.list()).routines).toEqual([revised])
    expect(h.store.runs.size).toBe(0)
    expect(h.createdRuns).toHaveLength(0)
  })

  it('checks the routine again after resolving the confirmed project', async () => {
    const h = await openCard(UPDATE_ROUTINE, { project: '/q' })
    const release = h.holdProject()
    const updating = h.confirm()
    await settle()
    const revised = await h.manager.update(ID, { prompt: 'Revised check' })
    release()
    expect((await updating).isError).toBe(true)
    expect((await h.manager.list()).routines).toEqual([revised])
  })

  it('checks a model provider change even if the options are empty', async () => {
    const h = await openCard(
      RUN_ROUTINE,
      {},
      {
        ...ROUTINE,
        prompt: encodeProviderModelChoice('original', 'model'),
      },
    )
    await h.manager.moveProvider({ fromId: 'original', toId: 'updated' })
    expect(h.shown.get(ID)?.prompt).toBe(encodeProviderModelChoice('updated', 'model'))
    expect((await h.confirm()).isError).toBe(true)
    expect(h.createdRuns).toHaveLength(0)
  })

  it('keeps a session created and finished during the last deletion check', async () => {
    const h = await openCard(DELETE_ROUTINE, {})
    const read = h.manager.sessionsForDelete.bind(h.manager)
    h.manager.sessionsForDelete = async (id) => {
      const sessions = await read(id)
      const fresh = await h.running()
      h.manager.hooks.turnEnded(fresh, ENDED)
      await settle()
      return sessions
    }
    expect((await h.confirm()).isError).toBe(true)
    expect(h.deletedSessions).toEqual([])
    expect(h.live.has('s-1')).toBe(true)
  })

  it('does not start a revised routine when a confirmed run leaves the queue', async () => {
    const h = await openCard(RUN_ROUTINE, {})
    for (let i = 0; i < WORKING_RUNS; i++) {
      const busy = await h.manager.create(ROUTINE)
      await h.manager.runNow(busy.id)
    }
    await settle()
    expect(h.createdRuns).toHaveLength(WORKING_RUNS)
    expect((await h.confirm()).isError).toBeUndefined()
    await settle()
    expect(h.shown.get(ID)?.activeRun?.status).toBe('queued')
    await h.manager.update(ID, { prompt: 'Revised check', scope: { level: 'edit', web: false } })
    h.manager.hooks.turnEnded('s-1', ENDED)
    await settle()
    expect(h.createdRuns).toHaveLength(WORKING_RUNS)
    expect(h.shown.get(ID)?.activeRun).toBeNull()
  })

  it('keeps an edit valid when a one-time routine turns itself off after running', async () => {
    const h = await openCard(
      UPDATE_ROUTINE,
      { name: 'One check' },
      {
        ...ROUTINE,
        trigger: {
          kind: 'schedule',
          schedule: { kind: 'once', at: '2026-11-25T12:01', timeZone: 'UTC' },
        },
      },
    )
    h.manager.start()
    h.advance(NOW + 60_000)
    await settle()
    h.manager.hooks.turnEnded('s-1', ENDED)
    await settle()
    expect(h.shown.get(ID)?.state).toBe('done')
    expect((await h.confirm()).isError).toBeUndefined()
    expect(h.shown.get(ID)).toMatchObject({ enabled: false, name: 'One check' })
  })

  it.each([false, true])('checks the sessions to delete (replaced: %s)', async (replace) => {
    const h = await openCard(DELETE_ROUTINE, {}, ROUTINE, true)
    h.manager.hooks.turnEnded('s-1', ENDED)
    await settle()
    if (replace) {
      await h.sessions.delete('s-1')
      await h.manager.runNow(ID)
      await settle()
    }
    expect((await h.manager.list()).routines[0]?.sessions).toBe(1)
    const result = await h.confirm()
    if (replace) {
      expect(result.isError).toBe(true)
      expect(h.live.has('s-2')).toBe(true)
    } else {
      expect(result.isError).toBeUndefined()
      expect(h.deletedSessions).toEqual(['s-1'])
    }
  })

  it.each([
    ['keeps an edit valid', UPDATE_ROUTINE, { name: 'Nightly check' }],
    ['requires a new deletion confirmation', DELETE_ROUTINE, {}],
  ] as const)('%s when a scheduled run adds a session', async (_label, tool, input) => {
    const h = await openCard(tool, input)
    h.manager.start()
    const dueAt = nextRuns(ROUTINE.trigger.schedule, NOW, { count: 1 })[0]!.at
    h.advance(dueAt)
    await settle()
    h.manager.hooks.turnStarted('s-1')
    h.manager.hooks.turnEnded('s-1', ENDED)
    await settle()
    const [current] = (await h.manager.list()).routines
    expect(current).toMatchObject({ lastRun: { status: 'succeeded' }, sessions: 1 })
    expect(current?.nextRunAt).toBeGreaterThan(dueAt)
    const result = await h.confirm()
    if (tool === DELETE_ROUTINE) {
      expect(result.isError).toBe(true)
      expect(h.deletedSessions).toEqual([])
      expect((await h.manager.list()).routines).toEqual([current])
    } else {
      expect(result.isError).toBeUndefined()
      expect(h.shown.get(ID)?.name).toBe('Nightly check')
    }
  })
})

function expectRoutineDispatch(remote: readonly BotRemoteCall[], expected: BotGrantLevel): void {
  const calls = remote.filter((item) => item.kind === 'dispatch_session')
  expect(calls).toHaveLength(1)
  const [call] = calls
  const { scope, mode } = {
    full: { scope: 'commands', mode: 'full-access' },
    commands: { scope: 'commands', mode: 'auto' },
    write: { scope: 'edit', mode: 'accept-edits' },
    read: { scope: 'read', mode: undefined },
  }[expected]
  expect(call.bot.sourceKind).toBe('routine')
  expect(call.permissionMode).toBe(mode)
  expect(call.scope.level).toBe(scope)

  // Check what the receiving host can actually run, including the scope-only read case.
  const source = trustedBotWorkSource(call.bot.sourceKind, call.from)
  expect(source).toBe('routine')
  const requested = requestedModeGrantLevel(call.agentId, call.mode)
  const tier = remoteBotPermissionMode(source, call.scope, call.permissionMode, requested)
  expect(tier).toBe(mode ?? null)
  const level = tier ? grantLevelOfWorkflowPermission(tier) : grantLevelOfScope(call.scope.level)
  expect(minGrantLevel(level, requested)).toBe(expected)
}

describe('RoutinesManager', () => {
  describe.each(['schedule', 'manual'] as const)('Bot routine via %s', (trigger) => {
    it.each([
      ['opt-in', 'commands', true, 'full', 'full', false],
      ['lower grant', 'commands', true, 'write', 'write', false],
      ['read grant', 'commands', true, 'read', 'read', false],
      ['commands grant', 'commands', true, 'commands', 'commands', false],
      ['no opt-in', 'commands', false, 'full', 'commands', false],
      ['legacy preset only', 'commands', undefined, 'full', 'commands', false],
      ['read-only scope', 'read', true, 'full', 'read', false],
      ['edit scope', 'edit', true, 'full', 'write', false],
      ['revoked grant', 'commands', true, 'full', null, false],
      ['opt-out during run', 'commands', true, 'full', 'commands', false],
      ['late opt-in', 'commands', false, 'full', 'commands', false],
      ['changed Bot', 'commands', true, 'full', 'commands', false],
      ['disabled during run', 'commands', true, 'full', 'commands', false],
      ['queued then downgraded', 'commands', true, 'full', 'commands', false],
      ['offline then deleted', 'commands', true, 'full', 'commands', false],
      ['retry without subsessions', 'commands', true, 'full', 'commands', false],
      ['retry after rebind', 'commands', true, 'full', 'commands', false],
      ['retry still allowed', 'commands', true, 'full', 'full', false],
      ['finished run', 'commands', true, 'full', 'commands', false],
      ['direct project', 'commands', true, 'full', 'full', true],
      ['direct project retry', 'commands', true, 'full', 'full', true],
      ['direct project retry after downgrade', 'commands', true, 'full', 'full', true],
      ['direct project without opt-in', 'commands', false, 'full', 'commands', true],
      ['direct project legacy preset only', 'commands', undefined, 'full', 'commands', true],
      ['direct project with lower grant', 'commands', true, 'commands', 'commands', true],
      ...(['downgrade', 'revocation', 'disable', 'delete', 'sync'] as const).flatMap((action) =>
        [true, false].map(
          (direct) =>
            [
              `stop on ${action} in ${direct ? 'project' : 'workspace'}`,
              'commands',
              true,
              'full',
              'full',
              direct,
            ] as const,
        ),
      ),
      ['stop on restart in workspace', 'commands', true, 'full', 'full', false],
      ['stop on restart in project', 'commands', true, 'full', 'full', true],
      ['stop on reconnect', 'commands', true, 'full', 'full', false],
      ['stop on launch', 'commands', true, 'full', 'full', false],
      ['stop on revocation during remote role lookup', 'commands', true, 'full', 'full', false],
      ['stop on failure in project', 'commands', true, 'full', 'full', true],
      ['stop on failure in workspace', 'commands', true, 'full', 'full', false],
    ] as const)(
      'caps project work with %s',
      async (scenario, level, optIn, grant, expected, directProject) => {
        const dir = await mkdtemp(path.join(os.tmpdir(), 'routine-access-'))
        const createWorkSession = vi.fn(async () => ({ sessionId: 'local', branch: null }))
        const remote: BotRemoteCall[] = []
        const stopSession = vi.fn(async () => {})
        const cancelSession = vi.fn(async () => {})
        const addNotice = vi.fn()
        let online = true
        let maxConcurrent = 6
        const createBots = (): BotManager =>
          new BotManager({
            userDataPath: dir,
            homeDir: dir,
            platform: 'darwin',
            hostName: () => 'Home',
            allowsFullRoutineDispatch: (sessionId, botId): boolean =>
              h.manager.allowsFullBotDispatch(sessionId, botId),
            allowsFullRoutineWork: (id, botId, child): boolean =>
              h.manager.allowsFullBotWork(id, botId, child),
            settings: () =>
              ({
                ...DEFAULT_SETTINGS,
                bots: { maxConcurrent, allowAgentHandoff: true },
              }) as unknown as HostSettings,
            projects: () => [{ path: '/p', name: 'project', missing: false, lastOpenedAt: 1 }],
            agents: () => [
              {
                id: 'claude-code',
                name: 'Claude Code',
                state: 'ready',
                limits: [],
                signIn: 'signed-in',
                kettuServer: { runs: true, active: true },
                capabilities: { mcpHttp: true },
              } as unknown as AgentStatus,
            ],
            sessions: {
              createMainSession: async () => ({ sessionId: 'main' }),
              createWorkSession,
              stopSession,
              cancelSession,
              addNotice,
              isSessionRunning: () => false,
              upsertReceiptJob: () => {},
            } as unknown as BotSessionBridge,
            remote: async (call) => {
              if (call.kind === 'list_targets')
                return {
                  ok: true,
                  data: [
                    {
                      hostId: 'remote',
                      name: 'Remote',
                      platform: 'linux',
                      self: false,
                      online,
                      projects: [{ path: '/srv/p', name: 'project' }],
                      agents: [{ id: 'claude-code', name: 'Claude Code', ready: true, mcp: true }],
                      load: null,
                    },
                  ],
                }
              remote.push(call)
              if (call.kind === 'find_request_session') {
                return { ok: true, data: null }
              }
              if (call.kind === 'stop_session' && !online) {
                return { ok: false, code: 'offline', message: 'Offline' }
              }
              return { ok: true, data: { sessionId: 'remote-work', branch: null } }
            },
            emit: () => {},
            log: () => {},
          })
        let bots = createBots()
        const h = setup({
          initialRoutines: [],
          onCancel: (id, manager) => {
            if (scenario === 'stop on failure in project') throw new Error('Cannot stop')
            manager.hooks.turnEnded(id, { ...ENDED, stopReason: 'cancelled' })
          },
          bots: {
            stopRevokedWork: (id, skip) => bots.stopRevokedRoutineWork(id, skip),
            prepareRun: (id, routine) => bots.prepareRoutineRun(id, routine),
            recordRun: (params) => bots.recordRoutineRun(params),
            notifyRunEnded: (id, routine, run) => bots.notifyRoutineRunEnded(id, routine, run),
          },
        })
        try {
          await bots.load()
          const bot = await bots.create({
            name: 'Reviewer',
            handle: 'reviewer',
            agentId: 'claude-code',
            grants: [
              { kind: 'project', hostId: null, path: '/p', level: grant },
              { kind: 'project', hostId: 'remote', path: '/srv/p', level: grant },
            ],
          })
          await h.manager.load()
          h.manager.start()
          const routine = await h.manager.create({
            ...ROUTINE,
            botId: bot.id,
            projectPath: directProject ? '/p' : null,
            allowSubsessions: !directProject,
            trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 5, from: NOW } },
            scope: { level, web: false },
            ...(optIn === undefined
              ? { permissionMode: 'full-access' as const }
              : optIn
                ? { botFullAccess: true }
                : {}),
          })
          if (trigger === 'manual') await h.manager.runNow(routine.id)
          else h.advance(NOW + 5 * 60_000)
          if (scenario.startsWith('stop on ')) {
            await vi.waitFor(() => expect(h.runEvents.at(-1)?.status).toBe('running'), {
              timeout: 5000,
            })
            const action = scenario.split(' ')[2]
            const dispatch = {
              botId: bot.id,
              parentSessionId: 's-1',
              targetHostId: null,
              projectPath: '/p',
              title: 'Review',
              prompt: 'Review the changes',
            }
            const notice = {
              severity: 'warning',
              title: 'Full access was revoked. This run has stopped.',
            }
            if (directProject) {
              expect(h.createdRuns[0]?.permissionMode).toBe('full-access')
            } else {
              if (scenario === 'stop on revocation during remote role lookup') {
                const statRole = BotStorage.prototype.statRole
                const lookup = vi
                  .spyOn(BotStorage.prototype, 'statRole')
                  .mockImplementationOnce(async function (this: BotStorage, id) {
                    await h.manager.update(routine.id, { botFullAccess: false })
                    return statRole.call(this, id)
                  })
                try {
                  const cancelled = await bots.dispatch({
                    ...dispatch,
                    targetHostId: 'remote',
                    projectPath: '/srv/p',
                  })
                  expect(lookup).toHaveBeenCalledWith(bot.id)
                  expect(remote.map((call) => call.kind)).toEqual([])
                  const summary = 'Full access was revoked. No work was sent to the other computer.'
                  expect(cancelled).toMatchObject({ status: 'cancelled', sessionId: null, summary })
                  expect(addNotice).toHaveBeenCalledWith('s-1', {
                    severity: 'warning',
                    title: summary,
                  })
                } finally {
                  lookup.mockRestore()
                }
                return
              }
              if (action === 'launch') {
                createWorkSession.mockImplementationOnce(async () => {
                  await h.manager.update(routine.id, { botFullAccess: false })
                  return { sessionId: 'local', branch: null }
                })
                const started = await bots.dispatch(dispatch)
                expect(stopSession).toHaveBeenCalledWith('local')
                expect(started.status).toBe('cancelled')
                return
              }
              expect((await bots.dispatch(dispatch)).level).toBe('full')
              if (action === 'failure') {
                stopSession.mockRejectedValueOnce(new Error('Cannot stop'))
                cancelSession.mockRejectedValueOnce(new Error('Cannot cancel'))
                await h.manager.update(routine.id, { botFullAccess: false })
                expect(cancelSession).toHaveBeenCalledWith('local')
                expect(addNotice).not.toHaveBeenCalled()
                return
              }
              const paired = await bots.dispatch({
                ...dispatch,
                targetHostId: 'remote',
                projectPath: '/srv/p',
              })
              expect(paired.level).toBe('full')
              if (action === 'reconnect') online = false
            }
            if (action === 'restart') {
              await bots.dispose()
              await h.manager.shutdown()
            }
            if (action === 'delete') await h.manager.delete(routine.id)
            else if (action === 'sync') {
              await h.manager.syncUpsertTemplate({
                ...routine,
                kind: 'routine',
                agentId: 'claude-code',
                projectName: null,
                prompt: 'A different task',
              })
            } else if (action === 'disable') await h.manager.update(routine.id, { enabled: false })
            else if (action === 'downgrade')
              await h.manager.update(routine.id, { scope: { level: 'read', web: false } })
            else await h.manager.update(routine.id, { botFullAccess: false })
            if (action === 'restart') {
              bots = createBots()
              await bots.load()
              if (directProject) {
                expect(stopSession).toHaveBeenCalledExactlyOnceWith('s-1')
                expect(addNotice).toHaveBeenCalledWith('s-1', notice)
                expect((await bots.workOf(bot.id))[0]?.status).toBe('cancelled')
                return
              }
            }
            if (directProject) {
              expect(h.cancelledSessions).toEqual(['s-1'])
              if (action === 'failure') {
                expect(h.addNotice).not.toHaveBeenCalled()
                return
              }
              expect(h.addNotice).toHaveBeenCalledWith('s-1', notice)
              expect(stopSession).not.toHaveBeenCalled()
              if (action === 'delete') {
                expect(h.deletedSessions).toEqual(['s-1'])
                expect((await bots.workOf(bot.id))[0]?.status).toBe('cancelled')
              }
            } else {
              if (action === 'reconnect') {
                await bots.dispose()
                bots = createBots()
                remote.length = 0
                await bots.load()
                await vi.waitFor(() =>
                  expect(remote.some((call) => call.kind === 'stop_session')).toBe(true),
                )
                online = true
                remote.length = 0
                await bots.onRemoteEvent({
                  kind: 'host_online',
                  hostId: 'remote',
                  hostName: 'Remote',
                })
              }
              expect(stopSession).toHaveBeenCalledExactlyOnceWith('local')
              expect(addNotice).toHaveBeenCalledWith('local', notice)
              // The workspace session itself now has Full access until the run is revoked.
              expect(h.cancelledSessions).toEqual(action === 'restart' ? [] : ['s-1'])
              await vi.waitFor(() =>
                expect(remote).toContainEqual({
                  kind: 'stop_session',
                  hostId: 'remote',
                  sessionId: 'remote-work',
                  routineAccessRevoked: true,
                }),
              )
              expect(
                (await bots.workOf(bot.id))
                  .filter((request) => request.parentRequestId)
                  .map((r) => r.status),
              ).toEqual(['cancelled', 'cancelled'])
            }
            if (action === 'downgrade' || action === 'revocation') {
              expect(h.runEvents.at(-1)?.status).toBe('cancelled')
              if (trigger === 'manual') await h.manager.runNow(routine.id)
              else h.advance(NOW + 10 * 60_000)
              await vi.waitFor(() => expect(h.createdRuns).toHaveLength(2))
              const nextLevel = action === 'downgrade' ? 'read' : 'commands'
              expect(h.createdRuns[1]?.permissionMode).toBeUndefined()
              expect(h.createdRuns[1]?.scope.level).toBe(nextLevel)
              if (!directProject) {
                await vi.waitFor(() => expect(bots.isFolderWorkSession('s-2')).toBe(true))
                const next = await bots.dispatch({ ...dispatch, parentSessionId: 's-2' })
                expect(next.level).toBe(nextLevel)
              }
            }
            return
          }
          if (directProject) {
            await vi.waitFor(() => expect(h.createdRuns).toHaveLength(1), { timeout: 5000 })
            expect(h.createdRuns[0]?.permissionMode).toBe(
              expected === 'full' ? 'full-access' : undefined,
            )
            expect(h.createdRuns[0]?.routine.trigger).toBe(trigger)
            if (scenario === 'direct project with lower grant') {
              await h.manager.update(routine.id, { botFullAccess: false })
              expect(h.cancelledSessions).toEqual([])
              expect(stopSession).not.toHaveBeenCalled()
            }
            if (scenario.startsWith('direct project retry')) {
              const id = h.createdRuns[0]!.bot!.requestId!
              await vi.waitFor(() => expect(h.runEvents.at(-1)?.status).toBe('running'))
              h.manager.hooks.turnEnded('s-1', { ...ENDED, stopReason: 'cancelled' })
              await settle()
              const downgrade = scenario === 'direct project retry after downgrade'
              if (downgrade) await h.manager.update(routine.id, { botFullAccess: false })
              const retry = await bots.retryPending(id)
              expect(retry).toMatchObject({
                status: 'running',
                level: downgrade ? 'commands' : 'full',
              })
            }
            return
          }
          await vi.waitFor(() => expect(bots.isFolderWorkSession('s-1')).toBe(true), {
            timeout: 5000,
          })
          expect(h.createdRuns[0]?.routine.trigger).toBe(trigger)
          expect(h.createdRuns[0]?.permissionMode).toBe(
            optIn && level === 'commands' ? 'full-access' : undefined,
          )
          expect(h.createdRuns[0]?.scope).toEqual({ level, web: false })
          const dispatch = {
            botId: bot.id,
            parentSessionId: 's-1',
            targetHostId: null,
            projectPath: '/p',
            title: 'Review',
            prompt: 'Review the changes',
          }
          if (scenario === 'opt-out during run' || scenario === 'late opt-in') {
            await h.manager.update(routine.id, { botFullAccess: !optIn })
          }
          if (scenario === 'changed Bot') {
            await h.manager.update(routine.id, { botId: 'another-bot' })
          }
          if (scenario === 'disabled during run') {
            await h.manager.update(routine.id, { enabled: false })
          }
          if (scenario === 'offline then deleted') {
            online = false
            const held = await bots.dispatch({
              ...dispatch,
              targetHostId: 'remote',
              projectPath: '/srv/p',
            })
            expect(held).toMatchObject({ status: 'waiting_host', level: 'full' })
            await h.manager.delete(routine.id)
            online = true
            const retried = await bots.retryPending(held.id)
            expect(retried).toMatchObject({ status: 'running', level: 'commands' })
            expectRoutineDispatch(remote, 'commands')
            return
          }
          if (scenario === 'queued then downgraded' || scenario.startsWith('retry ')) {
            const queued = scenario === 'queued then downgraded'
            if (queued) maxConcurrent = 1
            else createWorkSession.mockRejectedValueOnce(new Error('Failed to start'))
            const held = await bots.dispatch(dispatch)
            expect(held).toMatchObject({ status: queued ? 'queued' : 'failed', level: 'full' })
            if (queued) await h.manager.update(routine.id, { botFullAccess: false })
            if (scenario === 'retry without subsessions') {
              await h.manager.update(routine.id, { allowSubsessions: false })
            }
            if (scenario === 'retry after rebind') {
              await h.manager.update(routine.id, { botId: 'another-bot' })
              await h.manager.update(routine.id, { botFullAccess: true })
            }
            maxConcurrent = 6
            const retried = await bots.retryPending(held.id)
            expect(retried).toMatchObject({ status: 'running', level: expected })
            expect(createWorkSession).toHaveBeenLastCalledWith(
              expect.objectContaining({ level: expected }),
            )
            return
          }
          if (scenario === 'finished run') h.manager.hooks.turnEnded('s-1', ENDED)
          if (expected === null) {
            await bots.update(bot.id, { grants: [] })
            await expect(bots.dispatch(dispatch)).rejects.toMatchObject({ code: 'forbidden' })
            await expect(
              bots.dispatch({ ...dispatch, targetHostId: 'remote', projectPath: '/srv/p' }),
            ).rejects.toMatchObject({ code: 'forbidden' })
            expect(createWorkSession).not.toHaveBeenCalled()
            expect(remote).toHaveLength(0)
            return
          }
          await bots.dispatch(dispatch)
          expect(createWorkSession).toHaveBeenCalledWith(
            expect.objectContaining({
              level: expected,
              bot: expect.objectContaining({ sourceKind: 'routine' }),
            }),
          )
          await bots.dispatch({ ...dispatch, targetHostId: 'remote', projectPath: '/srv/p' })
          expectRoutineDispatch(remote, expected)
          if (scenario === 'lower grant') {
            await h.manager.update(routine.id, { botFullAccess: false })
            expect(stopSession).not.toHaveBeenCalled()
            expect(remote.some((item) => item.kind === 'stop_session')).toBe(false)
          }
        } finally {
          await h.manager.shutdown()
          await bots.dispose()
          await rm(dir, { recursive: true, force: true })
        }
      },
    )
  })

  it('keeps a routine deleted during a run out of the list', async () => {
    const h = setup()
    await h.running()
    const releaseStats = h.store.hold('stats')
    const releaseRemove = h.store.hold('remove')
    // Deleting ends the run, whose view is counted while the delete finishes.
    const deleting = h.manager.delete(ID)
    await vi.waitFor(() => expect(h.store.waiting('remove')).toBe(1), { timeout: 10_000 })
    await settle()
    releaseRemove()
    await deleting
    releaseStats()
    await settle()
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
    expect(h.shown.has(ID)).toBe(false)
  })

  it('drops a view counted while its routine was deleted', async () => {
    const h = setup()
    const sessionId = await h.running()
    const releaseStats = h.store.hold('stats')
    h.manager.hooks.turnEnded(sessionId, ENDED)
    await settle()
    expect(h.store.waiting('stats')).toBe(1)
    await h.manager.delete(ID)
    releaseStats()
    await settle()
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
    expect(h.shown.has(ID)).toBe(false)
  })

  it('keeps a routine turned off while its run ends off', async () => {
    const h = setup()
    const sessionId = await h.running()
    const releasePut = h.store.hold('put')
    h.manager.hooks.turnEnded(sessionId, ENDED)
    await settle()
    expect(h.store.waiting('put')).toBe(1)
    await h.manager.update(ID, { enabled: false })
    releasePut()
    await settle()
    expect(h.shown.get(ID)?.enabled).toBe(false)
    expect(h.shown.get(ID)?.activeRun).toBeNull()
  })

  it('fails an update whose routine was deleted before it applied', async () => {
    const h = setup()
    await h.manager.load()
    const release = h.holdProject()
    const updating = h.manager.update(ID, { projectPath: '/q' })
    await h.manager.delete(ID)
    release()
    await expect(updating).rejects.toMatchObject({ code: 'not_found' })
    expect((await h.manager.list()).routines).toEqual([])
    expect(h.saved.at(-1)?.routines).toEqual([])
    expect(h.shown.has(ID)).toBe(false)
  })

  it('fails an update whose routine was deleted while it was counted', async () => {
    const h = setup()
    await h.manager.load()
    const releaseStats = h.store.hold('stats')
    const updating = h.manager.update(ID, { name: 'Daily check' })
    await settle()
    expect(h.store.waiting('stats')).toBe(1)
    await h.manager.delete(ID)
    releaseStats()
    await expect(updating).rejects.toMatchObject({ code: 'not_found' })
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
    expect(h.shown.has(ID)).toBe(false)
  })

  it('starts no run now for a routine being deleted', async () => {
    const h = setup()
    await h.manager.load()
    const releaseRemove = h.store.hold('remove')
    const deleting = h.manager.delete(ID)
    await vi.waitFor(() => expect(h.store.waiting('remove')).toBe(1), { timeout: 10_000 })
    await expect(h.manager.runNow(ID)).rejects.toMatchObject({ code: 'not_found' })
    releaseRemove()
    await deleting
    await settle()
    expect(h.live.size).toBe(0)
    expect(h.store.runs.size).toBe(0)
    expect(h.attention).toEqual([])
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
  })

  it('starts no scheduled run for a routine being deleted', async () => {
    const h = setup()
    await h.manager.load()
    h.manager.start()
    const releaseRemove = h.store.hold('remove')
    const deleting = h.manager.delete(ID)
    await vi.waitFor(() => expect(h.store.waiting('remove')).toBe(1), { timeout: 10_000 })
    h.advance(nextRuns(ROUTINE.trigger.schedule, NOW, { count: 1 })[0]!.at)
    await settle()
    releaseRemove()
    await deleting
    for (const sessionId of [...h.live]) h.manager.hooks.turnEnded(sessionId, ENDED)
    await settle()
    expect(h.live.size).toBe(0)
    expect(h.store.runs.size).toBe(0)
    expect(h.attention).toEqual([])
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
  })

  it('removes a session that started while its routine was deleted', async () => {
    const h = setup()
    await h.manager.load()
    const create = h.holdCreate()
    await h.manager.runNow(ID)
    await settle()
    const releaseRemove = h.store.hold('remove')
    const deleting = h.manager.delete(ID)
    await vi.waitFor(() => expect(h.store.waiting('remove')).toBe(1), { timeout: 10_000 })
    create.release()
    await settle()
    releaseRemove()
    await deleting
    h.manager.hooks.turnEnded('s-1', ENDED)
    await settle()
    expect(h.live.size).toBe(0)
    expect(h.store.runs.size).toBe(0)
    expect(h.attention).toEqual([])
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
  })

  it('records nothing for a run that ends after its routine went', async () => {
    const h = setup()
    await h.manager.load()
    const create = h.holdCreate()
    await h.manager.runNow(ID)
    await settle()
    await h.manager.delete(ID)
    create.fail(new Error('The agent is not installed'))
    await settle()
    expect(h.store.runs.size).toBe(0)
    expect(h.attention).toEqual([])
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
  })

  it.each([
    ['prompt', { prompt: 'A different task' }],
    ['agent', { agentId: 'codex' as const }],
    ['project', { projectName: 'Project' }],
    ['subsessions', { allowSubsessions: true }],
    ['options', { options: [{ id: 'model', value: 'another-model' }] }],
    ['web', { scope: { level: 'commands' as const, web: true } }],
    ['preset', { permissionMode: 'ask' as const }],
  ])('clears local Bot Full access on a synced %s change', async (_, change) => {
    const scope = { level: 'commands' as const, web: false }
    const routine = { ...ROUTINE, projectPath: null, botId: 'bot-a', botFullAccess: true, scope }
    const { manager } = setup({ initialRoutines: [routine] })
    const template = {
      kind: 'routine' as const,
      id: ID,
      name: 'Updated name',
      prompt: routine.prompt,
      agentId: 'claude-code' as const,
      projectName: null,
      options: [],
      trigger: {
        kind: 'schedule' as const,
        schedule: { kind: 'every' as const, minutes: 30, from: NOW },
      },
      scope,
      timeLimitMinutes: 30 as const,
      keptRunSessions: 25 as const,
      enabled: true,
    }
    await manager.syncUpsertTemplate(template)
    expect((await manager.list()).routines[0]?.botFullAccess).toBe(true)
    await manager.syncUpsertTemplate(
      { ...template, ...change },
      { resolveProjectByName: () => '/p' },
    )
    const updated = (await manager.list()).routines[0]!
    if ('projectName' in change) expect(updated.projectPath).toBe('/p')
    if ('agentId' in change) expect(updated.agentId).toBe('codex')
    if ('allowSubsessions' in change) expect(updated.allowSubsessions).toBe(true)
    expect(updated.botFullAccess).toBeUndefined()
  })

  it.each(['first turn', 'waiting', 'timeout', 'chat change'])(
    'keeps the original Bot and skips a changed result chat during %s',
    async (phase) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const chat = {
          botId: 'bot-a',
          channelKey: 'channel',
          chatId: 'old',
          channelTitle: 'Channel',
          chatTitle: null,
          direct: true,
        }
        const routine: Routine = {
          ...ROUTINE,
          botId: 'bot-a',
          allowSubsessions: true,
          ...(phase === 'timeout' ? {} : { deliverTo: chat }),
        }
        let open = phase === 'waiting'
        const hasOpenChildWork = vi.fn((id: string) => open && id === 'bot-a')
        const settledChildWorkOutcome = vi.fn(() => null)
        const notifyRunEnded = vi.fn(async () => {})
        const deliverResult = vi.fn<NonNullable<RoutineBotBridge['deliverResult']>>()
        const h = setup({
          initialRoutines: [routine],
          timings: { minuteMs: 2 },
          summaryOf: (id) => ({ id, status: 'ready' }) as SessionSummary,
          bots: {
            prepareRun: async (botId, source) => ({
              ok: true,
              scope: source.scope,
              prompt: source.prompt,
              bot: { botId, role: 'work', requestId: source.id, homeHostId: null },
            }),
            recordRun: async () => {},
            hasOpenChildWork,
            settledChildWorkOutcome,
            notifyRunEnded,
            deliverResult,
          },
        })
        const session = await h.running()
        const runId = h.shown.get(ID)!.activeRun!.id
        if (open) h.manager.hooks.turnEnded(session, ENDED)
        const botId = phase === 'chat change' ? 'bot-a' : 'bot-b'
        await h.manager.update(ID, { botId })
        if (phase !== 'timeout') {
          await h.manager.setDelivery(ID, { ...chat, botId, chatId: 'new' })
        }
        if (open) {
          h.manager.settleWaitingRun(session)
          expect(notifyRunEnded).not.toHaveBeenCalled()
          open = false
          h.manager.settleWaitingRun(session)
          expect(settledChildWorkOutcome).toHaveBeenCalledWith('bot-a', runId)
        } else if (phase === 'timeout') {
          await vi.advanceTimersByTimeAsync(120)
        } else {
          h.manager.hooks.turnEnded(session, ENDED)
          expect(hasOpenChildWork).toHaveBeenCalledWith('bot-a', runId)
        }
        expect(notifyRunEnded).toHaveBeenCalledTimes(1)
        expect(notifyRunEnded).toHaveBeenCalledWith(
          'bot-a',
          expect.objectContaining({ botId: 'bot-a' }),
          expect.objectContaining({
            id: runId,
            status: phase === 'timeout' ? 'timed_out' : 'succeeded',
          }),
        )
        expect(deliverResult).not.toHaveBeenCalled()
        await h.manager.runNow(ID)
        await settle()
        h.manager.hooks.turnEnded('s-2', ENDED)
        expect(notifyRunEnded).toHaveBeenLastCalledWith(botId, expect.anything(), expect.anything())
        expect(deliverResult).toHaveBeenCalledTimes(phase === 'timeout' ? 0 : 1)
      } finally {
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    },
  )

  it('reads a downgrade made while waiting for the same Bot start lock', async () => {
    const first: Routine = {
      ...ROUTINE,
      botId: 'bot-a',
      scope: { level: 'commands', web: false },
      botFullAccess: true,
    }
    const second = { ...first, id: 'r-0123456789ac' }
    const h = setup({
      initialRoutines: [first, second],
      bots: {
        prepareRun: async (botId, routine) => ({
          ok: true,
          scope: routine.scope,
          prompt: routine.prompt,
          fullAccess: routine.botFullAccess === true,
          bot: { botId, role: 'work', requestId: routine.id, homeHostId: null },
        }),
        recordRun: async () => {},
        notifyRunEnded: async () => {},
      },
    })
    await h.manager.load()
    const create = h.holdCreate()
    await h.manager.runNow(first.id)
    await vi.waitFor(() => expect(h.createdRuns).toHaveLength(1))
    await h.manager.runNow(second.id)
    await settle()
    expect(h.createdRuns).toHaveLength(1)
    expect(h.runEvents.at(-1)).toMatchObject({ routineId: second.id, status: 'starting' })
    await h.manager.update(second.id, { botFullAccess: false })
    create.release()
    await vi.waitFor(() => expect(h.createdRuns).toHaveLength(2))
    expect(h.createdRuns[0]?.permissionMode).toBe('full-access')
    expect(h.createdRuns[1]?.permissionMode).toBeUndefined()
    await h.manager.shutdown()
  })

  it('keeps Full access across reloads but clears it on downgrade or Bot change', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'routine-choice-'))
    try {
      const file = routinesFile(dir, () => {})
      const scope = { level: 'commands' as const, web: false }
      const first = setup({ file })
      const created = await first.manager.create({ ...ROUTINE, botId: 'bot-a', scope })
      expect(created.botFullAccess).toBeUndefined()
      await first.manager.update(created.id, { botFullAccess: true })
      await first.manager.update(created.id, { name: 'Daily review' })
      await first.manager.update(created.id, { prompt: 'Review changes' })
      await first.manager.update(created.id, { scope: { ...scope, web: true } })
      await file.flush()
      const reloaded = routinesFile(dir, () => {})
      const { manager } = setup({ file: reloaded })
      expect((await manager.list()).routines[0]).toMatchObject({
        name: 'Daily review',
        prompt: 'Review changes',
        scope: { ...scope, web: true },
        botFullAccess: true,
      })
      await manager.update(created.id, { scope: { level: 'read', web: false } })
      expect((await manager.update(created.id, { scope })).botFullAccess).toBeUndefined()
      await manager.update(created.id, { botFullAccess: true })
      expect((await manager.update(created.id, { botId: 'bot-b' })).botFullAccess).toBeUndefined()
      await manager.update(created.id, { botFullAccess: true })
      expect((await manager.update(created.id, { botId: null })).botFullAccess).toBeUndefined()
      await reloaded.flush()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists binding, switching, preserving, and unbinding botId across reloads', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-routines-bot-'))
    try {
      const seed = routinesFile(dir, () => {})
      seed.save({ version: 1, routines: [{ ...ROUTINE }] })
      await seed.flush()

      const file1 = routinesFile(dir, () => {})
      const h1 = setup({ file: file1 })
      await h1.manager.load()

      // Bind an unbound routine to a Bot.
      const bound = await h1.manager.update(ID, { botId: 'bot-1' })
      expect(bound.botId).toBe('bot-1')
      expect(h1.shown.get(ID)?.botId).toBe('bot-1')
      await file1.flush()

      // Reload from disk and verify binding persisted.
      const file2 = routinesFile(dir, () => {})
      const h2 = setup({ file: file2 })
      await h2.manager.load()
      expect((await h2.manager.list()).routines[0]?.botId).toBe('bot-1')

      // Switch to a different Bot.
      const switched = await h2.manager.update(ID, { botId: 'bot-2' })
      expect(switched.botId).toBe('bot-2')
      expect(h2.shown.get(ID)?.botId).toBe('bot-2')
      await file2.flush()

      // Update an unrelated field without botId: existing botId stays intact.
      const renamed = await h2.manager.update(ID, { name: 'Renamed check' })
      expect(renamed.name).toBe('Renamed check')
      expect(renamed.botId).toBe('bot-2')
      expect(h2.shown.get(ID)?.botId).toBe('bot-2')
      await file2.flush()

      const file3 = routinesFile(dir, () => {})
      const h3 = setup({ file: file3 })
      await h3.manager.load()
      expect((await h3.manager.list()).routines[0]).toMatchObject({
        name: 'Renamed check',
        botId: 'bot-2',
      })

      // Unbind with null: removes botId from returned view, emitted event, and saved file.
      const unbound = await h3.manager.update(ID, { botId: null })
      expect(unbound.botId).toBeUndefined()
      expect('botId' in unbound).toBe(false)
      expect(h3.shown.get(ID)?.botId).toBeUndefined()
      expect('botId' in (h3.shown.get(ID) ?? {})).toBe(false)
      await file3.flush()

      const file4 = routinesFile(dir, () => {})
      const h4 = setup({ file: file4 })
      await h4.manager.load()
      const reloaded = (await h4.manager.list()).routines[0]!
      expect(reloaded.botId).toBeUndefined()
      expect('botId' in reloaded).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('clears botId on empty string in update and omits null or empty botId on create', async () => {
    const h = setup({ initialRoutines: [{ ...ROUTINE, botId: 'bot-1' }] })
    await h.manager.load()

    const cleared = await h.manager.update(ID, { botId: '' })
    expect(cleared.botId).toBeUndefined()
    expect('botId' in cleared).toBe(false)
    expect('botId' in (h.saved.at(-1)?.routines[0] ?? {})).toBe(false)

    const baseDraft = {
      name: 'New routine',
      prompt: 'Check status',
      agentId: 'claude-code' as const,
      projectPath: null,
      options: [],
      trigger: {
        kind: 'schedule' as const,
        schedule: { kind: 'weekly' as const, days: [1], time: '09:00' },
      },
      scope: { level: 'read' as const, web: false },
      timeLimitMinutes: 60 as const,
      keptRunSessions: 100 as const,
    }

    const createdWithNull = await h.manager.create({ ...baseDraft, botId: null })
    expect(createdWithNull.botId).toBeUndefined()
    expect('botId' in createdWithNull).toBe(false)
    const savedNull = h.saved.at(-1)?.routines.find((r) => r.id === createdWithNull.id)
    expect(savedNull).toBeDefined()
    expect('botId' in savedNull!).toBe(false)

    const createdWithEmpty = await h.manager.create({ ...baseDraft, botId: '' })
    expect(createdWithEmpty.botId).toBeUndefined()
    expect('botId' in createdWithEmpty).toBe(false)

    const createdWithBot = await h.manager.create({ ...baseDraft, botId: 'bot-3' })
    expect(createdWithBot.botId).toBe('bot-3')
    const savedBot = h.saved.at(-1)?.routines.find((r) => r.id === createdWithBot.id)
    expect(savedBot?.botId).toBe('bot-3')
  })

  it('persists permissionMode and allowSubsessions, and forces null permissionMode when bound to a Bot (#2885)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-routines-perm-'))
    try {
      const file1 = routinesFile(dir, () => {})
      const h1 = setup({ file: file1 })
      await h1.manager.load()

      const standalone = await h1.manager.create({
        name: 'Unattended full access',
        prompt: 'Run nightly migration',
        agentId: 'claude-code',
        projectPath: '/p',
        options: [],
        trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
        scope: { level: 'commands', web: false },
        permissionMode: 'full-access',
        allowSubsessions: true,
        timeLimitMinutes: 60,
        keptRunSessions: 100,
      })
      expect(standalone.permissionMode).toBe('full-access')
      expect(standalone.allowSubsessions).toBe(true)

      const botBound = await h1.manager.create({
        name: 'Bot-bound routine',
        prompt: 'Check PRs',
        agentId: 'claude-code',
        projectPath: '/p',
        options: [],
        trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
        scope: { level: 'edit', web: false },
        permissionMode: 'full-access',
        allowSubsessions: true,
        botId: 'bot-1',
        timeLimitMinutes: 60,
        keptRunSessions: 100,
      })
      await file1.flush()

      // Reload from disk to confirm persistence.
      const file2 = routinesFile(dir, () => {})
      const h2 = setup({ file: file2 })
      await h2.manager.load()
      const reloaded = (await h2.manager.list()).routines
      expect(reloaded.find((r) => r.id === standalone.id)).toMatchObject({
        permissionMode: 'full-access',
        allowSubsessions: true,
      })

      // Running standalone routine passes permissionMode='full-access' & allowSubsessions=true.
      await h2.manager.runNow(standalone.id)
      await settle()
      expect(h2.createdRuns[0]).toMatchObject({
        permissionMode: 'full-access',
        allowSubsessions: true,
      })

      // Running Bot-bound routine MUST strip permissionMode down to null/undefined so Bot scope holds.
      await h2.manager.runNow(botBound.id)
      await settle()
      expect(h2.createdRuns[1]?.permissionMode ?? null).toBeNull()
      expect(h2.createdRuns[1]?.allowSubsessions).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('forwards Bot routine worktree decision to createRun and records worktree branch in Bot ledger (#3902)', async () => {
    const recorded: Parameters<RoutineBotBridge['recordRun']>[0][] = []
    const writeRoutine: Routine = {
      ...ROUTINE,
      id: 'r-bot-write',
      name: 'Nightly lint fix',
      botId: 'bot-1',
      scope: { level: 'edit', web: false },
    }
    const readRoutine: Routine = {
      ...ROUTINE,
      id: 'r-bot-read',
      name: 'Morning audit',
      botId: 'bot-1',
      scope: { level: 'read', web: false },
    }
    const bots: RoutineBotBridge = {
      prepareRun: async (_botId, routine) => ({
        ok: true,
        scope: routine.scope,
        prompt: routine.prompt,
        agentId: routine.agentId,
        worktree: routine.scope.level !== 'read',
        bot: {
          botId: 'bot-1',
          role: 'work',
          requestId: `req-${routine.id}`,
          homeHostId: null,
          botName: 'Dev',
          botHandle: 'dev',
          sourceKind: 'routine',
        },
      }),
      recordRun: async (params) => {
        recorded.push(params)
      },
      notifyRunEnded: async () => {},
    }
    const h = setup({
      initialRoutines: [writeRoutine, readRoutine],
      bots,
      sessionSummary: (params, id) =>
        ({
          id,
          branch: params.worktree ? 'kettu/nightly-lint-fix' : null,
          ...(params.worktree
            ? {
                worktree: {
                  path: '/p-worktrees/kettu-nightly-lint-fix',
                  branch: 'kettu/nightly-lint-fix',
                  base: 'main',
                  baseOid: 'a'.repeat(40),
                  state: 'ready',
                },
              }
            : {}),
        }) as SessionSummary,
    })
    await h.manager.load()

    await h.manager.runNow(writeRoutine.id)
    await settle()
    expect(h.createdRuns[0]).toMatchObject({
      worktree: true,
      worktreeText: 'Nightly lint fix',
    })
    expect(recorded[0]).toMatchObject({
      worktree: true,
      branch: 'kettu/nightly-lint-fix',
    })

    await h.manager.runNow(readRoutine.id)
    await settle()
    expect(h.createdRuns[1]).toMatchObject({
      worktree: false,
      worktreeText: 'Morning audit',
    })
    expect(recorded[1]).toMatchObject({
      worktree: false,
      branch: null,
    })
  })

  it('times out a run that stays in waiting state once timeLimitMinutes elapses (#3821)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const shortRoutine: Routine = { ...ROUTINE, timeLimitMinutes: 15 }
      const h = setup({
        initialRoutines: [shortRoutine],
        timings: { minuteMs: 2 },
        onCancel: (sessionId, manager) => {
          // Simulate sessions.cancel clearing pending permissions and ending the turn:
          // waiting(false) must never move a timed-out run back to running.
          manager.hooks.waiting(sessionId, false)
          manager.hooks.turnEnded(sessionId, {
            stopReason: 'cancelled',
            error: null,
            output: null,
            usage: null,
            changedFiles: [],
          })
        },
      })
      const sessionId = await h.running()

      // Enter waiting state and verify the timeout timer stays armed so hitting 15*2=30ms aborts
      // the run and records timed_out.
      h.manager.hooks.waiting(sessionId, true, 'Read outside file')
      await settle()
      expect(h.shown.get(ID)?.activeRun?.status).toBe('waiting')

      await vi.advanceTimersByTimeAsync(15 * 2)
      await settle()
      expect(h.cancelledSessions).toEqual([sessionId])
      expect(h.shown.get(ID)?.activeRun).toBeNull()
      expect(h.shown.get(ID)?.lastRun?.status).toBe('timed_out')
      expect(h.attention.some((item) => item.startsWith('routine-ended '))).toBe(true)
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('counts waiting duration toward timeLimitMinutes when resuming or waking from sleep (#3821)', async () => {
    const shortRoutine: Routine = { ...ROUTINE, timeLimitMinutes: 15 }
    const h = setup({
      initialRoutines: [shortRoutine],
      timings: { minuteMs: 1000 },
      onCancel: (sessionId, manager) => {
        manager.hooks.turnEnded(sessionId, {
          stopReason: 'cancelled',
          error: null,
          output: null,
          usage: null,
          changedFiles: [],
        })
      },
    })
    const sessionId = await h.running()

    // 工作 5 个模拟分钟后进入 waiting，再推进 12 个模拟分钟（总耗时 17 > 15），唤醒后立即超时中止。
    h.setNow(NOW + 5_000)
    h.manager.hooks.waiting(sessionId, true, 'Read outside file')
    await settle()
    expect(h.shown.get(ID)?.activeRun?.status).toBe('waiting')

    h.setNow(NOW + 17_000)
    h.manager.power('resume')
    await vi.waitFor(() => expect(h.cancelledSessions).toEqual([sessionId]), { timeout: 10_000 })
    await settle()
    expect(h.shown.get(ID)?.activeRun).toBeNull()
    expect(h.shown.get(ID)?.lastRun?.status).toBe('timed_out')
    expect(h.shown.get(ID)?.lastRun?.workingMs).toBe(5_000)
  })

  it('persists, deduplicates, clears readRoots and strips them for Bot-bound routines (#3821)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-routines-roots-'))
    try {
      const file1 = routinesFile(dir, () => {})
      const h1 = setup({ file: file1, platform: 'win32' })
      await h1.manager.load()

      const standalone = await h1.manager.create({
        name: 'Sync tracker',
        prompt: 'Read tracker',
        agentId: 'claude-code',
        projectPath: 'C:\\Work\\BioTracker',
        readRoots: ['C:\\Users\\Me\\Desktop\\other', 'c:\\users\\me\\desktop\\other\\'],
        options: [],
        trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
        scope: { level: 'commands', web: false },
        timeLimitMinutes: 15,
        keptRunSessions: 100,
      })
      expect(standalone.readRoots).toEqual(['C:\\Users\\Me\\Desktop\\other'])

      const botBound = await h1.manager.create({
        name: 'Bot routine with roots',
        prompt: 'Read tracker',
        agentId: 'claude-code',
        projectPath: 'C:\\Work\\BioTracker',
        readRoots: ['C:\\Users\\Me\\Desktop\\other'],
        botId: 'bot-1',
        options: [],
        trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
        scope: { level: 'read', web: false },
        timeLimitMinutes: 15,
        keptRunSessions: 100,
      })
      await file1.flush()

      // 重载后验证持久化，且启动时仅独立定时任务透传 readRoots，Bot 绑定任务不绕过 Bot 授权。
      const file2 = routinesFile(dir, () => {})
      const h2 = setup({ file: file2, platform: 'win32' })
      await h2.manager.load()
      const listed = (await h2.manager.list()).routines
      expect(listed.find((r) => r.id === standalone.id)?.readRoots).toEqual([
        'C:\\Users\\Me\\Desktop\\other',
      ])

      await h2.manager.runNow(standalone.id)
      await settle()
      expect(h2.createdRuns[0]?.readRoots).toEqual(['C:\\Users\\Me\\Desktop\\other'])

      await h2.manager.runNow(botBound.id)
      await settle()
      expect(h2.createdRuns[1]?.readRoots).toBeUndefined()

      // 清空 readRoots 后字段从视图与磁盘中一并移除。
      const cleared = await h2.manager.update(standalone.id, { readRoots: [] })
      expect(cleared.readRoots).toBeUndefined()
      expect('readRoots' in cleared).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('formats routine pause alerts in remaining mode when limitView is left', async () => {
    const nearLimit: PlanLimit = {
      window: 'five_hour',
      label: '5-hour',
      usedPercent: 92,
      resetsAt: null,
      state: 'warning',
      observedAt: NOW,
    }
    try {
      setLocale('en')
      let currentLimits: PlanLimit[] = []
      const enHost = setup({ limits: () => currentLimits, limitView: () => 'left' })
      await enHost.manager.load()
      currentLimits = [nearLimit]
      enHost.manager.limitsChanged('claude-code')
      expect(enHost.paused).toHaveLength(1)
      expect(enHost.paused[0]?.body).toBe('5-hour limit 8% left')

      setLocale('zh-CN')
      let zhLimits: PlanLimit[] = []
      const zhHost = setup({ limits: () => zhLimits, limitView: () => 'left' })
      await zhHost.manager.load()
      zhLimits = [nearLimit]
      zhHost.manager.limitsChanged('claude-code')
      expect(zhHost.paused).toHaveLength(1)
      expect(zhHost.paused[0]?.body).toBe('5 小时额度还剩 8%')
      expect(zhHost.paused[0]?.bodyTemplate).toEqual(enHost.paused[0]?.bodyTemplate)
      expect(zhHost.paused[0]?.bodyTemplate).toEqual({
        key: 'routines.pausedLeftNoReset',
        params: { limit: 'five_hour', label: '5-hour', percent: 8 },
      })

      const resetsAt = NOW + 3_600_000
      const timed = setup({ limits: () => zhLimits, limitView: () => 'left' })
      zhLimits = []
      await timed.manager.load()
      zhLimits = [{ ...nearLimit, resetsAt }]
      timed.manager.limitsChanged('claude-code')
      expect(timed.paused[0]?.bodyTemplate).toEqual({
        key: 'routines.pausedLeft',
        params: { limit: 'five_hour', label: '5-hour', percent: 8, time: resetsAt },
      })
    } finally {
      setLocale('en')
    }
  })

  describe('the share of a plan limit that pauses routines (#1086)', () => {
    const dueAt = nextRuns(ROUTINE.trigger.schedule, NOW, { count: 1 })[0]!.at
    const nextDueAt = nextRuns(ROUTINE.trigger.schedule, dueAt, { count: 1 })[0]!.at
    const weekly = (usedPercent: number, state: PlanLimit['state'] = 'ok'): PlanLimit => ({
      window: 'seven_day',
      label: 'Weekly',
      usedPercent,
      resetsAt: nextDueAt + 3_600_000,
      state,
      observedAt: NOW,
    })

    it.each([
      ['starts at 89% by default', undefined, weekly(89), true],
      ['waits at 90% by default', undefined, weekly(90), false],
      ['starts at 95% when set to 100%', 100, weekly(95, 'warning'), true],
      ['waits at a reached limit when set to 100%', 100, weekly(95, 'reached'), false],
      ['starts at 69% when set to 70%', 70, weekly(69), true],
      ['waits at 75% when set to 70%', 70, weekly(75), false],
    ] as const)('%s', async (_name, percent, limit, starts) => {
      const h = setup({
        limits: () => [limit],
        ...(percent === undefined ? {} : { pausePercent: () => percent }),
      })
      await h.manager.load()
      h.manager.start()
      h.advance(dueAt)
      await settle()

      const runs = [...h.store.runs.values()]
      expect(runs).toHaveLength(1)
      expect(h.createdRuns).toHaveLength(starts ? 1 : 0)
      expect(h.shown.get(ID)).toMatchObject({ state: starts ? 'on' : 'paused' })
      if (!starts) expect(runs[0]).toMatchObject({ status: 'skipped', reason: 'plan_limit' })
    })

    it('lifts and starts a pause at once when the share changes', async () => {
      let percent = 90
      const h = setup({ limits: () => [weekly(95)], pausePercent: () => percent })
      await h.manager.load()
      h.manager.start()
      h.manager.limitsChanged('claude-code')
      await settle()
      expect(h.shown.get(ID)).toMatchObject({ state: 'paused', nextRunAt: null, pausePercent: 90 })

      percent = 100
      h.manager.pausePercentChanged()
      await settle()
      expect(h.shown.get(ID)).toMatchObject({ state: 'on', nextRunAt: dueAt, pausePercent: 100 })

      percent = 70
      h.manager.pausePercentChanged()
      await settle()
      expect(h.shown.get(ID)).toMatchObject({ state: 'paused', nextRunAt: null, pausePercent: 70 })

      percent = 100
      h.manager.pausePercentChanged()
      h.advance(dueAt)
      await settle()
      expect(h.createdRuns).toHaveLength(1)
    })

    it('records the share a run was skipped at, the latest for skips counted in one', async () => {
      let percent = 90
      const h = setup({ limits: () => [weekly(95)], pausePercent: () => percent })
      await h.manager.load()
      h.manager.start()
      // The first is held once its limits, too old to trust, are read again; the next at once.
      h.advance(dueAt)
      await settle()
      const skips = () => [...h.store.runs.values()]
      expect(skips()).toMatchObject([{ count: 1, reason: 'plan_limit', pausePercent: 90 }])

      percent = 80
      h.manager.pausePercentChanged()
      h.advance(nextDueAt)
      await settle()
      expect(skips()).toMatchObject([{ count: 2, reason: 'plan_limit', pausePercent: 80 }])
      expect(h.shown.get(ID)?.recent).toMatchObject([{ count: 2, pausePercent: 80 }])
    })

    it('names a changed share in the notification, unless the limit is reached', async () => {
      const noticeAt = async (
        percent: number | undefined,
        limit: PlanLimit,
      ): Promise<{ body: string; key: string | undefined }> => {
        let limits: PlanLimit[] = []
        const h = setup({
          limits: () => limits,
          ...(percent === undefined ? {} : { pausePercent: () => percent }),
        })
        await h.manager.load()
        limits = [{ ...limit, resetsAt: null }]
        h.manager.limitsChanged('claude-code')
        expect(h.paused).toHaveLength(1)
        return { body: h.paused[0]!.body, key: h.paused[0]!.bodyTemplate?.key }
      }
      setLocale('en')
      const unchanged = { body: 'Weekly limit 92% used', key: 'routines.pausedUsedNoReset' }
      expect(await noticeAt(undefined, weekly(92))).toEqual(unchanged)
      expect(await noticeAt(90, weekly(92))).toEqual(unchanged)
      expect(await noticeAt(70, weekly(75))).toEqual({
        body: 'Weekly limit 75% used · routines hold from 70%',
        key: 'joined.dot',
      })
      expect(await noticeAt(70, weekly(100, 'reached'))).toEqual({
        body: 'Weekly limit reached',
        key: 'routines.pausedReachedNoReset',
      })
    })
  })

  it('settles timed_out and cancelled runs immediately when sessions.cancel returns on an idle session (#5510)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const shortRoutine: Routine = { ...ROUTINE, timeLimitMinutes: 15 }
      const h = setup({
        initialRoutines: [shortRoutine],
        timings: { minuteMs: 1 },
        // Simulate a session stuck in ready/idle with no active turn: cancel resolves without turnEnded.
        onCancel: () => {},
        summaryOf: (id) => ({ id, status: 'ready' }) as SessionSummary,
      })
      const sessionId = await h.running()

      await vi.advanceTimersByTimeAsync(15 * 1)
      await settle()
      expect(h.cancelledSessions).toEqual([sessionId])
      expect(h.shown.get(ID)?.activeRun).toBeNull()
      expect(h.shown.get(ID)?.lastRun?.status).toBe('timed_out')

      // Manual cancelRun also settles immediately when the session is already idle with no turn.
      const hCancel = setup({
        initialRoutines: [ROUTINE],
        onCancel: () => {},
        summaryOf: (id) => ({ id, status: 'ready' }) as SessionSummary,
      })
      await hCancel.running()
      const activeRunId = hCancel.shown.get(ID)?.activeRun?.id
      expect(activeRunId).toBeTruthy()
      await hCancel.manager.cancelRun(activeRunId!)
      await settle()
      expect(hCancel.shown.get(ID)?.activeRun).toBeNull()
      expect(hCancel.shown.get(ID)?.lastRun?.status).toBe('cancelled')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('bypasses official plan-limit pauses for provider-model routines and officialDisabled agents (#5870)', async () => {
    const reachedLimit: PlanLimit = {
      window: 'five_hour',
      label: '5-hour',
      usedPercent: 100,
      resetsAt: NOW + 3_600_000,
      state: 'reached',
      observedAt: NOW,
    }
    const encodedModel = encodeProviderModelChoice('p-deepseek', 'deepseek-chat')
    const dueAt = nextRuns(ROUTINE.trigger.schedule, NOW, { count: 1 })[0]!.at

    // 1) Provider-model routine (even without cached modelOption) skips official plan-limit pauses.
    const readLimitsProvider = vi.fn(async () => {})
    const providerRoutine: Routine = {
      ...ROUTINE,
      options: [{ id: 'model', value: encodedModel }],
    }
    const hProvider = setup({
      initialRoutines: [providerRoutine],
      limits: () => [reachedLimit],
      readLimits: readLimitsProvider,
    })
    await hProvider.manager.load()
    hProvider.manager.start()
    hProvider.manager.limitsChanged('claude-code')
    expect(hProvider.paused).toHaveLength(0)
    const providerView = (await hProvider.manager.list()).routines.find((r) => r.id === ID)
    expect(providerView?.state).toBe('on')
    expect(providerView?.pause).toBeNull()

    hProvider.advance(dueAt)
    await settle()
    expect(readLimitsProvider).not.toHaveBeenCalled()
    expect(hProvider.createdRuns).toHaveLength(1)
    expect(hProvider.createdRuns[0]?.options).toEqual({ model: encodedModel })

    // 2) Routine on an officialDisabled agent skips official plan-limit pauses even with default options.
    const readLimitsDisabled = vi.fn(async () => {})
    const hDisabled = setup({
      initialRoutines: [ROUTINE],
      limits: () => [reachedLimit],
      isOfficialDisabled: () => true,
      readLimits: readLimitsDisabled,
    })
    await hDisabled.manager.load()
    hDisabled.manager.start()
    hDisabled.manager.limitsChanged('claude-code')
    expect(hDisabled.paused).toHaveLength(0)
    const disabledView = (await hDisabled.manager.list()).routines.find((r) => r.id === ID)
    expect(disabledView?.state).toBe('on')
    expect(disabledView?.pause).toBeNull()

    hDisabled.advance(dueAt)
    await settle()
    expect(readLimitsDisabled).not.toHaveBeenCalled()
    expect(hDisabled.createdRuns).toHaveLength(1)

    // 3) Routine with empty options whose agent modelOption defaults to a kettu-provider:* choice
    //    (from merged toolAgentOptions) also bypasses official plan-limit pauses, and routines
    //    stored with encoded kettu-provider:* + effort pass both options through to createRun.
    const readLimitsDefaultProvider = vi.fn(async () => {})
    const encodedGateway = encodeProviderModelChoice('magpie', 'workbuddy/deepseek-v4.1-flash')
    const hDefaultProvider = setup({
      initialRoutines: [
        ROUTINE,
        {
          ...ROUTINE,
          id: 'r-836300000001',
          agentId: 'opencode',
          options: [
            { id: 'model', value: encodedGateway },
            { id: 'effort', value: 'high' },
          ],
        },
      ],
      limits: () => [reachedLimit],
      modelOption: (agentId) =>
        agentId === 'claude-code'
          ? {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              value: encodedGateway,
              choices: [{ value: encodedGateway, name: 'Magpie · DeepSeek V4.1 Flash' }],
            }
          : undefined,
      readLimits: readLimitsDefaultProvider,
    })
    await hDefaultProvider.manager.load()
    hDefaultProvider.manager.start()
    hDefaultProvider.manager.limitsChanged('claude-code')
    expect(hDefaultProvider.paused).toHaveLength(0)

    await hDefaultProvider.manager.runNow('r-836300000001')
    await settle()
    expect(hDefaultProvider.createdRuns).toHaveLength(1)
    expect(hDefaultProvider.createdRuns[0]).toMatchObject({
      agentId: 'opencode',
      options: { model: encodedGateway, effort: 'high' },
    })
  })

  it('keeps an old run linked to a session whose record did not read', async () => {
    const latest = Array.from({ length: 10 }, (_, index) => `s-${index}`)
    const h = setup({
      live: new Set(latest),
      mayBeDamaged: (id) => id === 's-damaged',
      initialRoutines: [{ ...ROUTINE, keptRunSessions: 25 }],
    })
    const run: Omit<RoutineRun, 'id' | 'sessionId'> = {
      routineId: ID,
      trigger: 'schedule',
      scheduledFor: null,
      count: 1,
      status: 'succeeded',
      reason: null,
      startedAt: 1,
      endedAt: 2,
      workingMs: 1,
      stopReason: 'end_turn',
      error: null,
      output: null,
      usage: null,
      changedFiles: [],
      seen: true,
    }
    for (const sessionId of ['s-gone', 's-damaged', ...latest]) {
      h.store.runs.set(sessionId, { ...run, id: `run-${sessionId}`, sessionId })
    }
    await h.manager.load()
    await h.manager.update(ID, { keptRunSessions: 10 })
    const linked = [...h.store.runs.values()].map((item) => item.sessionId)
    expect(linked).toEqual([null, 's-damaged', ...latest])
    expect(h.deletedSessions).toEqual([])
  })

  it('orders the changes of a routine even when the clock stands still or goes back (#8763)', async () => {
    const h = setup()
    await h.manager.load()
    const first = await h.manager.update(ID, { name: 'First' })
    const second = await h.manager.update(ID, { name: 'Second' })
    h.setNow(NOW - 60_000)
    const third = await h.manager.update(ID, { name: 'Third' })
    expect(first.updatedAt).toBeGreaterThan(ROUTINE.updatedAt)
    expect(second.updatedAt).toBeGreaterThan(first.updatedAt)
    expect(third.updatedAt).toBeGreaterThan(second.updatedAt)
  })

  it('never ends a run before it started when the clock goes back', async () => {
    const h = setup()
    const sessionId = await h.running()
    const { id, startedAt } = h.shown.get(ID)!.activeRun!
    expect(startedAt).toBe(NOW)
    h.setNow(NOW - 60_000)
    h.manager.hooks.turnEnded(sessionId, ENDED)
    await settle()
    const ended = { id, status: 'succeeded', startedAt: NOW, endedAt: NOW }
    expect(h.store.runs.get(id)).toMatchObject(ended)
    expect(h.runEvents.at(-1)).toMatchObject(ended)

    // A clock that goes on keeps the time the run really ended.
    const forward = setup()
    const next = await forward.running()
    forward.setNow(NOW + 60_000)
    forward.manager.hooks.turnEnded(next, ENDED)
    await settle()
    expect(forward.runEvents.at(-1)).toMatchObject({ startedAt: NOW, endedAt: NOW + 60_000 })
  })

  it('keeps an interrupted run from ending before it started', async () => {
    const h = setup()
    await h.running()
    const run = { ...h.shown.get(ID)!.activeRun! }
    h.setNow(NOW - 60_000)
    await h.manager.shutdown()
    const ended = { id: run.id, status: 'interrupted', startedAt: NOW, endedAt: NOW }
    expect(h.store.runs.get(run.id)).toMatchObject(ended)
    expect(h.runEvents.at(-1)).toMatchObject(ended)

    // Runs the last host left working, one of them never started.
    const reopened = setup({ now: NOW - 60_000 })
    const waiting: RoutineRun = { ...run, id: 'run-waiting', status: 'queued', startedAt: null }
    const routine = reopened.store.routine.bind(reopened.store)
    vi.spyOn(reopened.store, 'routine').mockImplementation(async (name, params) =>
      name === 'active' ? ([run, waiting] as never) : routine(name, params as never),
    )
    await reopened.manager.load()
    await settle()
    expect(reopened.store.runs.get(run.id)).toMatchObject(ended)
    expect(reopened.store.runs.get(waiting.id)).toMatchObject({
      status: 'interrupted',
      startedAt: null,
      endedAt: NOW - 60_000,
    })
  })

  it('runs a due one-off at once when a refresh replaces its timer (#8760)', async () => {
    const dueAt = NOW + 60_000
    const onceRoutine: Routine = {
      ...ROUTINE,
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'once', at: '2026-11-25T12:01', timeZone: 'UTC' },
      },
    }
    const h = setup({
      initialRoutines: [onceRoutine, { ...ROUTINE, id: 'r-876000000001' }],
    })
    await h.manager.load()
    h.manager.start()
    expect(h.timerDelay()).toBe(60_000)

    // Each update refreshes the scheduler before the due timer had its turn.
    for (const late of [1, 30_001]) {
      h.setNow(dueAt + late)
      await h.manager.update('r-876000000001', { name: `Renamed ${late}` })
      expect(h.timerDelay()).toBe(0)
    }

    h.advance(dueAt + 30_002)
    await settle()
    expect(h.createdRuns).toHaveLength(1)
    expect(h.timerDelay()).toBe(60_000)
  })

  it('holds a one-off due during a pause whichever of the limits and the wake comes first (#8762)', async () => {
    const minute = 60_000
    const near: PlanLimit = {
      window: 'five_hour',
      label: '5-hour',
      usedPercent: 95,
      resetsAt: NOW + 2 * minute,
      state: 'ok',
      observedAt: NOW,
    }
    const wake = async (at: string, limitsFirst: boolean) => {
      let limits: PlanLimit[] = [near]
      const h = setup({
        initialRoutines: [
          {
            ...ROUTINE,
            trigger: { kind: 'schedule', schedule: { kind: 'once', at, timeZone: 'UTC' } },
          },
        ],
        limits: () => limits,
      })
      await h.manager.load()
      h.manager.start()
      h.manager.limitsChanged('claude-code')
      expect(h.paused).toHaveLength(1)
      h.manager.power('suspend')
      h.setNow(NOW + 3 * minute)
      limits = []
      if (limitsFirst) h.manager.limitsChanged('claude-code')
      h.manager.power('resume')
      await settle()
      return h
    }

    for (const limitsFirst of [false, true]) {
      const held = await wake('2026-11-25T12:01', limitsFirst)
      // It could not run at its time, and does so once now that the limit is gone.
      expect(held.createdRuns).toHaveLength(1)
      expect([...held.store.runs.values()]).toMatchObject([
        { status: 'skipped', reason: 'plan_limit' },
        { trigger: 'catch-up' },
      ])
      // The time at the reset itself still runs.
      const atReset = await wake('2026-11-25T12:02', limitsFirst)
      expect(atReset.createdRuns).toHaveLength(1)
    }
  })

  it('keeps a newly rescheduled future one-off enabled when an older scheduled run finishes (#5977)', async () => {
    const startAt = Date.parse('2026-12-15T08:59:00Z')
    const firstDue = Date.parse('2026-12-15T09:00:00Z')
    const secondDue = Date.parse('2026-12-16T09:00:00Z')
    const onceRoutine: Routine = {
      ...ROUTINE,
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'once', at: '2026-12-15T09:00', timeZone: 'UTC' },
      },
      createdAt: startAt,
      updatedAt: startAt,
      checkedThrough: startAt,
    }
    const h = setup({
      initialRoutines: [onceRoutine],
      now: startAt,
      timeZone: () => 'UTC',
    })
    await h.manager.load()
    h.manager.start()

    // Trigger the first one-off run and let it enter running state.
    h.advance(firstDue)
    await settle()
    expect(h.createdRuns).toHaveLength(1)
    const firstSession = [...h.live][0]!
    h.manager.hooks.turnStarted(firstSession)
    await settle()

    // While the first run is active, reschedule the routine to a future one-off.
    const rescheduled = await h.manager.update(ID, {
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'once', at: '2026-12-16T09:00', timeZone: 'UTC' },
      },
    })
    expect(rescheduled.enabled).toBe(true)
    expect(rescheduled.nextRunAt).toBe(secondDue)

    // Completing the older run must NOT disable the newly rescheduled future one-off.
    h.manager.hooks.turnEnded(firstSession, ENDED)
    await settle()
    const afterFirst = (await h.manager.list()).routines[0]!
    expect(afterFirst.enabled).toBe(true)
    expect(afterFirst.state).toBe('on')
    expect(afterFirst.nextRunAt).toBe(secondDue)
    expect(h.saved.at(-1)?.routines[0]?.enabled).toBe(true)

    // Advancing to the new due time executes the new one-off, and completing it disables the routine.
    h.advance(secondDue)
    await settle()
    expect(h.createdRuns).toHaveLength(2)
    const secondSession = [...h.live][1]!
    h.manager.hooks.turnStarted(secondSession)
    h.manager.hooks.turnEnded(secondSession, ENDED)
    await settle()
    const afterSecond = (await h.manager.list()).routines[0]!
    expect(afterSecond.enabled).toBe(false)
    expect(afterSecond.state).toBe('done')
    expect(afterSecond.nextRunAt).toBeNull()
    expect(h.saved.at(-1)?.routines[0]?.enabled).toBe(false)
  })

  it('keeps a new future one-off enabled when a recurring run finishes or a stale queued run is skipped (#5977)', async () => {
    const startAt = Date.parse('2026-12-14T08:59:00Z') // Monday in UTC
    const recurringDue = Date.parse('2026-12-14T09:00:00Z')
    const futureDue = Date.parse('2026-12-16T09:00:00Z')
    const recurring: Routine = {
      ...ROUTINE,
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'weekly', days: [1], time: '09:00', timeZone: 'UTC' },
      },
      createdAt: startAt,
      updatedAt: startAt,
      checkedThrough: startAt,
    }
    const h = setup({
      initialRoutines: [recurring],
      now: startAt,
      timeZone: () => 'UTC',
    })
    await h.manager.load()
    h.manager.start()

    h.advance(recurringDue)
    await settle()
    const sessionId = [...h.live][0]!
    h.manager.hooks.turnStarted(sessionId)
    await settle()

    // Convert the active recurring routine to a future one-off.
    const converted = await h.manager.update(ID, {
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'once', at: '2026-12-16T09:00', timeZone: 'UTC' },
      },
    })
    expect(converted.enabled).toBe(true)
    expect(converted.nextRunAt).toBe(futureDue)

    // Completing the recurring run must leave the future one-off enabled.
    h.manager.hooks.turnEnded(sessionId, ENDED)
    await settle()
    const view = (await h.manager.list()).routines[0]!
    expect(view.enabled).toBe(true)
    expect(view.nextRunAt).toBe(futureDue)

    // Also verify skipHeld on a stale run does not disable a rescheduled future one-off.
    let currentLimits: PlanLimit[] = []
    const limitsGate = deferred()
    const staleOnce: Routine = {
      ...ROUTINE,
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'once', at: '2026-12-15T09:00', timeZone: 'UTC' },
      },
      createdAt: Date.parse('2026-12-15T08:59:00Z'),
      updatedAt: Date.parse('2026-12-15T08:59:00Z'),
      checkedThrough: Date.parse('2026-12-15T08:59:00Z'),
    }
    const hSkip = setup({
      initialRoutines: [staleOnce],
      now: Date.parse('2026-12-15T08:59:00Z'),
      timeZone: () => 'UTC',
      limits: () => currentLimits,
      readLimits: async () => {
        await limitsGate.promise
      },
    })
    await hSkip.manager.load()
    hSkip.manager.start()
    hSkip.advance(Date.parse('2026-12-15T09:00:00Z'))
    await settle()

    // Reschedule while the due run is paused awaiting plan-limit refresh.
    await hSkip.manager.update(ID, {
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'once', at: '2026-12-16T09:00', timeZone: 'UTC' },
      },
    })
    currentLimits = [
      {
        window: 'five_hour',
        label: '5-hour',
        usedPercent: 100,
        resetsAt: Date.parse('2026-12-15T12:00:00Z'),
        state: 'reached',
        observedAt: Date.parse('2026-12-15T09:00:00Z'),
      },
    ]
    limitsGate.resolve()
    await settle()
    const afterSkip = (await hSkip.manager.list()).routines[0]!
    expect(afterSkip.enabled).toBe(true)
    expect(afterSkip.lastRun?.status).toBe('skipped')
  })

  it('never dispatches the first prompt when a starting routine is cancelled during project resolution or session setup (#5978)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-routines-cancel-start-'))
    const routineHooksRef: RoutineSessionHooksRef = { current: null }
    let resolveDirGate = deferred()
    let newSessionGate: { promise: Promise<void>; resolve: () => void } | null = null
    let attachGate: { promise: Promise<void>; resolve: () => void } | null = null
    let prePromptGate: { promise: Promise<void>; resolve: () => void } | null = null
    const calls: string[] = []
    const removedHidden: string[] = []
    let acpSeq = 0

    const fakeConnection: Partial<AgentConnection> = {
      isClosed: false,
      hiddenSessions: true,
      newSession: async () => {
        calls.push('newSession:start')
        if (newSessionGate) await newSessionGate.promise
        calls.push('newSession:done')
        return { sessionId: `acp-${++acpSeq}`, config: [] }
      },
      removeHidden: async (sid) => {
        removedHidden.push(sid)
      },
      closeSession: async (sid) => {
        removedHidden.push(sid)
      },
      prompt: async () => {
        calls.push('prompt')
        return { stopReason: 'end_turn' as const, tokens: null, models: [] }
      },
      cancel: async () => {
        calls.push('cancel')
      },
      register: () => {},
      unregister: () => {},
    }
    const fakeRuntime = {
      init: {
        capabilities: {
          loadSession: false,
          closeSession: true,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
      },
      connection: fakeConnection,
    }

    const sessions = new SessionManager({
      platform: 'darwin',
      agents: {
        has: () => true,
        name: () => 'Pi',
        isDisabled: () => false,
        assertEnabled: () => {},
        runningConfig: () => null,
        sessionsChanged: () => {},
        restoreConfig: (_agentId: string, config: unknown[]) => config,
        status: () => ({
          isDefault: true,
          capabilities: fakeRuntime.init.capabilities,
          limits: [],
          signIn: 'signed-in',
          account: null,
        }),
        whileOpening: (_agentId: string, start: Promise<unknown>) => start,
        runtime: () => fakeRuntime,
        ensureReady: async () => fakeRuntime,
        authRequired: () => {},
        signedIn: () => {},
        refreshLimits: async () => {},
      } as unknown as AgentManager,
      projects: {
        list: () => [],
        find: () => null,
        resolveDirectory: async (folder: string) => {
          await resolveDirGate.promise
          return folder
        },
        add: async () => {},
      } as unknown as Projects,
      scratch: { contains: () => true, create: async () => dir } as unknown as ScratchFolders,
      file: sessionsFile(dir, () => {}),
      returned: returnedFile(dir, () => {}),
      portOpen: () => true,
      threads: null,
      routine: routineHooksRef,
      memory: {
        enabled: true,
        index: async () => {
          if (attachGate && !calls.includes('newSession:done')) {
            calls.push('attach:wait')
            await attachGate.promise
            calls.push('attach:done')
          } else if (prePromptGate && calls.includes('newSession:done')) {
            calls.push('prePrompt:wait')
            await prePromptGate.promise
            calls.push('prePrompt:done')
          }
          return null
        },
      } as never,
      reportsDir: path.join(dir, 'reports'),
      diagnostics: new Diagnostics(),
      git: () => null,
      events: new Proxy({}, { get: () => () => {} }) as SessionEvents,
      settings: () =>
        ({
          startModes: {},
          sessionTitles: false,
          lightModel: { mode: 'small' },
        }) as never,
    })

    const store = new FakeRuns()
    const piRoutine: Routine = { ...ROUTINE, agentId: 'pi', projectPath: dir }
    const manager = new RoutinesManager({
      userDataPath: dir,
      file: {
        status: 'ok',
        backupPath: null,
        load: async () => ({ version: 1, routines: [piRoutine] }),
        save: () => {},
        flush: async () => {},
        flushWritten: async () => true,
      } as unknown as JsonFile<RoutinesFile>,
      threads: store as unknown as ThreadStore,
      sessions: {
        createRun: (params) => sessions.createRun(params),
        cancel: (sessionId) => sessions.cancel(sessionId),
        delete: (sessionId) => sessions.delete(sessionId),
        stop: async () => {},
        has: (sessionId) => sessions.has(sessionId),
        mustStay: (sessionId) => sessions.mustStay(sessionId),
        keep: async () => {},
        flush: async () => true,
        runHold: () => null,
        settledRunHold: async () => null,
        summary: (sessionId) => (sessions.has(sessionId) ? sessions.summary(sessionId) : null),
      },
      agents: {
        limits: () => [],
        modelOption: () => undefined,
        readLimits: async () => {},
        name: () => 'Pi',
      },
      log: () => {},
      events: {
        changed: () => {},
        removed: () => {},
        run: () => {},
        working: () => {},
        attention: () => {},
        paused: () => {},
      },
      resolveProject: async (folder) => folder,
      now: () => NOW,
    })
    routineHooksRef.current = manager.hooks

    try {
      await manager.load()

      // Case 1: Stop arrives while projects.resolveDirectory is still pending (no sessionId yet).
      const run1 = await manager.runNow(ID)
      expect(run1.sessionId).toBeNull()
      await manager.cancelRun(run1.id)
      resolveDirGate.resolve()
      await settle()

      expect(calls).toEqual([])
      const view1 = (await manager.list()).routines[0]!
      expect(view1.activeRun).toBeNull()
      expect(view1.lastRun?.id).toBe(run1.id)
      expect(view1.lastRun?.status).toBe('cancelled')
      expect(view1.lastRun?.error).toBeNull()

      // Case 2: Stop arrives after sessionCreated while connection.newSession is still pending.
      resolveDirGate = deferred()
      resolveDirGate.resolve()
      newSessionGate = deferred()
      const run2 = await manager.runNow(ID)
      await vi.waitFor(() => expect(calls).toEqual(['newSession:start']), { timeout: 10_000 })
      await manager.cancelRun(run2.id)
      newSessionGate.resolve()
      await settle()

      expect(calls).toEqual(['newSession:start', 'newSession:done'])
      expect(removedHidden).toEqual(['acp-1'])
      const view2 = (await manager.list()).routines[0]!
      expect(view2.activeRun).toBeNull()
      expect(view2.lastRun?.id).toBe(run2.id)
      expect(view2.lastRun?.status).toBe('cancelled')
      expect(view2.lastRun?.error).toBeNull()
      expect(view2.lastRun?.sessionId).toBeNull()

      // Case 3: Stop arrives during attachOptions before connection.newSession is called.
      newSessionGate = null
      attachGate = deferred()
      calls.length = 0
      const run3 = await manager.runNow(ID)
      await vi.waitFor(() => expect(calls).toContain('attach:wait'), { timeout: 10_000 })
      await manager.cancelRun(run3.id)
      attachGate.resolve()
      await settle()

      expect(calls).toEqual(['attach:wait', 'attach:done'])
      const view3 = (await manager.list()).routines[0]!
      expect(view3.activeRun).toBeNull()
      expect(view3.lastRun?.id).toBe(run3.id)
      expect(view3.lastRun?.status).toBe('cancelled')
      expect(view3.lastRun?.error).toBeNull()

      // Case 4: Stop arrives after openTurn while runTurn is still preparing pre-prompt context.
      attachGate = null
      prePromptGate = deferred()
      calls.length = 0
      const run4 = await manager.runNow(ID)
      await vi.waitFor(() => expect(calls).toContain('prePrompt:wait'), { timeout: 10_000 })
      await manager.cancelRun(run4.id)
      prePromptGate.resolve()
      await settle()

      expect(calls).toEqual([
        'newSession:start',
        'newSession:done',
        'prePrompt:wait',
        'prePrompt:done',
      ])
      expect(calls).not.toContain('prompt')
      expect(calls).not.toContain('cancel')
      const view4 = (await manager.list()).routines[0]!
      expect(view4.activeRun).toBeNull()
      expect(view4.lastRun?.id).toBe(run4.id)
      expect(view4.lastRun?.status).toBe('cancelled')
      expect(view4.lastRun?.error).toBeNull()
    } finally {
      await manager.shutdown()
      sessions.shutdown()
      await sessions.flush()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('agrees across client/host time zones and rejects past one-offs instead of accepting enabled=true, nextRunAt=null (#5979)', async () => {
    const now = Date.parse('2026-12-15T08:59:00Z') // 16:59 in Asia/Shanghai
    const expectedAt = Date.parse('2026-12-15T09:00:00Z')
    const baseDraft = {
      name: 'Remote check',
      prompt: 'Read status',
      agentId: 'pi' as const,
      projectPath: '/isolated-project',
      options: [],
      scope: { level: 'read' as const, web: false },
      timeLimitMinutes: 60 as const,
      keptRunSessions: 100 as const,
    }

    const h = setup({
      initialRoutines: [],
      now,
      timeZone: () => 'Asia/Shanghai',
    })
    await h.manager.load()
    h.manager.start()

    expect((await h.manager.list()).timeZone).toBe('Asia/Shanghai')

    // 1. Timezone-less past one-off (09:00 Asia/Shanghai = 01:00 UTC < 08:59 UTC) must be rejected.
    await expect(
      h.manager.create({
        ...baseDraft,
        trigger: { kind: 'schedule', schedule: { kind: 'once', at: '2026-12-15T09:00' } },
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' })
    expect((await h.manager.list()).routines).toHaveLength(0)

    // 2. Explicit client time zone ('UTC') matches client validation/preview and fires on the host.
    const zonedOnce = { kind: 'once' as const, at: '2026-12-15T09:00', timeZone: 'UTC' }
    expect(validateSchedule(zonedOnce, now, 'UTC')).toBeNull()
    const clientPreview = nextRuns(zonedOnce, now, { count: 1, timeZone: 'UTC' })[0]!.at
    expect(clientPreview).toBe(expectedAt)

    const createdOnce = await h.manager.create({
      ...baseDraft,
      trigger: { kind: 'schedule', schedule: zonedOnce },
    })
    expect(createdOnce.enabled).toBe(true)
    expect(createdOnce.nextRunAt).toBe(clientPreview)

    // Advancing to the previewed instant fires the routine on the Asia/Shanghai host.
    h.advance(expectedAt)
    await settle()
    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]?.routine.scheduledFor).toBe(expectedAt)

    // Complete it so it disables, then verify re-enabling a past one-off is rejected while renaming works.
    const sessionId = [...h.live][0]!
    h.manager.hooks.turnStarted(sessionId)
    h.manager.hooks.turnEnded(sessionId, ENDED)
    await settle()
    expect((await h.manager.list()).routines[0]?.enabled).toBe(false)

    await expect(h.manager.update(createdOnce.id, { enabled: true })).rejects.toMatchObject({
      code: 'invalid_params',
    })
    await expect(
      h.manager.update(createdOnce.id, {
        trigger: { kind: 'schedule', schedule: { kind: 'once', at: '2026-12-15T09:00' } },
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' })
    const renamed = await h.manager.update(createdOnce.id, { name: 'Completed remote check' })
    expect(renamed.name).toBe('Completed remote check')
    expect(renamed.enabled).toBe(false)

    // 3. Repeat schedules with explicit timeZone agree between UTC client preview and Asia/Shanghai host.
    const zonedWeekly = {
      kind: 'weekly' as const,
      days: [2],
      time: '09:00',
      timeZone: 'UTC',
    }
    const createdWeekly = await h.manager.create({
      ...baseDraft,
      name: 'Weekly UTC check',
      trigger: { kind: 'schedule', schedule: zonedWeekly },
    })
    expect(createdWeekly.nextRunAt).toBe(
      nextRuns(zonedWeekly, expectedAt, { count: 1, timeZone: 'UTC' })[0]!.at,
    )

    // 4. Legacy schedules without timeZone still evaluate in the host's own time zone.
    const legacyOnce = await h.manager.create({
      ...baseDraft,
      name: 'Host-local check',
      trigger: { kind: 'schedule', schedule: { kind: 'once', at: '2026-12-15T18:00' } },
    })
    expect(legacyOnce.nextRunAt).toBe(Date.parse('2026-12-15T10:00:00Z'))
  })

  it('applies Bot workspace directory, inherited options, bot_limit skips, and stricter Bot timeLimitMinutes (#6588)', async () => {
    const routineA: Routine = {
      ...ROUTINE,
      id: 'r-bot-coord-a',
      name: 'Bot triage A',
      botId: 'bot-ops',
      inheritBotAgent: true,
      projectPath: null,
      options: [],
      allowSubsessions: true,
      timeLimitMinutes: 120,
    }
    const routineB: Routine = {
      ...ROUTINE,
      id: 'r-bot-coord-b',
      name: 'Bot triage B',
      botId: 'bot-ops',
      inheritBotAgent: true,
      projectPath: null,
      options: [],
      timeLimitMinutes: 60,
    }
    let activeForBot = 0
    const recorded: Parameters<RoutineBotBridge['recordRun']>[0][] = []
    const bots: RoutineBotBridge = {
      resolveAgent: () => ({ agentId: 'codex', model: 'gpt-5-codex' }),
      prepareRun: async (_botId, routine) => {
        if (activeForBot >= 1) {
          return {
            ok: false,
            reason: 'Bot "Ops" reached its concurrent session limit (1).',
            skipReason: 'bot_limit',
          }
        }
        return {
          ok: true,
          scope: routine.scope,
          prompt: `<bot>${routine.prompt}</bot>`,
          agentId: 'codex',
          options: { model: 'gpt-5-codex', thought_level: 'high' },
          model: 'gpt-5-codex',
          effort: 'high',
          worktree: false,
          workspace: true,
          workspaceDir: '/bot-space/bot-ops',
          registerProject: false,
          timeLimitMinutes: 15,
          botTimeLimitMinutes: 15,
          bot: {
            botId: 'bot-ops',
            role: 'work',
            requestId: `req-${routine.id}`,
            homeHostId: null,
            botName: 'Ops',
            botHandle: 'ops',
            sourceKind: 'routine',
          },
        }
      },
      recordRun: async (params) => {
        activeForBot++
        recorded.push(params)
      },
      notifyRunEnded: async (_botId, _routine, run) => {
        if (run.status !== 'skipped') activeForBot = Math.max(0, activeForBot - 1)
      },
    }
    const h = setup({
      initialRoutines: [routineA, routineB],
      bots,
      timings: { minuteMs: 5 },
      onCancel: (sid, mgr) => mgr.hooks.turnEnded(sid, { ...ENDED, stopReason: 'cancelled' }),
    })
    await h.manager.load()

    // Concurrent launches for the same Bot are serialized so maxConcurrent=1 skips the second run cleanly.
    await Promise.all([h.manager.runNow(routineA.id), h.manager.runNow(routineB.id)])
    await settle()

    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]).toMatchObject({
      agentId: 'codex',
      projectPath: '/bot-space/bot-ops',
      options: { model: 'gpt-5-codex', thought_level: 'high' },
      worktree: false,
      registerProject: false,
      allowSubsessions: true,
    })
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({
      workspace: true,
      agentId: 'codex',
      model: 'gpt-5-codex',
      effort: 'high',
    })

    const runsB = await h.manager.runsOf(routineB.id)
    expect(runsB.runs[0]).toMatchObject({
      status: 'skipped',
      reason: 'bot_limit',
      error: { message: 'Bot "Ops" reached its concurrent session limit (1).' },
    })

    // Stricter Bot time limit (15 * 5ms = 75ms) times out routineA well before its own 120 * 5ms = 600ms limit.
    const sessionId = [...h.live][0]!
    h.manager.hooks.turnStarted(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 140))
    await settle()
    const runsA = await h.manager.runsOf(routineA.id)
    expect(runsA.runs[0]?.status).toBe('timed_out')

    // Clearing botId clears inheritBotAgent as well.
    const unbound = await h.manager.update(routineA.id, { botId: null })
    expect(unbound.botId).toBeUndefined()
    expect(unbound.inheritBotAgent).toBeUndefined()
  })

  it('does not finish a run twice when sessions.cancel rejects after turnEnded in cancelRun or reachLimit (#6889)', async () => {
    const botRoutine: Routine = { ...ROUTINE, botId: 'bot-1', timeLimitMinutes: 15 }
    const makeBot = (ended: RoutineRun[]): RoutineBotBridge => ({
      prepareRun: async (_botId, routine) => ({
        ok: true,
        scope: routine.scope,
        prompt: routine.prompt,
        agentId: routine.agentId,
        worktree: false,
        bot: {
          botId: 'bot-1',
          role: 'work',
          requestId: 'req-1',
          homeHostId: null,
          botName: 'Ops',
          botHandle: 'ops',
          sourceKind: 'routine',
        },
      }),
      recordRun: async () => {},
      notifyRunEnded: async (_botId, _routine, run) => {
        ended.push(run)
      },
    })

    // 1) cancelRun: turnEnded settles the run as cancelled while sessions.cancel is pending, then cancel rejects.
    const cancelEnded: RoutineRun[] = []
    let rejectCancel!: (error: Error) => void
    const hCancel = setup({
      initialRoutines: [botRoutine],
      bots: makeBot(cancelEnded),
      onCancel: () =>
        new Promise<void>((_resolve, reject) => {
          rejectCancel = reject
        }),
    })
    const cancelSession = await hCancel.running()
    const cancelRunId = hCancel.shown.get(ID)!.activeRun!.id
    const cancelling = hCancel.manager.cancelRun(cancelRunId)
    await vi.waitFor(() => expect(hCancel.cancelledSessions).toEqual([cancelSession]), {
      timeout: 10_000,
    })

    hCancel.manager.hooks.turnEnded(cancelSession, ENDED)
    await settle()
    rejectCancel(new Error('turn already ended'))
    await cancelling
    await settle()

    expect(hCancel.store.runs.get(cancelRunId)?.status).toBe('cancelled')
    expect(hCancel.store.runs.get(cancelRunId)?.output).toBe('Done')
    expect(
      hCancel.runEvents.filter((r) => r.id === cancelRunId && !ACTIVE.has(r.status)),
    ).toHaveLength(1)
    expect(hCancel.attention).toHaveLength(0)
    expect(cancelEnded).toHaveLength(1)
    expect(cancelEnded[0]?.status).toBe('cancelled')

    // 2) reachLimit: turnEnded settles the timed-out run with output while cancel is pending, then cancel rejects.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const limitEnded: RoutineRun[] = []
      let rejectLimitCancel!: (error: Error) => void
      const hLimit = setup({
        initialRoutines: [botRoutine],
        bots: makeBot(limitEnded),
        timings: { minuteMs: 2 },
        onCancel: () =>
          new Promise<void>((_resolve, reject) => {
            rejectLimitCancel = reject
          }),
      })
      const limitSession = await hLimit.running()
      const limitRunId = hLimit.shown.get(ID)!.activeRun!.id

      await vi.advanceTimersByTimeAsync(15 * 2)
      await vi.waitFor(() => expect(hLimit.cancelledSessions).toEqual([limitSession]), {
        timeout: 10_000,
      })

      hLimit.manager.hooks.turnEnded(limitSession, { ...ENDED, output: 'Partial work' })
      await settle()
      rejectLimitCancel(new Error('transport closed'))
      await settle()

      expect(hLimit.store.runs.get(limitRunId)?.status).toBe('timed_out')
      expect(hLimit.store.runs.get(limitRunId)?.output).toBe('Partial work')
      expect(
        hLimit.runEvents.filter((r) => r.id === limitRunId && !ACTIVE.has(r.status)),
      ).toHaveLength(1)
      expect(hLimit.attention).toHaveLength(1)
      expect(limitEnded).toHaveLength(1)
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('does not resurrect runs or leak timers when delete, shutdown, turnEnded, or cancel races with botRecordPromise, and cancels post-shutdown createRun (#6889)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const botRoutine: Routine = { ...ROUTINE, botId: 'bot-1', timeLimitMinutes: 15 }
      const makeBotWithGate = (gate: Promise<void>): RoutineBotBridge => ({
        prepareRun: async (_botId, routine) => ({
          ok: true,
          scope: routine.scope,
          prompt: routine.prompt,
          agentId: routine.agentId,
          worktree: false,
          bot: {
            botId: 'bot-1',
            role: 'work',
            requestId: 'req-1',
            homeHostId: null,
            botName: 'Ops',
            botHandle: 'ops',
            sourceKind: 'routine',
          },
        }),
        recordRun: async () => {
          await gate
        },
        notifyRunEnded: async () => {},
      })

      // 1) delete() while awaiting botRecordPromise must not resurrect the run or arm an orphan timer.
      const deleteGate = deferred()
      const hDelete = setup({
        initialRoutines: [botRoutine],
        bots: makeBotWithGate(deleteGate.promise),
        timings: { minuteMs: 2 },
      })
      await hDelete.manager.load()
      await hDelete.manager.runNow(ID)
      await settle()
      await hDelete.manager.delete(ID)
      const eventsAfterDelete = hDelete.runEvents.length
      deleteGate.resolve()
      await settle()
      await vi.advanceTimersByTimeAsync(15 * 2 + 10)
      await settle()

      expect(hDelete.store.runs.size).toBe(0)
      expect(hDelete.live.size).toBe(0)
      expect(hDelete.runEvents.slice(eventsAfterDelete)).toEqual([])
      expect(hDelete.cancelledSessions).toEqual([])

      // 2) shutdown() while awaiting botRecordPromise must keep interrupted status and arm no orphan timer.
      const shutdownGate = deferred()
      const hShutdown = setup({
        initialRoutines: [botRoutine],
        bots: makeBotWithGate(shutdownGate.promise),
        timings: { minuteMs: 2 },
      })
      await hShutdown.manager.load()
      const shutdownRun = await hShutdown.manager.runNow(ID)
      await settle()
      await hShutdown.manager.shutdown()
      expect(hShutdown.store.runs.get(shutdownRun.id)?.status).toBe('interrupted')
      shutdownGate.resolve()
      await settle()
      const cancelsAfterResolve = hShutdown.cancelledSessions.length
      await vi.advanceTimersByTimeAsync(15 * 2 + 10)
      await settle()

      expect(hShutdown.store.runs.get(shutdownRun.id)?.status).toBe('interrupted')
      expect(hShutdown.cancelledSessions.length).toBe(cancelsAfterResolve)

      // 3) turnEnded while awaiting botRecordPromise must not overwrite succeeded status or arm a timer.
      const endedGate = deferred()
      const hEnded = setup({
        initialRoutines: [botRoutine],
        bots: makeBotWithGate(endedGate.promise),
        timings: { minuteMs: 2 },
      })
      await hEnded.manager.load()
      const endedRun = await hEnded.manager.runNow(ID)
      await settle()
      const endedSession = [...hEnded.live][0]!
      hEnded.manager.hooks.turnEnded(endedSession, ENDED)
      await settle()
      expect(hEnded.store.runs.get(endedRun.id)?.status).toBe('succeeded')
      endedGate.resolve()
      await settle()
      await vi.advanceTimersByTimeAsync(15 * 2 + 10)
      await settle()

      expect(hEnded.store.runs.get(endedRun.id)?.status).toBe('succeeded')
      expect(hEnded.cancelledSessions).toEqual([])

      // 4) cancelRun while awaiting botRecordPromise must not move the run back to running or arm a timer.
      const cancelGate = deferred()
      const cancelPending = deferred()
      const hCancelling = setup({
        initialRoutines: [botRoutine],
        bots: makeBotWithGate(cancelGate.promise),
        timings: { minuteMs: 2 },
        onCancel: () => cancelPending.promise,
      })
      await hCancelling.manager.load()
      const cancelRun = await hCancelling.manager.runNow(ID)
      await settle()
      const cancelPromise = hCancelling.manager.cancelRun(cancelRun.id)
      await settle()
      const runningEventsBefore = hCancelling.runEvents.filter((r) => r.status === 'running').length
      cancelGate.resolve()
      await settle()
      await vi.advanceTimersByTimeAsync(15 * 2 + 10)
      await settle()

      expect(hCancelling.runEvents.filter((r) => r.status === 'running').length).toBe(
        runningEventsBefore,
      )
      expect(hCancelling.store.runs.get(cancelRun.id)?.status).not.toBe('running')
      expect(hCancelling.cancelledSessions).toHaveLength(1)
      cancelPending.resolve()
      await cancelPromise
      await settle()

      // 5) createRun resolving after shutdown() must asynchronously cancel the newly created session.
      const hPostShutdown = setup({ initialRoutines: [ROUTINE] })
      await hPostShutdown.manager.load()
      const create = hPostShutdown.holdCreate()
      const postRun = await hPostShutdown.manager.runNow(ID)
      await settle()
      await hPostShutdown.manager.shutdown()
      create.release()
      await settle()

      expect(hPostShutdown.cancelledSessions).toEqual(['s-1'])
      expect(hPostShutdown.store.runs.get(postRun.id)?.status).toBe('interrupted')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('deduplicates concurrent delete() calls and cleans bySession mappings and timers in delete() and syncDeleteTemplate() (#6889)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      // 1) Concurrent delete(ID) calls reuse the in-flight Promise and keep deleting guard active until completion.
      const hConcurrent = setup({
        initialRoutines: [{ ...ROUTINE, timeLimitMinutes: 15 }],
        timings: { minuteMs: 2 },
      })
      await hConcurrent.running()
      const releaseRemove = hConcurrent.store.hold('remove')
      const d1 = hConcurrent.manager.delete(ID)
      const d2 = hConcurrent.manager.delete(ID)
      await settle()
      expect(hConcurrent.store.waiting('remove')).toBe(1)
      const d3 = hConcurrent.manager.delete(ID)
      await settle()
      expect(hConcurrent.store.waiting('remove')).toBe(1)
      expect(hConcurrent.deletedSessions).toEqual(['s-1'])
      await expect(hConcurrent.manager.runNow(ID)).rejects.toMatchObject({ code: 'not_found' })
      releaseRemove()
      await Promise.all([d1, d2, d3])
      await settle()

      expect(hConcurrent.events.filter((e) => e === `removed ${ID}`)).toHaveLength(1)
      await expect(hConcurrent.manager.delete(ID)).rejects.toMatchObject({ code: 'not_found' })

      // Advancing past timeLimitMinutes must not fire a leaked timer cleared during sessionGone/delete.
      await vi.advanceTimersByTimeAsync(15 * 2 + 10)
      await settle()
      expect(hConcurrent.cancelledSessions).toEqual([])

      // 2) delete() cleans bySession even when sessions.delete rejects without invoking sessionGone.
      const hFailedSessionDelete = setup({
        initialRoutines: [ROUTINE],
        onDeleteSession: async () => {
          throw new Error('session store unavailable')
        },
      })
      const stuckSession = await hFailedSessionDelete.running()
      await hFailedSessionDelete.manager.delete(ID)
      const bySessionAfterDelete = (
        hFailedSessionDelete.manager as unknown as { bySession: Map<string, string> }
      ).bySession
      expect(bySessionAfterDelete.has(stuckSession)).toBe(false)
      expect(bySessionAfterDelete.size).toBe(0)

      // 3) syncDeleteTemplate() without threadDb cleans bySession and clears timers.
      const hSyncDelete = setup({
        initialRoutines: [{ ...ROUTINE, timeLimitMinutes: 15 }],
        threads: null,
        timings: { minuteMs: 2 },
      })
      await hSyncDelete.manager.load()
      await hSyncDelete.manager.runNow(ID)
      await settle()
      const syncSession = [...hSyncDelete.live][0]!
      hSyncDelete.manager.hooks.turnStarted(syncSession)
      await settle()

      const removed = await hSyncDelete.manager.syncDeleteTemplate(ID)
      expect(removed).toBe(true)
      const bySessionAfterSync = (
        hSyncDelete.manager as unknown as { bySession: Map<string, string> }
      ).bySession
      expect(bySessionAfterSync.has(syncSession)).toBe(false)
      expect(bySessionAfterSync.size).toBe(0)
      await vi.advanceTimersByTimeAsync(15 * 2 + 10)
      await settle()
      expect(hSyncDelete.cancelledSessions).toEqual([])
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('memoizes in-flight load() so concurrent startup calls cannot overwrite newer routines and retries after failure (#6889)', async () => {
    // 1) Concurrent startup calls share one file.load() and never overwrite subsequent writes.
    let loadCalls = 0
    const loadGate = deferred()
    const file = {
      status: 'ok' as const,
      backupPath: null,
      load: async () => {
        loadCalls++
        await loadGate.promise
        return { version: 1 as const, routines: [{ ...ROUTINE }] }
      },
      save: () => {},
      flush: async () => {},
      flushWritten: async () => true,
    } as unknown as JsonFile<RoutinesFile>
    const h = setup({ file })

    const listPromise = h.manager.list()
    const upsertPromise = h.manager.syncUpsertTemplate({
      kind: 'routine',
      id: ID,
      name: 'Synced name',
      prompt: ROUTINE.prompt,
      agentId: 'claude-code',
      projectName: null,
      options: [],
      trigger: ROUTINE.trigger,
      scope: ROUTINE.scope,
      timeLimitMinutes: ROUTINE.timeLimitMinutes,
      keptRunSessions: ROUTINE.keptRunSessions,
      enabled: false,
    })
    const createPromise = h.manager.create({
      name: 'Created during load',
      prompt: 'Check health',
      agentId: 'claude-code',
      projectPath: null,
      options: [],
      trigger: ROUTINE.trigger,
      scope: ROUTINE.scope,
      timeLimitMinutes: 60,
      keptRunSessions: 100,
    })

    await settle()
    expect(loadCalls).toBe(1)
    loadGate.resolve()

    const [, upsertResult, createdView] = await Promise.all([
      listPromise,
      upsertPromise,
      createPromise,
    ])
    expect(loadCalls).toBe(1)
    expect(upsertResult.status).toBe('updated')

    const listed = (await h.manager.list()).routines
    expect(listed.find((r) => r.id === ID)?.name).toBe('Synced name')
    expect(listed.find((r) => r.id === createdView.id)?.name).toBe('Created during load')

    // Calling load() again after completion must not reload stale data from disk.
    await h.manager.load()
    expect(loadCalls).toBe(1)
    expect((await h.manager.list()).routines.find((r) => r.id === ID)?.name).toBe('Synced name')

    // 2) Failed load() clears the in-flight promise so a subsequent retry succeeds.
    let attempt = 0
    const retryFile = {
      status: 'ok' as const,
      backupPath: null,
      load: async () => {
        attempt++
        if (attempt === 1) throw new Error('disk read failed')
        return { version: 1 as const, routines: [{ ...ROUTINE }] }
      },
      save: () => {},
      flush: async () => {},
      flushWritten: async () => true,
    } as unknown as JsonFile<RoutinesFile>
    const hRetry = setup({ file: retryFile })

    const results = await Promise.allSettled([hRetry.manager.load(), hRetry.manager.list()])
    expect(results[0]?.status).toBe('rejected')
    expect(results[1]?.status).toBe('rejected')
    expect(attempt).toBe(1)

    await hRetry.manager.load()
    expect(attempt).toBe(2)
    expect((await hRetry.manager.list()).routines).toHaveLength(1)
  })

  it('persists, updates, resolves, and syncs per-routine reportPolicy (#7835)', async () => {
    const h = setup()

    // 1. Default omitted reportPolicy resolves to 'always' and unknown IDs return null.
    const defaultCreated = await h.manager.create({
      name: 'Default report',
      prompt: 'Check health',
      agentId: 'claude-code',
      projectPath: null,
      options: [],
      trigger: ROUTINE.trigger,
      scope: ROUTINE.scope,
      timeLimitMinutes: 60,
      keptRunSessions: 100,
    })
    expect(defaultCreated.reportPolicy).toBeUndefined()
    expect(h.manager.reportPolicyOf(defaultCreated.id)).toBe('always')
    expect(h.manager.reportPolicyOf('r-ffffffffffff')).toBeNull()

    // 2. Non-default policies persist on create and update; resetting to 'always' clears stored field.
    const silentCreated = await h.manager.create({
      name: 'Silent report',
      prompt: 'Update notes',
      agentId: 'claude-code',
      projectPath: null,
      options: [],
      trigger: ROUTINE.trigger,
      scope: ROUTINE.scope,
      reportPolicy: 'never',
      timeLimitMinutes: 60,
      keptRunSessions: 100,
    })
    expect(silentCreated.reportPolicy).toBe('never')
    expect(h.manager.reportPolicyOf(silentCreated.id)).toBe('never')

    const onErrorUpdated = await h.manager.update(silentCreated.id, { reportPolicy: 'on_error' })
    expect(onErrorUpdated.reportPolicy).toBe('on_error')
    expect(h.manager.reportPolicyOf(silentCreated.id)).toBe('on_error')

    const resetAlways = await h.manager.update(silentCreated.id, { reportPolicy: 'always' })
    expect(resetAlways.reportPolicy).toBeUndefined()
    expect(h.manager.reportPolicyOf(silentCreated.id)).toBe('always')

    // 3. Config sync upsert preserves non-default reportPolicy and clears default 'always'.
    const syncedId = 'r-1234567890ab'
    await h.manager.syncUpsertTemplate({
      kind: 'routine',
      id: syncedId,
      name: 'Synced quiet',
      prompt: 'Write daily log',
      agentId: 'claude-code',
      projectName: null,
      options: [],
      trigger: ROUTINE.trigger,
      scope: ROUTINE.scope,
      reportPolicy: 'on_error',
      timeLimitMinutes: 60,
      keptRunSessions: 100,
      enabled: false,
    })
    expect(h.manager.reportPolicyOf(syncedId)).toBe('on_error')

    await h.manager.syncUpsertTemplate({
      kind: 'routine',
      id: syncedId,
      name: 'Synced default',
      prompt: 'Write daily log',
      agentId: 'claude-code',
      projectName: null,
      options: [],
      trigger: ROUTINE.trigger,
      scope: ROUTINE.scope,
      reportPolicy: 'always',
      timeLimitMinutes: 60,
      keptRunSessions: 100,
      enabled: false,
    })
    expect(h.manager.reportPolicyOf(syncedId)).toBe('always')
    const listed = (await h.manager.list()).routines.find((r) => r.id === syncedId)
    expect(listed?.reportPolicy).toBeUndefined()
  })

  describe('where a synced routine came from (#1085)', () => {
    const COPY = 'r-ba9876543210'
    const SOURCE = { deviceId: 'install-a', name: 'Studio' }
    const template = {
      kind: 'routine' as const,
      id: COPY,
      name: 'Daily',
      prompt: 'Look around',
      agentId: 'claude-code' as const,
      projectName: null,
      options: [],
      trigger: ROUTINE.trigger,
      scope: ROUTINE.scope,
      timeLimitMinutes: 60 as const,
      keptRunSessions: 100 as const,
      enabled: true,
    }

    it('stays with the copy through later syncs, changes made here and a restart', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'routine-source-'))
      try {
        const file = routinesFile(dir, () => {})
        const { manager, shown } = setup({ file })
        await manager.syncUpsertTemplate({ ...template, syncedFrom: SOURCE })
        expect(shown.get(COPY)).toMatchObject({ enabled: false, syncedFrom: SOURCE })
        const other = { deviceId: 'install-c', name: 'Laptop' }
        await manager.syncUpsertTemplate({ ...template, prompt: 'Changed', syncedFrom: other })
        await manager.syncUpsertTemplate({ ...template, prompt: 'Changed again' })
        await manager.update(COPY, { enabled: true, name: 'Mine now' })
        expect(shown.get(COPY)?.syncedFrom).toEqual(SOURCE)
        await file.flush()

        const restarted = setup({ file: routinesFile(dir, () => {}) })
        expect((await restarted.manager.list()).routines).toMatchObject([
          { id: COPY, name: 'Mine now', enabled: true, syncedFrom: SOURCE },
        ])
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })

    it('is not added to a routine that is here already, nor touches its Full access', async () => {
      const scope = { level: 'commands' as const, web: false }
      const own = { ...ROUTINE, projectPath: null, botId: 'bot-a', botFullAccess: true, scope }
      const { manager, saved } = setup({ initialRoutines: [own] })
      const created = await manager.create({ ...template, projectPath: null })
      const incoming = { ...template, prompt: own.prompt, scope, syncedFrom: SOURCE }
      await manager.syncUpsertTemplate({ ...incoming, id: ID, name: 'Renamed there' })
      await manager.syncUpsertTemplate({ ...incoming, id: created.id, name: 'Renamed there' })
      expect(saved.at(-1)!.routines).toMatchObject([
        { id: ID, name: 'Renamed there', enabled: true, botFullAccess: true },
        { id: created.id, name: 'Renamed there', enabled: true },
      ])
      for (const routine of saved.at(-1)!.routines) expect(routine).not.toHaveProperty('syncedFrom')
    })

    it('takes only what reads as a source', async () => {
      const { manager } = setup({ initialRoutines: [] })
      const sources = [{ deviceId: 7, name: 'x'.repeat(10_000) }, 'Studio', undefined]
      for (const [index, syncedFrom] of sources.entries()) {
        await manager.syncUpsertTemplate({
          ...template,
          id: `r-00000000000${index}`,
          syncedFrom,
        } as Parameters<RoutinesManager['syncUpsertTemplate']>[0])
      }
      expect((await manager.list()).routines.map((routine) => routine.syncedFrom)).toEqual([
        { deviceId: null, name: null },
        undefined,
        undefined,
      ])
    })
  })

  describe('the sessions of older runs (#1004)', () => {
    const ALL = { keptRunSessions: 200, keepAllRunSessions: true } as const
    const incoming = {
      kind: 'routine' as const,
      id: ID,
      name: ROUTINE.name,
      prompt: ROUTINE.prompt,
      agentId: 'claude-code' as const,
      projectName: null,
      options: [],
      trigger: ROUTINE.trigger,
      scope: ROUTINE.scope,
      timeLimitMinutes: 60 as const,
      keptRunSessions: 10 as const,
      enabled: true,
    }
    type Harness = ReturnType<typeof setup>
    const keeping = (keptRunSessions: Routine['keptRunSessions']) =>
      setup({ initialRoutines: [{ ...ROUTINE, keptRunSessions }] })
    const stored = (h: Harness) => h.saved.at(-1)!.routines[0]!

    /** Runs the routine to its end `count` times; resolves with the runs' sessions, oldest first. */
    async function ran(h: Harness, count: number): Promise<string[]> {
      const sessions: string[] = []
      for (let i = 0; i < count; i++) {
        await h.manager.runNow(ID)
        await settle()
        const sessionId = [...h.live].at(-1)!
        h.manager.hooks.turnEnded(sessionId, ENDED)
        await settle()
        sessions.push(sessionId)
      }
      return sessions
    }

    it('go beyond the number it keeps, which those that must stay do not count to', async () => {
      const h = keeping(10)
      const [oldest, older, newer] = await ran(h, 3)
      h.held.add(oldest!).add(newer!)
      await ran(h, 9)
      expect(h.deletedSessions).toEqual([])
      // One that still works is not among the ten either.
      await h.manager.runNow(ID)
      await settle()
      expect(h.deletedSessions).toEqual([])
      h.manager.hooks.turnEnded([...h.live].at(-1)!, ENDED)
      await settle()
      expect(h.deletedSessions).toEqual([older])
    })

    it('all stay once the user keeps all, until the user picks a number again', async () => {
      const h = keeping(10)
      await h.manager.update(ID, ALL)
      const sessions = await ran(h, 205)
      expect(h.deletedSessions).toEqual([])
      expect(stored(h)).toMatchObject(ALL)
      await h.manager.update(ID, { keptRunSessions: 10 })
      expect(h.deletedSessions).toEqual(sessions.slice(0, 195))
      expect(stored(h)).toMatchObject({ keptRunSessions: 10 })
      expect(stored(h)).not.toHaveProperty('keepAllRunSessions')
    })

    it('stay when the user pins one, or keeps all, while others go', async () => {
      const changes: ((h: Harness, next: string) => unknown)[] = [
        (h, next) => h.held.add(next),
        (h) => h.manager.update(ID, ALL),
      ]
      const left = await Promise.all(
        changes.map(async (change) => {
          const h: Harness = setup({
            initialRoutines: [{ ...ROUTINE, keptRunSessions: 25 }],
            onDeleteSession: async () => {
              if (h.deletedSessions.length === 1) await change(h, sessions[1]!)
            },
          })
          const sessions = await ran(h, 14)
          await h.manager.update(ID, { keptRunSessions: 10 })
          return sessions.filter((id) => !h.deletedSessions.includes(id)).slice(0, 4)
        }),
      )
      expect(left).toEqual([
        ['s-2', 's-5', 's-6', 's-7'],
        ['s-2', 's-3', 's-4', 's-5'],
      ])
    })

    it('all stay until the user agrees to fewer from another computer, over a restart too', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'routine-kept-'))
      try {
        const seed = routinesFile(dir, () => {})
        await seed.load()
        seed.save({ version: 1, routines: [{ ...ROUTINE, keptRunSessions: 25 }] })
        await seed.flush()
        const h = setup({ file: routinesFile(dir, () => {}) })
        const sessions = await ran(h, 12)
        await h.manager.syncUpsertTemplate({ ...incoming, prompt: 'Changed there' })
        const asks = { prompt: 'Changed there', keptRunSessions: 25, syncedKeptRunSessions: 10 }
        expect(h.shown.get(ID)).toMatchObject(asks)
        sessions.push(...(await ran(h, 1)))
        expect(h.deletedSessions).toEqual([])
        await h.manager.shutdown()

        const restarted = setup({
          file: routinesFile(dir, () => {}),
          threads: h.store as unknown as ThreadStore,
          live: h.live,
        })
        expect((await restarted.manager.list()).routines).toMatchObject([asks])
        // The other computer sends it again, as with its next change.
        await restarted.manager.syncUpsertTemplate({ ...incoming, prompt: 'Changed there' })
        sessions.push(...(await ran(restarted, 1)))
        expect(restarted.shown.get(ID)).toMatchObject(asks)
        expect(restarted.deletedSessions).toEqual([])

        await restarted.manager.update(ID, { keptRunSessions: 10 })
        expect(restarted.deletedSessions).toEqual(sessions.slice(0, 4))
        expect(restarted.shown.get(ID)).toMatchObject({ keptRunSessions: 10 })
        expect(restarted.shown.get(ID)).not.toHaveProperty('syncedKeptRunSessions')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })

    it('stay as before when the user declines, which the other computers get back', async () => {
      const h = keeping(25)
      await ran(h, 12)
      await h.manager.syncUpsertTemplate(incoming)
      // What it sends meanwhile is what it was sent, so that no computer changes it back.
      const [waiting] = await h.manager.listRawForSync()
      expect(waiting).toMatchObject({ keptRunSessions: 10 })
      expect(waiting).not.toHaveProperty('syncedKeptRunSessions')

      await h.manager.update(ID, { keptRunSessions: 25 })
      await ran(h, 1)
      expect(h.deletedSessions).toEqual([])
      expect(stored(h)).not.toHaveProperty('syncedKeptRunSessions')
      expect(await h.manager.listRawForSync()).toMatchObject([{ keptRunSessions: 25 }])
    })

    it.each([
      ['more', 12, { keptRunSessions: 100 }],
      ['all', 12, ALL],
      ['fewer where it has none', 0, { keptRunSessions: 10 }],
    ] as const)('take %s from another computer without asking', async (_, runs, kept) => {
      const h = keeping(25)
      await ran(h, runs)
      await h.manager.syncUpsertTemplate({ ...incoming, ...kept })
      expect(stored(h)).toMatchObject(kept)
      expect(stored(h)).not.toHaveProperty('syncedKeptRunSessions')
    })

    it('are asked about when they cannot be counted, or the routine was lost here', async () => {
      for (const routine of [{ ...ROUTINE, keptRunSessions: 25 as const }, null]) {
        const uncounted = setup({ initialRoutines: routine ? [routine] : [] })
        await uncounted.manager.load()
        uncounted.store.failNext = 'stats'
        await uncounted.manager.syncUpsertTemplate(incoming)
        const kept = routine ? { keptRunSessions: 25 } : ALL
        expect(stored(uncounted)).toMatchObject({ ...kept, syncedKeptRunSessions: 10 })
      }

      const h = keeping(25)
      await ran(h, 12)
      const threads = h.store as unknown as ThreadStore
      const lost = setup({ initialRoutines: [], threads, live: h.live })
      await lost.manager.syncUpsertTemplate(incoming)
      expect(stored(lost)).toMatchObject({ ...ALL, syncedKeptRunSessions: 10, enabled: false })
      await ran(lost, 1)
      expect(lost.deletedSessions).toEqual([])
    })

    it('all stay when a version that knows only numbers sends its highest back', async () => {
      const h = setup({ initialRoutines: [{ ...ROUTINE, ...ALL }] })
      await h.manager.syncUpsertTemplate({ ...incoming, name: 'There', keptRunSessions: 200 })
      expect(stored(h)).toMatchObject({ name: 'There', ...ALL })
      await h.manager.update(ID, { name: 'On a phone', keptRunSessions: 200 })
      expect(stored(h)).toMatchObject({ name: 'On a phone', ...ALL })
      // The same number from a version that knows both is the user's choice.
      const most = { keptRunSessions: 200, keepAllRunSessions: false } as const
      await h.manager.update(ID, most)
      expect(stored(h)).toMatchObject(most)
      expect(await h.manager.listRawForSync()).toMatchObject([most])
    })

    it('are asked about again when such a version goes from a smaller number to its highest', async () => {
      const h = setup({ initialRoutines: [{ ...ROUTINE, ...ALL }] })
      await ran(h, 1)
      for (const keptRunSessions of [50, 200] as const) {
        await h.manager.syncUpsertTemplate({ ...incoming, keptRunSessions })
        expect(stored(h)).toMatchObject({ ...ALL, syncedKeptRunSessions: keptRunSessions })
        // Sent back as the smaller one, it would have that version remove sessions at once.
        expect(await h.manager.listRawForSync()).toMatchObject([{ keptRunSessions }])
      }
    })

    describe('once another computer deletes the routine (#1312)', () => {
      const next = nextRuns(ROUTINE.trigger.schedule, NOW, { count: 1 })[0]!.at

      it('stay when they must, as sessions of the user, and go with the routine otherwise', async () => {
        const h = keeping(10)
        const [oldest, untouched, latest] = await ran(h, 3)
        h.held.add(oldest!).add(latest!)
        h.manager.start()
        expect(await h.manager.syncDeleteTemplate(ID)).toBe(true)
        expect(h.deletedSessions).toEqual([untouched])
        expect([...h.keptSessions]).toEqual([
          [latest, ROUTINE.name],
          [oldest, ROUTINE.name],
        ])
        expect((await h.manager.list()).routines).toEqual([])
        expect(h.saved.at(-1)?.routines).toEqual([])
        expect(h.store.runs.size).toBe(0)
        h.advance(next)
        await settle()
        expect(h.createdRuns).toHaveLength(3)
      })

      it('deletes untouched runs when settledRunHold is omitted and only mustStay is given', async () => {
        const h = keeping(10)
        delete h.sessions.settledRunHold
        const [oldest, untouched, latest] = await ran(h, 3)
        h.held.add(oldest!).add(latest!)
        expect(await h.manager.syncDeleteTemplate(ID)).toBe(true)
        expect(h.deletedSessions).toEqual([untouched])
        expect([...h.keptSessions]).toEqual([
          [latest, ROUTINE.name],
          [oldest, ROUTINE.name],
        ])
      })

      it('keep only the opened ones of a routine turned off before', async () => {
        const h = setup({
          summaryOf: () => ({ routine: { routineId: ID } }) as unknown as SessionSummary,
        })
        const [unopened, opened, openedLater] = await ran(h, 3)
        await runViewed(h.manager, h.sessions, opened!)
        const off = await h.manager.update(ID, { enabled: false })
        expect(off.unseen).toEqual({ failed: 0, ended: 0 })
        expect(off.lastRun?.seen).toBe(true)
        await runViewed(h.manager, h.sessions, openedLater!)
        await h.manager.syncDeleteTemplate(ID)
        expect(h.deletedSessions).toEqual([unopened])
        expect([...h.keptSessions.keys()].sort()).toEqual([opened, openedLater].sort())
      })

      it('all go when the user deletes it here, whatever they hold', async () => {
        const h = keeping(10)
        const sessions = await ran(h, 2)
        for (const sessionId of sessions) h.held.add(sessionId)
        await h.manager.delete(ID)
        expect(h.deletedSessions).toEqual(sessions.reverse())
        expect(h.keptSessions.size).toBe(0)
      })

      it('are saved as sessions of the user before the routine goes', async () => {
        let writable = false
        const h: Harness = setup({ flushSessions: () => writable })
        const [kept, untouched] = await ran(h, 2)
        h.held.add(kept!)
        await expect(h.manager.syncDeleteTemplate(ID)).rejects.toThrow()
        expect([...h.keptSessions.keys()]).toEqual([kept])
        expect((await h.manager.list()).routines).toHaveLength(1)
        expect(h.store.runs.size).toBe(2)

        // The next try finds one that is no run's session any more, and leaves it alone.
        writable = true
        h.held.clear()
        await h.manager.syncDeleteTemplate(ID)
        expect(h.deletedSessions).toEqual([untouched])
        expect((await h.manager.list()).routines).toEqual([])
      })

      it('keep a run that was still at work when deletion started', async () => {
        const h = setup()
        const sessionId = await h.running()
        await h.manager.syncDeleteTemplate(ID)
        expect(h.stoppedSessions).toEqual([sessionId])
        expect([...h.keptSessions.keys()]).toEqual([sessionId])
        expect(h.deletedSessions).toEqual([])
        expect(h.store.runs.size).toBe(0)
        h.manager.hooks.turnEnded(sessionId, ENDED)
        await settle()
        expect(h.store.runs.size).toBe(0)
      })

      it('end a stopped run as cancelled when the routine cannot go yet', async () => {
        const h = setup({ flushSessions: () => false })
        const sessionId = await h.running()
        await expect(h.manager.syncDeleteTemplate(ID)).rejects.toThrow()
        await settle()
        expect(h.shown.get(ID)).toMatchObject({
          activeRun: null,
          lastRun: { status: 'cancelled', sessionId },
        })
      })

      it('wait for a published start before keeping the session once', async () => {
        const start = deferred()
        const h = setup({ onCreated: () => start.promise })
        await h.manager.load()
        await h.manager.runNow(ID)
        await settle()
        const [sessionId] = h.live
        const deleting = h.manager.syncDeleteTemplate(ID)
        await settle()
        expect(h.createdRuns[0]?.signal?.aborted).toBe(false)
        expect(h.keptSessions.size).toBe(0)
        expect(h.deletedSessions).toEqual([])
        expect(h.store.runs.size).toBe(1)
        start.resolve()
        await deleting
        expect([...h.keptSessions.keys()]).toEqual([sessionId])
        expect(h.live.size).toBe(0)
        expect((await h.manager.list()).routines).toEqual([])
      })

      it('stay when they could not be deleted, since nothing else lists them', async () => {
        const h = setup({
          onDeleteSession: () => {
            throw new Error('The agent refused')
          },
        })
        const sessions = await ran(h, 1)
        await h.manager.syncDeleteTemplate(ID)
        expect([...h.keptSessions.keys()]).toEqual(sessions)
        expect((await h.manager.list()).routines).toEqual([])
      })

      const ofBot = (calls: Partial<RoutineBotBridge>) => ({
        initialRoutines: [{ ...ROUTINE, botId: 'bot-1' }],
        bots: {
          prepareRun: async (_, routine) => ({
            ok: true,
            scope: routine.scope,
            prompt: routine.prompt,
            agentId: routine.agentId,
            worktree: false,
            bot: {
              botId: 'bot-1',
              role: 'work',
              requestId: 'req-1',
              homeHostId: null,
              botName: 'Ops',
              botHandle: 'ops',
              sourceKind: 'routine',
            },
          }),
          recordRun: async () => {},
          notifyRunEnded: async () => {},
          ...calls,
        } satisfies RoutineBotBridge,
      })

      it('no longer work for their Bot when they are asked about', async () => {
        const steps: string[] = []
        const h: Harness = setup({
          ...ofBot({
            notifyRunEnded: async (_, __, run) => {
              steps.push(run.status)
              h.held.clear()
            },
          }),
          onStop: () => void steps.push('stopped'),
          onDeleteSession: () => void steps.push('deleted'),
        })
        h.held.add(await h.running())
        await h.manager.syncDeleteTemplate(ID)
        expect(steps).toEqual(['stopped', 'cancelled'])
        expect(h.keptSessions.size).toBe(1)
      })

      it('are only asked about when their run ended before its start was over', async () => {
        for (const written of [true, false]) {
          const recorded = deferred()
          const h = setup(ofBot({ recordRun: () => recorded.promise }))
          const sessionId = await h.running()
          h.manager.hooks.turnEnded(sessionId, ENDED)
          if (written) h.held.add(sessionId)
          const goOn = h.store.hold('page')
          const deleting = h.manager.syncDeleteTemplate(ID)
          await settle()
          recorded.resolve()
          await settle()
          expect(h.deletedSessions).toEqual([])
          goOn()
          await deleting
          expect([...h.keptSessions.keys()]).toEqual(written ? [sessionId] : [])
          expect(h.deletedSessions).toEqual(written ? [] : [sessionId])
        }
      })
    })
  })

  it('disableForBot disables all bound routines, stops timers, flushes to disk, and keeps other routines active (#7773)', async () => {
    const rMoved1: Routine = {
      ...ROUTINE,
      id: 'r-111111111111',
      name: 'Moved 1',
      botId: 'bot-moved',
      trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: NOW } },
    }
    const rMoved2: Routine = {
      ...ROUTINE,
      id: 'r-222222222222',
      name: 'Moved 2',
      botId: 'bot-moved',
      trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: NOW } },
    }
    const rMovedAlreadyOff: Routine = {
      ...ROUTINE,
      id: 'r-333333333333',
      name: 'Moved Off',
      botId: 'bot-moved',
      enabled: false,
      trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: NOW } },
    }
    const rOther: Routine = {
      ...ROUTINE,
      id: 'r-444444444444',
      name: 'Other Bot',
      botId: 'bot-other',
      trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: NOW } },
    }
    const saved: RoutinesFile[] = []
    let flushCount = 0
    const file = {
      status: 'ok',
      backupPath: null,
      load: async () => ({
        version: 1,
        routines: [rMoved1, rMoved2, rMovedAlreadyOff, rOther].map((r) => ({ ...r })),
      }),
      save: (data: RoutinesFile) => saved.push(structuredClone(data)),
      flush: async () => {
        flushCount += 1
      },
      flushWritten: async () => {
        flushCount += 1
        return true
      },
    } as unknown as JsonFile<RoutinesFile>
    const preparedBots: string[] = []
    const h = setup({
      file,
      bots: {
        prepareRun: async (botId, routine) => {
          preparedBots.push(botId)
          if (botId === 'bot-moved') {
            return {
              ok: false,
              reason: `Assigned Bot (${botId}) no longer exists.`,
              skipReason: 'bot_unavailable',
            }
          }
          return {
            ok: true,
            scope: routine.scope,
            prompt: routine.prompt,
            bot: { botId, botName: 'Other', botHandle: 'other', homeHostId: null, role: 'work' },
          }
        },
        recordRun: async () => {},
        notifyRunEnded: async () => {},
      },
    })
    await h.manager.load()
    h.manager.start()

    await h.manager.disableForBot('bot-moved')
    expect(flushCount).toBe(1)
    expect(h.shown.get(rMoved1.id)?.enabled).toBe(false)
    expect(h.shown.get(rMoved1.id)?.state).toBe('off')
    expect(h.shown.get(rMoved1.id)?.nextRunAt).toBeNull()
    expect(h.shown.get(rMoved2.id)?.enabled).toBe(false)
    expect(h.shown.get(rMoved2.id)?.state).toBe('off')
    expect(h.shown.get(rMoved2.id)?.nextRunAt).toBeNull()

    const latestSaved = saved.at(-1)?.routines ?? []
    expect(latestSaved.find((r) => r.id === rMoved1.id)?.enabled).toBe(false)
    expect(latestSaved.find((r) => r.id === rMoved2.id)?.enabled).toBe(false)
    expect(latestSaved.find((r) => r.id === rMovedAlreadyOff.id)?.enabled).toBe(false)
    expect(latestSaved.find((r) => r.id === rOther.id)?.enabled).toBe(true)

    const listed = (await h.manager.list()).routines
    expect(listed.find((r) => r.id === rOther.id)?.nextRunAt).not.toBeNull()

    // Advancing past the next scheduled tick triggers only rOther, never bot-moved.
    h.advance(NOW + 60 * 60_000)
    await settle()
    expect(preparedBots).toEqual(['bot-other'])
    expect(h.runEvents.filter((run) => run.reason === 'bot_unavailable')).toEqual([])
    await h.manager.shutdown()
  })

  it('disableForBot cancels queued and pre-session starting runs before prepareRun executes (#7773)', async () => {
    const busyIds = Array.from({ length: WORKING_RUNS }, (_, i) => `r-aaaa0000000${i + 1}`)
    const busyRoutines: Routine[] = busyIds.map((id, i) => ({
      ...ROUTINE,
      id,
      name: `Busy ${i + 1}`,
      enabled: false,
    }))
    const queuedBotRoutine: Routine = {
      ...ROUTINE,
      id: 'r-bbbb00000001',
      name: 'Queued Bot Routine',
      botId: 'bot-moved',
      trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: NOW } },
    }
    const startingBotRoutine: Routine = {
      ...ROUTINE,
      id: 'r-bbbb00000002',
      name: 'Starting Bot Routine',
      botId: 'bot-moved-2',
      trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: NOW } },
    }

    // 1. Queued run behind WORKING_RUNS busy sessions is cancelled synchronously before startNext().
    const preparedQueued: string[] = []
    const hQueued = setup({
      initialRoutines: [...busyRoutines, queuedBotRoutine],
      bots: {
        prepareRun: async (botId) => {
          preparedQueued.push(botId)
          return {
            ok: false,
            reason: `Assigned Bot (${botId}) no longer exists.`,
            skipReason: 'bot_unavailable',
          }
        },
        recordRun: async () => {},
        notifyRunEnded: async () => {},
      },
    })
    await hQueued.manager.load()
    hQueued.manager.start()
    for (const busyId of busyIds) {
      await hQueued.manager.runNow(busyId)
    }
    await settle()
    const busySessions = hQueued.createdRuns.map((_, i) => `s-${i + 1}`)
    expect(busySessions).toHaveLength(WORKING_RUNS)

    // Advance clock so queuedBotRoutine comes due while all WORKING_RUNS slots are occupied.
    hQueued.advance(NOW + 60 * 60_000)
    await settle()
    const queuedRun = [...hQueued.store.runs.values()].find(
      (run) => run.routineId === queuedBotRoutine.id,
    )
    expect(queuedRun?.status).toBe('queued')

    // Disabling the Bot cancels the queued run immediately so freeing slots never invokes prepareRun.
    await hQueued.manager.disableForBot('bot-moved')
    for (const sid of busySessions) {
      hQueued.manager.hooks.turnEnded(sid, ENDED)
    }
    await settle()
    expect(preparedQueued).toEqual([])
    expect(hQueued.store.runs.get(queuedRun!.id)?.status).toBe('cancelled')
    expect(hQueued.runEvents.filter((run) => run.reason === 'bot_unavailable')).toEqual([])
    await hQueued.manager.shutdown()

    // 2. Pre-session starting run awaiting stale limit refresh aborts before prepareRun.
    const limitGate = deferred()
    const preparedStarting: string[] = []
    const hStarting = setup({
      initialRoutines: [startingBotRoutine],
      readLimits: async () => {
        await limitGate.promise
      },
      bots: {
        prepareRun: async (botId) => {
          preparedStarting.push(botId)
          return {
            ok: false,
            reason: `Assigned Bot (${botId}) no longer exists.`,
            skipReason: 'bot_unavailable',
          }
        },
        recordRun: async () => {},
        notifyRunEnded: async () => {},
      },
    })
    await hStarting.manager.load()
    hStarting.manager.start()

    hStarting.advance(NOW + 60 * 60_000)
    await settle()
    const startingRun = [...hStarting.store.runs.values()].find(
      (run) => run.routineId === startingBotRoutine.id,
    )
    expect(startingRun?.status).toBe('starting')

    await hStarting.manager.disableForBot('bot-moved-2')
    limitGate.resolve()
    await settle()
    expect(preparedStarting).toEqual([])
    expect(hStarting.store.runs.get(startingRun!.id)?.status).toBe('cancelled')
    expect(hStarting.runEvents.filter((run) => run.reason === 'bot_unavailable')).toEqual([])
    await hStarting.manager.shutdown()
  })

  it('forwards Bot-approved permissionMode and level while keeping routine readRoots stripped (#6948)', async () => {
    const recorded: Parameters<RoutineBotBridge['recordRun']>[0][] = []
    const workspaceRoutine: Routine = {
      ...ROUTINE,
      id: 'r-bot-ws-full',
      name: 'Workspace Full Access',
      botId: 'bot-1',
      projectPath: null,
      readRoots: ['/outside/extra'],
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    }
    const cappedRoutine: Routine = {
      ...ROUTINE,
      id: 'r-bot-write-cap',
      name: 'Write Grant Capped',
      botId: 'bot-1',
      projectPath: '/p',
      readRoots: ['/outside/extra'],
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    }
    const bots: RoutineBotBridge = {
      prepareRun: async (_botId, routine) => ({
        ok: true,
        scope:
          routine.id === workspaceRoutine.id
            ? { level: 'commands', web: false }
            : { level: 'edit', web: false },
        permissionMode: routine.id === workspaceRoutine.id ? 'full-access' : 'accept-edits',
        level: routine.id === workspaceRoutine.id ? 'full' : 'write',
        prompt: routine.prompt,
        agentId: routine.agentId,
        workspace: routine.projectPath === null,
        workspaceDir: routine.projectPath === null ? '/bot-workspace' : undefined,
        worktree: routine.projectPath !== null,
        bot: {
          botId: 'bot-1',
          role: 'work',
          requestId: `req-${routine.id}`,
          homeHostId: null,
          botName: 'Ops',
          botHandle: 'ops',
          sourceKind: 'routine',
        },
      }),
      recordRun: async (params) => {
        recorded.push(params)
      },
      notifyRunEnded: async () => {},
    }

    const h = setup({
      initialRoutines: [workspaceRoutine, cappedRoutine],
      bots,
    })
    await h.manager.load()

    await h.manager.runNow(workspaceRoutine.id)
    await h.manager.runNow(cappedRoutine.id)
    await settle()

    expect(h.createdRuns).toHaveLength(2)
    expect(h.createdRuns[0]).toMatchObject({
      projectPath: '/bot-workspace',
      permissionMode: 'full-access',
    })
    expect(h.createdRuns[0]?.readRoots).toBeUndefined()

    expect(h.createdRuns[1]).toMatchObject({
      projectPath: '/p',
      permissionMode: 'accept-edits',
    })
    expect(h.createdRuns[1]?.readRoots).toBeUndefined()

    expect(recorded.find((r) => r.routine.id === workspaceRoutine.id)?.level).toBe('full')
    expect(recorded.find((r) => r.routine.id === cappedRoutine.id)?.level).toBe('write')
    await h.manager.shutdown()
  })

  it('honors live.intent cancelled in turnEnded regardless of error or stopReason (#8311)', async () => {
    const botRoutine: Routine = { ...ROUTINE, botId: 'bot-1' }
    const makeBot = (ended: RoutineRun[]): RoutineBotBridge => ({
      prepareRun: async (_botId, routine) => ({
        ok: true,
        scope: routine.scope,
        prompt: routine.prompt,
        agentId: routine.agentId,
        worktree: false,
        bot: {
          botId: 'bot-1',
          role: 'work',
          requestId: 'req-1',
          homeHostId: null,
          botName: 'Ops',
          botHandle: 'ops',
          sourceKind: 'routine',
        },
      }),
      recordRun: async () => {},
      notifyRunEnded: async (_botId, _routine, run) => {
        ended.push(run)
      },
    })

    const cases: { name: string; result: RunTurnResult }[] = [
      {
        name: 'error outcome (abort/kill error with null stopReason)',
        result: {
          stopReason: null,
          error: { message: 'Process terminated by SIGTERM' },
          output: 'Partial output',
          usage: { total: 150, input: 120, output: 30, thought: null, cacheRead: 0, cacheWrite: 0 },
          changedFiles: ['src/index.ts'],
        },
      },
      {
        name: 'failed outcome (non-cancelled stopReason)',
        result: {
          stopReason: 'max_tokens',
          error: null,
          output: 'Truncated',
          usage: null,
          changedFiles: [],
        },
      },
      {
        name: 'failed outcome (null stopReason without error)',
        result: {
          stopReason: null,
          error: null,
          output: null,
          usage: null,
          changedFiles: [],
        },
      },
      {
        name: 'cancelled outcome (stopReason cancelled)',
        result: {
          stopReason: 'cancelled',
          error: null,
          output: 'Stopped cleanly',
          usage: null,
          changedFiles: [],
        },
      },
      {
        name: 'cancelled outcome with error',
        result: {
          stopReason: 'cancelled',
          error: { message: 'Request aborted' },
          output: null,
          usage: null,
          changedFiles: [],
        },
      },
      {
        name: 'ended outcome (stopReason end_turn)',
        result: {
          stopReason: 'end_turn',
          error: null,
          output: 'Finished right as cancel fired',
          usage: null,
          changedFiles: [],
        },
      },
    ]

    for (const testCase of cases) {
      const botEnded: RoutineRun[] = []
      const h = setup({
        initialRoutines: [botRoutine],
        bots: makeBot(botEnded),
        onCancel: (sessionId, manager) => {
          manager.hooks.turnEnded(sessionId, testCase.result)
        },
      })
      const sessionId = await h.running()
      const runId = h.shown.get(ID)!.activeRun!.id

      await h.manager.cancelRun(runId)
      await settle()

      const stored = h.store.runs.get(runId)
      expect(stored?.status, testCase.name).toBe('cancelled')
      expect(stored?.error, testCase.name).toBeNull()
      expect(stored?.stopReason, testCase.name).toBe(testCase.result.stopReason)
      expect(stored?.output, testCase.name).toBe(testCase.result.output)
      expect(stored?.usage, testCase.name).toEqual(testCase.result.usage)
      expect(stored?.changedFiles, testCase.name).toEqual(testCase.result.changedFiles)
      expect(h.shown.get(ID)?.activeRun, testCase.name).toBeNull()
      expect(h.shown.get(ID)?.lastRun?.status, testCase.name).toBe('cancelled')
      expect(h.shown.get(ID)?.unseen.failed, testCase.name).toBe(0)
      expect(h.attention, testCase.name).toEqual([])
      expect(botEnded, testCase.name).toHaveLength(1)
      expect(botEnded[0]?.status, testCase.name).toBe('cancelled')
      expect(botEnded[0]?.error, testCase.name).toBeNull()
      expect(h.cancelledSessions, testCase.name).toEqual([sessionId])
      await h.manager.shutdown()
    }

    // Cancelling while waiting for permission approval also settles as cancelled when turnEnded reports an error.
    const waitBotEnded: RoutineRun[] = []
    const hWaiting = setup({
      initialRoutines: [botRoutine],
      bots: makeBot(waitBotEnded),
      onCancel: (sessionId, manager) => {
        manager.hooks.waiting(sessionId, false)
        manager.hooks.turnEnded(sessionId, {
          stopReason: null,
          error: { message: 'Permission cancelled' },
          output: null,
          usage: null,
          changedFiles: [],
        })
      },
    })
    const waitSession = await hWaiting.running()
    hWaiting.manager.hooks.waiting(waitSession, true, 'Write file')
    await settle()
    expect(hWaiting.shown.get(ID)?.activeRun?.status).toBe('waiting')
    const waitRunId = hWaiting.shown.get(ID)!.activeRun!.id
    hWaiting.attention.length = 0

    await hWaiting.manager.cancelRun(waitRunId)
    await settle()
    expect(hWaiting.store.runs.get(waitRunId)?.status).toBe('cancelled')
    expect(hWaiting.store.runs.get(waitRunId)?.error).toBeNull()
    expect(hWaiting.shown.get(ID)?.unseen.failed).toBe(0)
    expect(hWaiting.attention).toEqual([])
    expect(waitBotEnded).toHaveLength(1)
    expect(waitBotEnded[0]?.status).toBe('cancelled')
    await hWaiting.manager.shutdown()
  })

  it('preserves genuine failures, normal outcomes, and timed_out precedence in turnEnded (#8311)', async () => {
    const botRoutine: Routine = { ...ROUTINE, botId: 'bot-1', timeLimitMinutes: 15 }
    const makeBot = (ended: RoutineRun[]): RoutineBotBridge => ({
      prepareRun: async (_botId, routine) => ({
        ok: true,
        scope: routine.scope,
        prompt: routine.prompt,
        agentId: routine.agentId,
        worktree: false,
        bot: {
          botId: 'bot-1',
          role: 'work',
          requestId: 'req-1',
          homeHostId: null,
          botName: 'Ops',
          botHandle: 'ops',
          sourceKind: 'routine',
        },
      }),
      recordRun: async () => {},
      notifyRunEnded: async (_botId, _routine, run) => {
        ended.push(run)
      },
    })

    // 1) Genuine error without cancelRun records failed, preserves error, emits attention, and increments unseen.failed.
    const errEnded: RoutineRun[] = []
    const hErr = setup({ initialRoutines: [botRoutine], bots: makeBot(errEnded) })
    const errSession = await hErr.running()
    const errRunId = hErr.shown.get(ID)!.activeRun!.id
    hErr.manager.hooks.turnEnded(errSession, {
      stopReason: null,
      error: { message: 'Upstream 500' },
      output: null,
      usage: null,
      changedFiles: [],
    })
    await settle()
    expect(hErr.store.runs.get(errRunId)?.status).toBe('failed')
    expect(hErr.store.runs.get(errRunId)?.error).toEqual({ message: 'Upstream 500' })
    expect(hErr.shown.get(ID)?.unseen.failed).toBe(1)
    expect(hErr.attention).toEqual([`routine-ended ${errSession}`])
    expect(errEnded).toHaveLength(1)
    expect(errEnded[0]?.status).toBe('failed')
    await hErr.manager.shutdown()

    // 2) Non-end_turn / non-cancelled stopReason without cancelRun records failed.
    const maxTokensEnded: RoutineRun[] = []
    const hMaxTokens = setup({ initialRoutines: [botRoutine], bots: makeBot(maxTokensEnded) })
    const maxTokensSession = await hMaxTokens.running()
    const maxTokensRunId = hMaxTokens.shown.get(ID)!.activeRun!.id
    hMaxTokens.manager.hooks.turnEnded(maxTokensSession, {
      stopReason: 'max_tokens',
      error: null,
      output: 'Partial answer',
      usage: null,
      changedFiles: [],
    })
    await settle()
    expect(hMaxTokens.store.runs.get(maxTokensRunId)?.status).toBe('failed')
    expect(hMaxTokens.shown.get(ID)?.unseen.failed).toBe(1)
    expect(hMaxTokens.attention).toEqual([`routine-ended ${maxTokensSession}`])
    expect(maxTokensEnded[0]?.status).toBe('failed')
    await hMaxTokens.manager.shutdown()

    // 3) Normal end_turn without cancelRun records succeeded.
    const okEnded: RoutineRun[] = []
    const hOk = setup({ initialRoutines: [botRoutine], bots: makeBot(okEnded) })
    const okSession = await hOk.running()
    const okRunId = hOk.shown.get(ID)!.activeRun!.id
    hOk.manager.hooks.turnEnded(okSession, ENDED)
    await settle()
    expect(hOk.store.runs.get(okRunId)?.status).toBe('succeeded')
    expect(hOk.shown.get(ID)?.unseen.failed).toBe(0)
    expect(hOk.attention).toEqual([`routine-ended ${okSession}`])
    expect(okEnded[0]?.status).toBe('succeeded')
    await hOk.manager.shutdown()

    // 4) Direct session cancellation (stopReason: cancelled without cancelRun) still records cancelled.
    const directCancelEnded: RoutineRun[] = []
    const hDirect = setup({ initialRoutines: [botRoutine], bots: makeBot(directCancelEnded) })
    const directSession = await hDirect.running()
    const directRunId = hDirect.shown.get(ID)!.activeRun!.id
    hDirect.manager.hooks.turnEnded(directSession, {
      stopReason: 'cancelled',
      error: null,
      output: null,
      usage: null,
      changedFiles: [],
    })
    await settle()
    expect(hDirect.store.runs.get(directRunId)?.status).toBe('cancelled')
    expect(hDirect.shown.get(ID)?.unseen.failed).toBe(0)
    expect(hDirect.attention).toEqual([])
    expect(directCancelEnded[0]?.status).toBe('cancelled')
    await hDirect.manager.shutdown()

    // 5) Timeout precedence: timed_out holds even if turnEnded reports an error or cancelRun races after reachLimit.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const timeoutEnded: RoutineRun[] = []
      const cancelGate = deferred()
      const hTimeout = setup({
        initialRoutines: [botRoutine],
        bots: makeBot(timeoutEnded),
        timings: { minuteMs: 2 },
        onCancel: () => cancelGate.promise,
      })
      const timeoutSession = await hTimeout.running()
      const timeoutRunId = hTimeout.shown.get(ID)!.activeRun!.id

      await vi.advanceTimersByTimeAsync(15 * 2)
      await vi.waitFor(() => expect(hTimeout.cancelledSessions).toEqual([timeoutSession]), {
        timeout: 10_000,
      })

      // A concurrent user cancelRun while timeout cancellation is in flight must not overwrite timed_out.
      const racingCancel = hTimeout.manager.cancelRun(timeoutRunId)
      hTimeout.manager.hooks.turnEnded(timeoutSession, {
        stopReason: null,
        error: { message: 'Aborted on timeout' },
        output: 'Partial output',
        usage: null,
        changedFiles: [],
      })
      cancelGate.resolve()
      await racingCancel
      await settle()

      expect(hTimeout.store.runs.get(timeoutRunId)?.status).toBe('timed_out')
      expect(hTimeout.store.runs.get(timeoutRunId)?.error).toEqual({
        message: 'Aborted on timeout',
      })
      expect(hTimeout.shown.get(ID)?.unseen.failed).toBe(1)
      expect(hTimeout.attention).toEqual([`routine-ended ${timeoutSession}`])
      expect(timeoutEnded).toHaveLength(1)
      expect(timeoutEnded[0]?.status).toBe('timed_out')
      await hTimeout.manager.shutdown()
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
})

describe('sessions of old runs (#9640)', () => {
  const SYNCED: HostSyncRoutineItem = {
    kind: 'routine',
    id: ID,
    name: ROUTINE.name,
    prompt: ROUTINE.prompt,
    agentId: 'claude-code',
    projectName: null,
    options: [],
    trigger: ROUTINE.trigger,
    scope: ROUTINE.scope,
    timeLimitMinutes: ROUTINE.timeLimitMinutes,
    keptRunSessions: 100,
    enabled: false,
  }

  /** A routine with `count` ended runs, whose sessions are old-1 (the oldest) and on. */
  async function withRuns(count: number, routine: Partial<Routine> = {}) {
    const h = setup({ initialRoutines: [{ ...ROUTINE, ...routine }] })
    h.manager.hooks.turnEnded(await h.running(), ENDED)
    await settle()
    const [ended] = [...h.store.runs.values()]
    h.store.runs.clear()
    h.live.clear()
    for (let i = 1; i <= count; i++) {
      const id = `old-${i}`
      h.live.add(id)
      h.store.runs.set(id, { ...ended!, id, sessionId: id })
    }
    /** Finishes one more run, which trims the older ones after delivery. */
    const start = async (): Promise<void> => {
      const before = new Set(h.live)
      await h.manager.runNow(ID)
      await settle()
      const sessionId = [...h.live].find((id) => !before.has(id))!
      h.manager.hooks.turnStarted(sessionId)
      await settle()
      h.manager.hooks.turnEnded(sessionId, ENDED)
      await settle()
    }
    return { ...h, start }
  }

  const saved = (h: ReturnType<typeof setup>) => h.saved.at(-1)?.routines[0]

  it('deletes the oldest beyond the number, and counts none that has to stay', async () => {
    const plain = await withRuns(12, { keptRunSessions: 10 })
    await plain.start()
    expect(plain.deletedSessions).toEqual(['old-1', 'old-2', 'old-3'])

    const h = await withRuns(14, { keptRunSessions: 10 })
    h.holds.set('old-1', 'pinned')
    h.settledHolds.set('old-3', 'worktree')
    h.settledHolds.set('old-14', 'continued')
    await h.start()
    expect(h.deletedSessions).toEqual(['old-2', 'old-4'])
  })

  it('keeps one whose state cannot be read', async () => {
    const h = await withRuns(11, { keptRunSessions: 10 })
    vi.spyOn(h.sessions, 'settledRunHold').mockImplementation(async (id) => {
      if (id === 'old-1') throw new Error('unreadable')
      return null
    })
    await h.start()
    expect(h.deletedSessions).toEqual(['old-2'])
  })

  it('keeps a run tied to its session when that one did not read, and does not count it', async () => {
    const h = await withRuns(13, { keptRunSessions: 10 })
    for (const id of ['old-1', 'old-2']) h.live.delete(id)
    h.unreadable.add('old-1')
    expect(await h.manager.countRemoved({ routineId: ID, keptRunSessions: 10 })).toEqual({
      count: 2,
    })
    await h.start()
    expect(h.store.runs.get('old-1')?.sessionId).toBe('old-1')
    expect(h.store.runs.get('old-2')?.sessionId).toBeNull()
    expect(h.deletedSessions).toEqual(['old-3', 'old-4'])
  })

  it('keeps one pinned, and stops for a larger number, while older ones are deleted', async () => {
    const h = await withRuns(13, { keptRunSessions: 10 })
    const gate = deferred()
    const remove = h.sessions.delete
    vi.spyOn(h.sessions, 'delete').mockImplementation(async (id) => {
      await remove(id)
      await gate.promise
    })
    await h.start()
    expect(h.deletedSessions).toEqual(['old-1'])
    h.holds.set('old-2', 'pinned')
    gate.resolve()
    await settle()
    expect(h.deletedSessions).toEqual(['old-1', 'old-3', 'old-4'])

    const raised = await withRuns(13, { keptRunSessions: 10 })
    const wait = deferred()
    const removeRaised = raised.sessions.delete
    vi.spyOn(raised.sessions, 'delete').mockImplementation(async (id) => {
      await removeRaised(id)
      await wait.promise
    })
    await raised.start()
    await raised.manager.update(ID, { keptRunSessions: 200, keepAllRunSessions: true })
    wait.resolve()
    await settle()
    expect(raised.deletedSessions).toEqual(['old-1'])
  })

  it('deletes nothing while all are kept', async () => {
    const h = await withRuns(230, { keptRunSessions: 200, keepAllRunSessions: true })
    await h.start()
    expect(h.deletedSessions).toEqual([])
    expect(await h.manager.countRemoved({ routineId: ID, keptRunSessions: 200 })).toEqual({
      count: 31,
    })
    // A number chosen here applies at once, and marks keepAllRunSessions false when leaving all at 200.
    await h.manager.update(ID, { keptRunSessions: 200, keepAllRunSessions: false })
    await settle()
    expect(h.deletedSessions).toHaveLength(31)
    expect(saved(h)).toMatchObject({ keptRunSessions: 200, keepAllRunSessions: false })
  })

  it('asks here before a smaller number from another computer applies', async () => {
    const h = await withRuns(30)
    await h.manager.syncUpsertTemplate({ ...SYNCED, keptRunSessions: 10 })
    await h.start()
    expect(h.deletedSessions).toEqual([])
    expect(saved(h)).toMatchObject({ keptRunSessions: 100, syncedKeptRunSessions: 10 })
    expect(h.shown.get(ID)).toMatchObject({ keptRunSessions: 100, syncedKeptRunSessions: 10 })

    await h.manager.update(ID, { keptRunSessions: 10 })
    await settle()
    expect(h.deletedSessions).toHaveLength(21)
    expect(saved(h)?.keptRunSessions).toBe(10)
    expect(saved(h)).not.toHaveProperty('syncedKeptRunSessions')
  })

  it('takes a larger number and all from another computer at once', async () => {
    const h = await withRuns(3, { keptRunSessions: 10, syncedKeptRunSessions: 25 })
    await h.manager.syncUpsertTemplate({ ...SYNCED, keptRunSessions: 25 })
    expect(saved(h)?.keptRunSessions).toBe(25)
    expect(saved(h)).not.toHaveProperty('syncedKeptRunSessions')
    const all = { ...SYNCED, keptRunSessions: 200 as const, keepAllRunSessions: true }
    await h.manager.syncUpsertTemplate(all)
    expect(saved(h)).toMatchObject({ keptRunSessions: 200, keepAllRunSessions: true })
    // An older version sends the largest number back without the mark; a newer one says no.
    await h.manager.syncUpsertTemplate({ ...SYNCED, keptRunSessions: 200 })
    expect(saved(h)?.keepAllRunSessions).toBe(true)
    await h.manager.syncUpsertTemplate({ ...all, keepAllRunSessions: false })
    expect(saved(h)).toMatchObject({ keepAllRunSessions: true, syncedKeptRunSessions: 200 })
  })

  it('asks as well about the number of a routine that is new on this computer when sessions exist', async () => {
    const existing = await withRuns(3)
    const h = setup({
      initialRoutines: [],
      threads: existing.store as unknown as ThreadStore,
      live: existing.live,
    })
    await h.manager.load()
    await h.manager.syncUpsertTemplate({ ...SYNCED, keptRunSessions: 25 })
    expect(saved(h)).toMatchObject({
      keptRunSessions: 200,
      keepAllRunSessions: true,
      syncedKeptRunSessions: 25,
    })
  })
})

describe('the runs the user has seen', () => {
  const ref = { routine: { routineId: ID } } as unknown as SessionSummary

  it('counts only the run whose session is viewed, and tells the clients', async () => {
    const h = setup({ summaryOf: () => ref })
    const first = await h.running()
    h.manager.hooks.turnEnded(first, ENDED)
    await settle()
    await h.manager.runNow(ID)
    await settle()
    const second = [...h.store.runs.values()].find((run) => run.sessionId !== first)!.sessionId!
    h.manager.hooks.turnStarted(second)
    // Viewed while it works: there is no result to see yet.
    await runViewed(h.manager, h.sessions, second)
    h.manager.hooks.turnEnded(second, { ...ENDED, stopReason: null, error: { message: 'boom' } })
    await settle()
    expect(h.shown.get(ID)?.unseen).toEqual({ failed: 1, ended: 2 })

    await runViewed(h.manager, h.sessions, first)
    await settle()
    expect(h.shown.get(ID)?.unseen).toEqual({ failed: 1, ended: 1 })
    expect(h.runEvents.at(-1)).toMatchObject({ sessionId: first, seen: true })

    await runViewed(h.manager, h.sessions, second)
    await settle()
    expect(h.shown.get(ID)?.unseen).toEqual({ failed: 0, ended: 0 })
    await h.manager.shutdown()
  })

  it('takes a run that ends while its session is in front as seen', async () => {
    const h = setup({ inFront: () => true })
    h.manager.hooks.turnEnded(await h.running(), ENDED)
    await settle()
    expect(h.shown.get(ID)?.lastRun).toMatchObject({ status: 'succeeded', seen: true })
    expect(h.shown.get(ID)?.unseen).toEqual({ failed: 0, ended: 0 })
    await h.manager.shutdown()
  })

  it('clears unseen failed and ended counts when a routine is turned off manually', async () => {
    const h = setup()
    h.manager.hooks.turnEnded(await h.running(), {
      ...ENDED,
      stopReason: null,
      error: { message: 'boom' },
    })
    await settle()
    expect(h.shown.get(ID)?.unseen).toEqual({ failed: 1, ended: 1 })

    const updated = await h.manager.update(ID, { enabled: false })
    expect(updated.state).toBe('off')
    expect(updated.unseen).toEqual({ failed: 0, ended: 0 })
    expect(h.shown.get(ID)?.unseen).toEqual({ failed: 0, ended: 0 })
    await h.manager.shutdown()
  })
})

describe('the notice of an ended run', () => {
  it('says a line in the notice and all of the result beside it, with secrets masked', async () => {
    const said = async (result: Partial<RunTurnResult>) => {
      const h = setup()
      h.manager.hooks.turnEnded(await h.running(), { ...ENDED, ...result })
      await settle()
      await h.manager.shutdown()
      expect(h.said).toHaveLength(1)
      return h.said[0]!
    }
    const key = `sk-${'a1'.repeat(16)}`
    const list = `## Today\n\n- Task 1\n- Task 2 with ${key}`
    const found = await said({ output: list })
    expect(found.body).toBe('Today')
    expect(found.full).toBe(list.replace(key, '<redacted>'))

    const error = { message: `Upstream 500\nretried 3 times with ${key}`, detail: 'at fetch' }
    const failed = await said({ stopReason: null, error, output: null })
    expect(failed.body).toBe('Upstream 500')
    expect(failed.full).toBe('Upstream 500\nretried 3 times with <redacted>\n\nat fetch')

    // The key lies across the cut, which leaves no half of it.
    const long = await said({ output: `Long\n${'x'.repeat(65_520)} ${key} end` })
    expect(long.full).not.toContain('sk-')
    expect(long.full).toMatch(/\n\n[^\n]*cut off[^\n]*$/)
  })
})

describe('Bot-assigned routines with a hold', () => {
  function makeBotBridge(
    prepared: Routine[],
    onPrepare?: (routine: Routine) => Promise<void>,
  ): RoutineBotBridge {
    return {
      prepareRun: async (_botId, routine) => {
        prepared.push(structuredClone(routine))
        await onPrepare?.(routine)
        const fullAccess = routine.botFullAccess === true && routine.scope.level === 'commands'
        const level = fullAccess
          ? 'full'
          : routine.scope.level === 'commands'
            ? 'commands'
            : routine.scope.level === 'edit'
              ? 'write'
              : 'read'
        return {
          ok: true,
          scope: routine.scope,
          fullAccess,
          permissionMode: fullAccess ? 'full-access' : null,
          level,
          prompt: routine.prompt,
          agentId: routine.agentId,
          workspace: routine.projectPath === null,
          worktree: routine.projectPath !== null && routine.scope.level !== 'read',
          bot: {
            botId: 'bot-1',
            role: 'work',
            requestId: `req-${routine.id}`,
            homeHostId: null,
            botName: 'Ops',
            botHandle: 'ops',
            sourceKind: 'routine',
          },
        }
      },
      recordRun: async () => {},
      notifyRunEnded: async () => {},
    }
  }

  it('caps prepareRun and createRun to a stored read hold', async () => {
    const prepared: Routine[] = []
    const storedHold: RoutineHold = { outside: true, level: 'read' }
    const routine: Routine = {
      ...ROUTINE,
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      botFullAccess: true,
      hold: storedHold,
      startedOutside: true,
    }
    const h = setup({ initialRoutines: [routine], bots: makeBotBridge(prepared) })
    await h.manager.load()
    await h.manager.runNow(routine.id)
    await settle()

    expect(prepared).toHaveLength(1)
    expect(prepared[0]?.scope).toEqual({ level: 'read', web: false })
    expect(prepared[0]?.botFullAccess).not.toBe(true)
    expect(prepared[0]?.hold).toEqual(storedHold)
    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]).toMatchObject({
      scope: { level: 'read', web: false },
      startedOutside: true,
      routine: { routineId: routine.id, outside: 'read' },
    })
    expect(h.createdRuns[0]?.permissionMode).toBeUndefined()
    await h.manager.shutdown()
  })

  it('caps prepareRun and createRun to a write hold passed to runNow', async () => {
    const prepared: Routine[] = []
    const runHold: RoutineHold = { outside: true, level: 'write' }
    const routine: Routine = {
      ...ROUTINE,
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      botFullAccess: true,
    }
    const h = setup({ initialRoutines: [routine], bots: makeBotBridge(prepared) })
    await h.manager.load()
    await h.manager.runNow(routine.id, runHold)
    await settle()

    expect(prepared).toHaveLength(1)
    expect(prepared[0]?.scope).toEqual({ level: 'edit', web: false })
    expect(prepared[0]?.botFullAccess).not.toBe(true)
    expect(prepared[0]?.hold).toEqual(runHold)
    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]).toMatchObject({
      scope: { level: 'edit', web: false },
      startedOutside: true,
      routine: { routineId: routine.id, outside: 'write' },
    })
    expect(h.createdRuns[0]?.permissionMode).toBeUndefined()
    await h.manager.shutdown()
  })

  it('caps prepareRun and createRun when hold has outside: false and a lower level', async () => {
    const prepared: Routine[] = []
    const privateHold: RoutineHold = { outside: false, level: 'read' }
    const routine: Routine = {
      ...ROUTINE,
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      botFullAccess: true,
      hold: privateHold,
      startedOutside: true,
    }
    const h = setup({ initialRoutines: [routine], bots: makeBotBridge(prepared) })
    await h.manager.load()
    await h.manager.runNow(routine.id)
    await settle()

    expect(prepared).toHaveLength(1)
    expect(prepared[0]?.scope).toEqual({ level: 'read', web: false })
    expect(prepared[0]?.botFullAccess).not.toBe(true)
    expect(prepared[0]?.hold).toEqual(privateHold)
    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]).toMatchObject({
      scope: { level: 'read', web: false },
      startedOutside: true,
    })
    expect(h.createdRuns[0]?.routine.outside).toBeUndefined()
    expect(h.createdRuns[0]?.permissionMode).toBeUndefined()
    await h.manager.shutdown()
  })

  it("keeps full access unchanged for an owner's own Bot routine without a hold", async () => {
    const prepared: Routine[] = []
    const routine: Routine = {
      ...ROUTINE,
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      botFullAccess: true,
    }
    const h = setup({ initialRoutines: [routine], bots: makeBotBridge(prepared) })
    await h.manager.load()
    await h.manager.runNow(routine.id)
    await settle()

    expect(prepared).toHaveLength(1)
    expect(prepared[0]?.scope).toEqual({ level: 'commands', web: false })
    expect(prepared[0]?.botFullAccess).toBe(true)
    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]).toMatchObject({
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    })
    expect(h.createdRuns[0]?.startedOutside).toBeUndefined()
    expect(h.createdRuns[0]?.routine.outside).toBeUndefined()
    await h.manager.shutdown()
  })

  it.each([false, true])(
    'keeps a due one-off while the Bot start lock outlasts its time limit (blocked=%s)',
    async (blocked) => {
      const first: Routine = { ...ROUTINE, id: 'r-bot-lock-1', botId: 'bot-1' }
      const once: Routine = {
        ...ROUTINE,
        botId: 'bot-1',
        timeLimitMinutes: 15,
        trigger: {
          kind: 'schedule',
          schedule: { kind: 'once', at: '2026-11-25T12:01', timeZone: 'UTC' },
        },
      }
      const bridge = makeBotBridge([])
      const preparing = deferred()
      let busy = true
      const h = setup({
        initialRoutines: [first, once],
        bots: {
          ...bridge,
          prepareRun: async (bot, routine, run) => {
            if (routine.id === ID && busy) {
              if (blocked) await preparing.promise
              return { ok: false, reason: 'No free slot', skipReason: 'bot_limit' }
            }
            return bridge.prepareRun(bot, routine, run)
          },
        },
      })
      await h.manager.load()
      h.manager.start()
      const gate = h.holdCreate()
      try {
        await h.manager.runNow(first.id)
        await settle()
        h.advance(NOW + 60_000)
        await settle()
        expect(h.shown.get(ID)?.activeRun?.status).toBe('starting')
        h.manager.power('suspend')
        h.setNow(NOW + 17 * 60_000)
        h.manager.power('resume')
        await settle()
        gate.release()
        await settle()
        if (blocked) {
          h.setNow(NOW + 31 * 60_000)
          h.manager.power('resume')
          await settle()
          expect(h.shown.get(ID)?.activeRun?.status).toBe('starting')
          h.setNow(NOW + 32 * 60_000)
          h.manager.power('resume')
          await settle()
          expect(h.shown.get(ID)?.lastRun?.status).toBe('timed_out')
          preparing.resolve()
          await settle()
          expect(h.createdRuns).toHaveLength(1)
          return
        }
        expect(h.shown.get(ID)?.lastRun).toMatchObject({ status: 'skipped', reason: 'bot_limit' })

        busy = false
        h.manager.hooks.turnEnded([...h.live][0]!, ENDED)
        await settle()
        expect(h.createdRuns.map((run) => run.routine.routineId)).toEqual([first.id, ID])
      } finally {
        preparing.resolve()
        gate.release()
        await h.manager.shutdown()
      }
    },
  )

  it('uses tightened scope updated by the owner while waiting on the Bot start lock', async () => {
    const prepared: Routine[] = []
    const lockGate = deferred()
    const enteredLock = deferred()
    const first: Routine = {
      ...ROUTINE,
      id: 'r-bot-lock-1',
      botId: 'bot-1',
      scope: { level: 'read', web: false },
    }
    const ownerTightened: Routine = {
      ...ROUTINE,
      id: 'r-bot-lock-2',
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      botFullAccess: true,
    }
    const h = setup({
      initialRoutines: [first, ownerTightened],
      bots: makeBotBridge(prepared, async (routine) => {
        if (routine.id === first.id) {
          enteredLock.resolve()
          await lockGate.promise
        }
      }),
    })
    await h.manager.load()

    await h.manager.runNow(first.id)
    await enteredLock.promise
    await h.manager.runNow(ownerTightened.id)
    await settle()

    await h.manager.update(ownerTightened.id, { scope: { level: 'edit', web: false } })

    lockGate.resolve()
    await settle()

    const prepOwner = prepared.find((item) => item.id === ownerTightened.id)
    const runOwner = h.createdRuns.find((item) => item.routine.routineId === ownerTightened.id)
    expect(prepOwner?.scope).toEqual({ level: 'edit', web: false })
    expect(prepOwner?.botFullAccess).not.toBe(true)
    expect(runOwner).toMatchObject({ scope: { level: 'edit', web: false } })
    expect(runOwner?.permissionMode).toBeUndefined()
    await h.manager.shutdown()
  })

  it('uses a hold added while waiting on the Bot start lock', async () => {
    const prepared: Routine[] = []
    const lockGate = deferred()
    const enteredLock = deferred()
    const first: Routine = {
      ...ROUTINE,
      id: 'r-bot-lock-1',
      botId: 'bot-1',
      scope: { level: 'read', web: false },
    }
    const outsideTightened: Routine = {
      ...ROUTINE,
      id: 'r-bot-lock-3',
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      botFullAccess: true,
    }
    const h = setup({
      initialRoutines: [first, outsideTightened],
      bots: makeBotBridge(prepared, async (routine) => {
        if (routine.id === first.id) {
          enteredLock.resolve()
          await lockGate.promise
        }
      }),
    })
    await h.manager.load()

    await h.manager.runNow(first.id)
    await enteredLock.promise
    await h.manager.runNow(outsideTightened.id)
    await settle()

    await h.manager.update(
      outsideTightened.id,
      { prompt: 'Tightened while queued' },
      { outside: true, level: 'read' },
    )

    lockGate.resolve()
    await settle()

    const prepOutside = prepared.find((item) => item.id === outsideTightened.id)
    const runOutside = h.createdRuns.find((item) => item.routine.routineId === outsideTightened.id)
    expect(prepOutside?.scope).toEqual({ level: 'read', web: false })
    expect(prepOutside?.botFullAccess).not.toBe(true)
    expect(prepOutside?.hold).toEqual({ outside: true, level: 'read' })
    expect(runOutside).toMatchObject({
      scope: { level: 'read', web: false },
      startedOutside: true,
      routine: { routineId: outsideTightened.id, outside: 'read' },
    })
    expect(runOutside?.permissionMode).toBeUndefined()
    await h.manager.shutdown()
  })
})

describe('Bot-assigned routines never hide permissionMode', () => {
  it('omits permissionMode when creating a Bot-assigned routine with full-access', async () => {
    const h = setup({ initialRoutines: [] })
    await h.manager.load()
    const created = await h.manager.create({
      name: 'Bot Check',
      prompt: 'Check status',
      agentId: 'claude-code',
      projectPath: '/p',
      botId: 'bot-1',
      options: [],
      trigger: ROUTINE.trigger,
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
      timeLimitMinutes: 60,
      keptRunSessions: 100,
    })

    expect(created.permissionMode).toBeUndefined()
    const saved = h.saved.at(-1)?.routines.find((item) => item.id === created.id)
    expect(saved?.botId).toBe('bot-1')
    expect(saved?.permissionMode).toBeUndefined()
    await h.manager.shutdown()
  })

  it('clears a hidden legacy permissionMode when removing or changing the Bot, and runs at default mode', async () => {
    const legacy: Routine = {
      ...ROUTINE,
      id: 'r-legacy-hidden',
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    }
    const swapped: Routine = {
      ...ROUTINE,
      id: 'r-legacy-swapped',
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    }
    const h = setup({ initialRoutines: [legacy, swapped] })
    await h.manager.load()

    const unassigned = await h.manager.update(legacy.id, { botId: null })
    expect(unassigned.botId).toBeUndefined()
    expect(unassigned.permissionMode).toBeUndefined()
    const savedUnassigned = h.saved.at(-1)?.routines.find((item) => item.id === legacy.id)
    expect(savedUnassigned?.permissionMode).toBeUndefined()

    await h.manager.runNow(legacy.id)
    await settle()
    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]?.permissionMode).toBeUndefined()

    const switched = await h.manager.update(swapped.id, {
      botId: 'bot-2',
      permissionMode: 'full-access',
    })
    expect(switched.botId).toBe('bot-2')
    expect(switched.permissionMode).toBeUndefined()
    const savedSwitched = h.saved.at(-1)?.routines.find((item) => item.id === swapped.id)
    expect(savedSwitched?.permissionMode).toBeUndefined()
    await h.manager.shutdown()
  })

  it('keeps an explicit permissionMode written in the same update that removes the Bot', async () => {
    const legacy: Routine = {
      ...ROUTINE,
      id: 'r-legacy-explicit',
      botId: 'bot-1',
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
    }
    const h = setup({ initialRoutines: [legacy] })
    await h.manager.load()

    const updated = await h.manager.update(legacy.id, {
      botId: null,
      permissionMode: 'full-access',
    })
    expect(updated.botId).toBeUndefined()
    expect(updated.permissionMode).toBe('full-access')
    await h.manager.runNow(legacy.id)
    await settle()
    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]?.permissionMode).toBe('full-access')
    await h.manager.shutdown()
  })

  it('leaves owner botFullAccess on Bot-assigned routines working as before', async () => {
    const bots: RoutineBotBridge = {
      prepareRun: async (_botId, routine) => ({
        ok: true,
        scope: routine.scope,
        fullAccess: routine.botFullAccess === true,
        permissionMode: routine.botFullAccess === true ? 'full-access' : null,
        level: routine.botFullAccess === true ? 'full' : 'commands',
        prompt: routine.prompt,
        agentId: routine.agentId,
        workspace: false,
        worktree: true,
        bot: {
          botId: 'bot-1',
          role: 'work',
          requestId: 'req-bot-full',
          homeHostId: null,
          botName: 'Ops',
          botHandle: 'ops',
          sourceKind: 'routine',
        },
      }),
      recordRun: async () => {},
      notifyRunEnded: async () => {},
    }
    const h = setup({ initialRoutines: [], bots })
    await h.manager.load()

    const created = await h.manager.create({
      name: 'Bot Full',
      prompt: 'Run full',
      agentId: 'claude-code',
      projectPath: '/p',
      botId: 'bot-1',
      botFullAccess: true,
      options: [],
      trigger: ROUTINE.trigger,
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
      timeLimitMinutes: 60,
      keptRunSessions: 100,
    })
    expect(created.botFullAccess).toBe(true)
    expect(created.permissionMode).toBeUndefined()
    await h.manager.runNow(created.id)
    await settle()
    expect(h.createdRuns).toHaveLength(1)
    expect(h.createdRuns[0]?.permissionMode).toBe('full-access')
    await h.manager.shutdown()
  })
})

describe('routine hold preservation when update omits shown hold', () => {
  it('keeps hold when owner updates schedule without shown hold, clears it with shown hold, and keeps it on enabled-only toggle', async () => {
    const hold = { outside: true, level: 'read' as const }
    const h = setup({
      initialRoutines: [{ ...ROUTINE, hold, startedOutside: true }],
    })
    await h.manager.load()

    // Client that does not declare shown: ['hold'] still saves schedule changes, but keeps hold.
    const nextTrigger = {
      kind: 'schedule' as const,
      schedule: { kind: 'weekly' as const, days: [2], time: '10:30' },
    }
    const kept = await h.manager.update(ID, { trigger: nextTrigger })
    expect(kept.trigger).toEqual(nextTrigger)
    expect(kept.hold).toEqual(hold)
    expect(kept.startedOutside).toBe(true)

    // Toggling only enabled never clears hold, even when shown declares hold.
    const toggled = await h.manager.update(ID, { enabled: false }, undefined, ['hold'])
    expect(toggled.enabled).toBe(false)
    expect(toggled.hold).toEqual(hold)
    expect(toggled.startedOutside).toBe(true)

    // Client that declares shown: ['hold'] saves schedule changes and clears hold.
    const laterTrigger = {
      kind: 'schedule' as const,
      schedule: { kind: 'weekly' as const, days: [3], time: '11:00' },
    }
    const cleared = await h.manager.update(ID, { trigger: laterTrigger }, undefined, ['hold'])
    expect(cleared.trigger).toEqual(laterTrigger)
    expect(cleared.hold).toBeUndefined()
    expect(cleared.startedOutside).toBeUndefined()

    // Routine without a hold is unaffected by omitting shown.
    const plain = await h.manager.update(ID, { name: 'Owner owned' })
    expect(plain.name).toBe('Owner owned')
    expect(plain.hold).toBeUndefined()

    await h.manager.shutdown()
  })
})

describe('deleting routines with many historical runs (#11588)', () => {
  function seedHistoricalRuns(h: ReturnType<typeof setup>, count: number): string[] {
    const sessionIds: string[] = []
    for (let i = 1; i <= count; i++) {
      const sessionId = `hist-s-${i}`
      sessionIds.push(sessionId)
      h.live.add(sessionId)
      h.store.runs.set(`hist-run-${i}`, {
        id: `hist-run-${i}`,
        routineId: ID,
        trigger: 'schedule',
        scheduledFor: NOW - i * 60_000,
        count: 1,
        status: 'succeeded',
        reason: null,
        sessionId,
        startedAt: NOW - i * 60_000,
        endedAt: NOW - i * 60_000 + 1_000,
        workingMs: 1_000,
        stopReason: 'end_turn',
        error: null,
        output: 'ok',
        usage: null,
        changedFiles: [],
        seen: true,
      })
    }
    return sessionIds
  }

  it('uses an unbounded host request timeout tier for routines.delete', () => {
    expect(HOST_REQUEST_LIMITS['routines.delete']).toBeNull()
  })

  it('deactivates immediately, deletes historical sessions with bounded concurrency, and reuses in-flight deletion', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const gates = new Map<string, ReturnType<typeof deferred>>()
    const h = setup({
      onDeleteSession: async (sessionId) => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        const gate = deferred()
        gates.set(sessionId, gate)
        await gate.promise
        inFlight--
        h.live.delete(sessionId)
        h.manager.hooks.sessionGone(sessionId)
      },
    })
    await h.manager.load()
    h.manager.start()
    const sessionIds = seedHistoricalRuns(h, 10)

    const d1 = h.manager.delete(ID)
    const d2 = h.manager.delete(ID)
    await vi.waitFor(() => expect(gates.size).toBeGreaterThan(0), { timeout: 10_000 })
    await settle()

    // Routine must already be persisted as disabled so no scheduled run can fire while deleting.
    expect(h.saved.at(-1)?.routines.find((r) => r.id === ID)?.enabled).toBe(false)
    h.advance(nextRuns(ROUTINE.trigger.schedule, NOW, { count: 1 })[0]!.at)
    await settle()
    expect(h.createdRuns).toEqual([])

    // Historical session deletion runs concurrently (> 1) but strictly bounded (< all 10 at once).
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThan(sessionIds.length)
    expect(inFlight).toBe(maxInFlight)

    // Release batches as workers advance until all 10 sessions finish.
    while (h.deletedSessions.length < sessionIds.length || inFlight > 0) {
      for (const [id, gate] of [...gates]) {
        gates.delete(id)
        gate.resolve()
      }
      await settle()
    }

    await Promise.all([d1, d2])
    expect(new Set(h.deletedSessions)).toEqual(new Set(sessionIds))
    expect(h.deletedSessions).toHaveLength(sessionIds.length)
    expect(h.live.size).toBe(0)
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
    expect((await h.manager.list()).routines).toEqual([])
  })

  it('keeps the routine visible and disabled when deletion fails mid-way so retrying cleans up cleanly', async () => {
    const h = setup()
    await h.manager.load()
    h.manager.start()
    seedHistoricalRuns(h, 3)

    const origRoutine = h.store.routine.bind(h.store)
    let failRemove = true
    h.store.routine = async (name, params) => {
      if (name === 'remove' && failRemove) {
        failRemove = false
        throw new Error('database busy')
      }
      return origRoutine(name, params)
    }

    await expect(h.manager.delete(ID)).rejects.toThrow('database busy')
    await settle()

    // Routine was not removed from the list (still retryable) and stays disabled so it will not trigger again.
    const listed = await h.manager.list()
    expect(listed.routines).toHaveLength(1)
    expect(listed.routines[0]).toMatchObject({ id: ID, enabled: false })
    expect(h.events.includes(`removed ${ID}`)).toBe(false)
    h.advance(nextRuns(ROUTINE.trigger.schedule, NOW, { count: 1 })[0]!.at)
    await settle()
    expect(h.createdRuns).toEqual([])

    // Retrying delete completes cleanly.
    await h.manager.delete(ID)
    expect((await h.manager.list()).routines).toEqual([])
    expect(h.events.at(-1)).toBe(`removed ${ID}`)
  })
})

describe('starting run time limits', () => {
  it('bounds shared sync cleanup by the remaining start time and releases waiting writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const start = deferred()
    const h = setup({ timings: { minuteMs: 1000 }, onCreated: () => start.promise })
    try {
      const earlier = { id: 'earlier', routine: { routineId: ID } } as SessionRecord
      const write = vi.fn()
      const removals = new RunRemovals(new Map([[earlier.id, earlier]]), new Map(), {
        assertUserWritable: write,
      })
      h.sessions.watchRemovals = (id) => removals.watch(id)
      await h.manager.load()
      const run = await h.manager.runNow(ID)
      await settle()
      const [sessionId] = h.live
      const signal = h.createdRuns[0]!.signal!
      await vi.advanceTimersByTimeAsync(45_000)
      h.setNow(NOW + 45_000)
      const done: string[] = []
      const wait = (name: string, promise: Promise<unknown>) =>
        promise.then(
          () => done.push('unexpected success'),
          () => done.push(name),
        )
      const first = wait('first', h.manager.syncDeleteTemplate(ID))
      const second = wait('second', h.manager.syncDeleteTemplate(ID))
      const writing = wait('write', removals.beforeWrite(earlier.id)!)
      await settle()
      expect(h.stoppedSessions).toEqual([sessionId])
      await vi.advanceTimersByTimeAsync(14_999)
      expect(done).toEqual([])
      expect(signal.aborted).toBe(false)
      h.setNow(NOW + 61_000)
      await vi.advanceTimersByTimeAsync(1001)
      await settle()
      expect([...done].sort()).toEqual(['first', 'second', 'write'])
      await Promise.all([first, second, writing])
      expect(signal.aborted).toBe(true)
      expect(write).not.toHaveBeenCalled()
      expect(removals.beforeWrite(earlier.id)).toBeUndefined()
      expect(h.store.runs.get(run.id)).toMatchObject({ sessionId, status: 'interrupted' })
      expect((await h.manager.list()).routines).toHaveLength(1)
      const next = await h.manager.runNow(ID)
      await settle()
      expect(h.createdRuns).toHaveLength(2)
      start.resolve()
      await settle()
      expect(
        h.runEvents.filter((item) => item.id === run.id && item.endedAt !== null),
      ).toHaveLength(1)
      expect(h.stoppedSessions).toEqual([sessionId])
      expect(h.cancelledSessions).toEqual([])
      expect(h.deletedSessions).toEqual([])
      expect(h.keptSessions.size).toBe(0)
      expect(h.shown.get(ID)?.activeRun?.id).toBe(next.id)
    } finally {
      start.resolve()
      await h.manager.shutdown()
      vi.useRealTimers()
    }
  })

  it('times out runs stuck in starting, frees slots for queued runs, and cleans up a late createRun session', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r1: Routine = { ...ROUTINE, id: 'r-119580000001', timeLimitMinutes: 15 }
      const r2: Routine = { ...ROUTINE, id: 'r-119580000002', timeLimitMinutes: 15 }
      const r3: Routine = { ...ROUTINE, id: 'r-119580000003', timeLimitMinutes: 15 }
      const createGates = new Map<string, ReturnType<typeof deferred>>()
      const signals = new Map<string, AbortSignal | undefined>()
      const createdIds: string[] = []
      const live = new Set<string>()
      const cancelled: string[] = []
      const deleted: string[] = []
      const store = new FakeRuns()
      const file = {
        status: 'ok',
        backupPath: null,
        readOnly: false,
        load: async () => ({ version: 1, routines: [r1, r2, r3].map((r) => ({ ...r })) }),
        save: () => {},
        flush: async () => {},
        flushWritten: async () => true,
      } as unknown as JsonFile<RoutinesFile>

      const manager = new RoutinesManager({
        userDataPath: '/data',
        file,
        threads: store as unknown as ThreadStore,
        sessions: {
          createRun: async (params) => {
            signals.set(params.routine.routineId, params.signal)
            const gate = createGates.get(params.routine.routineId)
            if (gate) await gate.promise
            const id = `s-${createdIds.length + 1}`
            createdIds.push(id)
            live.add(id)
            manager.hooks.sessionCreated(id, params.routine)
            return { id, branch: null } as SessionSummary
          },
          cancel: async (sessionId) => {
            cancelled.push(sessionId)
          },
          delete: async (sessionId) => {
            deleted.push(sessionId)
            live.delete(sessionId)
            manager.hooks.sessionGone(sessionId)
          },
          has: (sessionId) => live.has(sessionId),
          runHold: () => null,
          settledRunHold: async () => null,
          summary: () => null,
        },
        agents: {
          limits: () => [],
          modelOption: () => undefined,
          readLimits: async () => {},
          name: () => 'Claude Code',
        },
        log: () => {},
        events: {
          changed: () => {},
          removed: () => {},
          run: () => {},
          working: () => {},
          attention: () => {},
          paused: () => {},
        },
        resolveProject: async (folder) => folder,
        timings: { minuteMs: 2 },
        now: () => NOW,
      })

      createGates.set(r1.id, deferred())
      createGates.set(r2.id, deferred())
      await manager.load()

      const run1 = await manager.runNow(r1.id)
      const run2 = await manager.runNow(r2.id)
      const run3 = await manager.runNow(r3.id)
      await settle()

      expect(run1.status).toBe('starting')
      expect(run2.status).toBe('starting')
      expect(run3.status).toBe('queued')
      expect(createdIds).toEqual([])

      await vi.advanceTimersByTimeAsync(15 * 2)
      await settle()

      expect(signals.get(r1.id)?.aborted).toBe(true)
      expect(signals.get(r2.id)?.aborted).toBe(true)
      expect(store.runs.get(run1.id)?.status).toBe('timed_out')
      expect(store.runs.get(run2.id)?.status).toBe('timed_out')
      // Queued third run starts once the hung slots are freed.
      expect(store.runs.get(run3.id)?.status).toBe('running')
      expect(createdIds).toEqual(['s-1'])

      // Late createRun resolving after timeout must clean up its orphan session and never revert run1.
      createGates.get(r1.id)!.resolve()
      await settle()
      expect(cancelled).toContain('s-2')
      expect(deleted).toContain('s-2')
      expect(live.has('s-2')).toBe(false)
      expect(store.runs.get(run1.id)?.status).toBe('timed_out')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('uses a fallback starting ceiling when timeLimitMinutes is absent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const unlimited = {
        ...ROUTINE,
        id: 'r-119580000010',
        timeLimitMinutes: undefined as unknown as Routine['timeLimitMinutes'],
      }
      const hUnlimited = setup({
        initialRoutines: [unlimited],
        timings: { minuteMs: 2 },
      })
      await hUnlimited.manager.load()
      const gate = hUnlimited.holdCreate()
      const unlimitedRun = await hUnlimited.manager.runNow(unlimited.id)
      await settle()

      await vi.advanceTimersByTimeAsync(9 * 2)
      await settle()
      expect(hUnlimited.store.runs.get(unlimitedRun.id)?.status).toBe('starting')

      await vi.advanceTimersByTimeAsync(2 * 2)
      await settle()
      expect(hUnlimited.store.runs.get(unlimitedRun.id)?.status).toBe('timed_out')
      expect(hUnlimited.manager.activeRuns()).toEqual([])
      gate.release()
      await settle()
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it.each(['cancel', 'disable', 'timeout'])('frees a stalled Bot start on %s', async (action) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const hungPrepare = deferred()
    try {
      const botA: Routine = {
        ...ROUTINE,
        id: 'r-119580000011',
        botId: 'bot-1',
        timeLimitMinutes: 15,
      }
      const botB: Routine = {
        ...ROUTINE,
        id: 'r-119580000012',
        botId: 'bot-1',
        timeLimitMinutes: 30,
      }
      const queued = { ...botB, id: 'r-119580000013' }
      const preparedIds: string[] = []
      const hBot = setup({
        initialRoutines: [botA, botB, queued, ROUTINE],
        timings: { minuteMs: 2 },
        bots: {
          prepareRun: async (_botId, routine) => {
            preparedIds.push(routine.id)
            if (routine.id === botA.id) await hungPrepare.promise
            return {
              ok: true,
              scope: routine.scope,
              prompt: routine.prompt,
              worktree: false,
              bot: {
                botId: 'bot-1',
                role: 'work',
                requestId: `req-${routine.id}`,
                homeHostId: null,
              },
            }
          },
          recordRun: async () => {},
          notifyRunEnded: async () => {},
        },
      })
      await hBot.manager.load()
      const runA = await hBot.manager.runNow(botA.id)
      await settle()
      expect(preparedIds).toEqual([botA.id])
      expect(hBot.store.runs.get(runA.id)?.status).toBe('starting')

      if (action === 'cancel') await hBot.manager.cancelRun(runA.id)
      const runB = await hBot.manager.runNow(botB.id)
      if (action === 'disable') {
        const runC = await hBot.manager.runNow(queued.id)
        const other = await hBot.manager.runNow(ID)
        expect(runC.status).toBe('queued')
        expect(other.status).toBe('queued')
        await hBot.manager.disableForBot('bot-1')
        await settle()
        expect(hBot.runEvents.filter((r) => r.id === runC.id).map((r) => r.status)).toEqual([
          'queued',
          'cancelled',
        ])
        expect(hBot.store.runs.get(other.id)?.status).toBe('running')
      }
      await settle()
      if (action === 'timeout') {
        expect(preparedIds).toEqual([botA.id])
        expect(hBot.store.runs.get(runB.id)?.status).toBe('starting')
      } else {
        expect(hBot.store.runs.get(runA.id)?.status).toBe('cancelled')
      }

      await vi.advanceTimersByTimeAsync(16 * 2)
      await settle()
      const status = action === 'timeout' ? 'timed_out' : 'cancelled'
      expect(hBot.store.runs.get(runA.id)?.status).toBe(status)
      expect(preparedIds).toEqual(action === 'disable' ? [botA.id] : [botA.id, botB.id])
      expect(hBot.store.runs.get(runB.id)?.status).toBe(
        action === 'disable' ? 'cancelled' : 'running',
      )
      hungPrepare.resolve()
      await settle()
      expect(hBot.createdRuns).toHaveLength(1)
      expect(hBot.runEvents.filter((r) => r.id === runA.id && !ACTIVE.has(r.status))).toEqual([
        expect.objectContaining({ status }),
      ])
      await hBot.manager.shutdown()
    } finally {
      hungPrepare.resolve()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('keeps an already registered session when its cancelled start returns', async () => {
    const gate = deferred()
    const h = setup({ onCreated: () => gate.promise })
    try {
      await h.manager.load()
      const run = await h.manager.runNow(ID)
      await settle()
      expect(h.store.runs.get(run.id)).toMatchObject({ status: 'starting', sessionId: 's-1' })
      await h.manager.cancelRun(run.id)
      await settle()
      expect(h.store.runs.get(run.id)?.status).toBe('cancelled')
      expect(h.manager.activeRuns()).toEqual([])
      gate.resolve()
      await settle()
      expect(h.cancelledSessions).toEqual(['s-1'])
      expect(h.deletedSessions).toEqual([])
      expect(h.store.runs.get(run.id)).toMatchObject({ status: 'cancelled', sessionId: 's-1' })
    } finally {
      gate.resolve()
      await h.manager.shutdown()
    }
  })

  it('cleans up a session first reported after cancellation and removal', async () => {
    const h = setup()
    const gate = h.holdCreate()
    try {
      await h.manager.load()
      const run = await h.manager.runNow(ID)
      await settle()
      expect(h.createdRuns).toHaveLength(1)
      await h.manager.cancelRun(run.id)
      await h.manager.delete(ID)
      gate.release()
      await settle()
      expect(h.deletedSessions).toEqual(['s-1'])
      expect(h.store.runs.size).toBe(0)
    } finally {
      gate.release()
      await h.manager.shutdown()
    }
  })

  it('re-arms a starting run time limit on power resume and when timeLimitMinutes changes', async () => {
    const slow: Routine = { ...ROUTINE, id: 'r-119580000020', timeLimitMinutes: 60 }
    const hResume = setup({ initialRoutines: [slow], timings: { minuteMs: 1000 } })
    await hResume.manager.load()
    const g1 = hResume.holdCreate()
    const run1 = await hResume.manager.runNow(slow.id)
    await settle()

    hResume.setNow(NOW + 61_000)
    hResume.manager.power('resume')
    await settle()
    expect(hResume.store.runs.get(run1.id)?.status).toBe('timed_out')
    g1.release()
    await settle()

    const hUpdate = setup({ initialRoutines: [slow], timings: { minuteMs: 1000 } })
    await hUpdate.manager.load()
    const g2 = hUpdate.holdCreate()
    const run2 = await hUpdate.manager.runNow(slow.id)
    await settle()

    hUpdate.setNow(NOW + 20_000)
    await hUpdate.manager.update(slow.id, { timeLimitMinutes: 15 })
    await settle()
    expect(hUpdate.store.runs.get(run2.id)?.status).toBe('timed_out')
    g2.release()
    await settle()
  })

  it('keeps Bot start serialization intact when a queued waiter releases early and empties the lock map afterward', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      // 1) Direct lock test: A holds lock, B queues and releases early, C must wait for A; map empties.
      const locks = new Map<string, Promise<void>>()
      const gateA = deferred()
      const entered: string[] = []
      let releaseB: (() => void) | undefined

      const pA = runWithBotStartLock(
        locks,
        'bot-1',
        () => {},
        async () => {
          entered.push('A')
          await gateA.promise
        },
      )
      const pB = runWithBotStartLock(
        locks,
        'bot-1',
        (release) => {
          releaseB = release
        },
        async () => {
          entered.push('B')
        },
      )
      await settle()
      expect(entered).toEqual(['A'])

      releaseB?.()
      await settle()

      const pC = runWithBotStartLock(
        locks,
        'bot-1',
        () => {},
        async () => {
          entered.push('C')
        },
      )
      await settle()
      expect(entered).toEqual(['A'])

      gateA.resolve()
      await Promise.all([pA, pB, pC])
      await settle()
      expect(entered).toEqual(['A', 'C'])
      expect(locks.size).toBe(0)

      // 2) End-to-end through RoutinesManager: A hangs in prepareRun, B queues behind A then
      // times out/frees its slot, C starts and must wait until A finishes before entering prepareRun.
      const botA: Routine = {
        ...ROUTINE,
        id: 'r-119580000031',
        botId: 'bot-1',
        timeLimitMinutes: 30,
      }
      const botB: Routine = {
        ...ROUTINE,
        id: 'r-119580000032',
        botId: 'bot-1',
        timeLimitMinutes: 15,
      }
      const botC: Routine = {
        ...ROUTINE,
        id: 'r-119580000033',
        botId: 'bot-1',
        timeLimitMinutes: 30,
      }
      const prepareA = deferred()
      const prepared: string[] = []
      const h = setup({
        initialRoutines: [botA, botB, botC],
        timings: { minuteMs: 2 },
        bots: {
          prepareRun: async (_botId, routine) => {
            prepared.push(routine.id)
            if (routine.id === botA.id) await prepareA.promise
            return {
              ok: true,
              scope: routine.scope,
              prompt: routine.prompt,
              worktree: false,
              bot: {
                botId: 'bot-1',
                role: 'work',
                requestId: `req-${routine.id}`,
                homeHostId: null,
              },
            }
          },
          recordRun: async () => {},
          notifyRunEnded: async () => {},
        },
      })
      await h.manager.load()
      const runA = await h.manager.runNow(botA.id)
      const runB = await h.manager.runNow(botB.id)
      await settle()
      expect(prepared).toEqual([botA.id])

      // B times out while queued behind A on the Bot lock, freeing its concurrency slot.
      await vi.advanceTimersByTimeAsync(15 * 2)
      await settle()
      expect(h.store.runs.get(runB.id)?.status).toBe('timed_out')

      // C starts while A is still in prepareRun: C must wait for A before entering prepareRun.
      const runC = await h.manager.runNow(botC.id)
      await settle()
      expect(prepared).toEqual([botA.id])
      expect(h.store.runs.get(runC.id)?.status).toBe('starting')

      // Once A finishes (or times out), C proceeds into prepareRun and runs.
      prepareA.resolve()
      await settle()
      expect(prepared).toEqual([botA.id, botC.id])
      expect(h.store.runs.get(runA.id)?.status).toBe('running')
      expect(h.store.runs.get(runC.id)?.status).toBe('running')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
})
