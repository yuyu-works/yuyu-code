// Bot work stopped by a plan usage limit with automatic continuation enabled keeps its worktree,
// branch, and downstream `after` waiters until the limit resets or the continuation is dropped.

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, PlanLimit, SessionSummary } from '@shared/agent-host'
import {
  holdsBotSlot,
  isBotRequestWaitingLimit,
  type BotRemoteCall,
  type BotRequest,
  type BotWorkSessionState,
} from '@shared/bots'
import type { Platform } from '@shared/platform'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { AgentId, ConfigOption } from '@shared/thread'
import {
  botRemoteSessionUpdateEvent,
  findRemoteBotRequestSession,
  readRemoteBotSessionState,
} from '../../main/bot-remote-dispatch'
import type { AgentManager } from '../agents'
import { AgentRequestError, type AgentConnection, type PromptResult } from '../connection'
import { Diagnostics } from '../diagnostics'
import { createExec } from '../git/exec'
import { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import { projectsFile, returnedFile, sessionsFile } from '../storage'
import { createWorktreeGit } from '../worktrees/git'
import { WorktreeManager } from '../worktrees/manager'
import { BotManager } from './manager'
import type { BotSessionBridge } from './manager-deps'
import { workStateOf } from './work-state'

// Real git worktree creation and removal across several turns can exceed the default 15 s unit
// budget on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const PLATFORM = process.platform as Platform
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
}

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim()
}

async function makeRepo(): Promise<{ dir: string; repo: string }> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-limit-continue-')))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const repo = path.join(dir, 'app')
  await mkdir(repo)
  await writeFile(path.join(repo, 'README.md'), 'hello\n')
  git(repo, 'init', '-b', 'trunk')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'initial')
  return { dir, repo }
}

function branchExists(repo: string, branch: string): boolean {
  try {
    git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`)
    return true
  } catch {
    return false
  }
}

interface HostOptions {
  continueAfterLimit?: boolean
  now?: () => number
  limits?: PlanLimit[]
  maxConcurrent?: number | null
  remoteHandler?: (call: BotRemoteCall) => Promise<unknown>
}

async function startHost(dir: string, repo: string, opts: HostOptions = {}) {
  let continueAfterLimit = opts.continueAfterLimit ?? true
  let limits: PlanLimit[] = opts.limits ?? []
  const now = opts.now ?? (() => Date.now())

  const projects = new Projects({
    file: projectsFile(dir, () => {}),
    platform: PLATFORM,
    now,
  } as ConstructorParameters<typeof Projects>[0])
  await projects.load()
  if (projects.list().length === 0) await projects.add(repo)

  const exec = createExec(() => GIT_ENV).exec
  const worktrees = new WorktreeManager({
    git: createWorktreeGit({ exec, platform: PLATFORM, homeDir: dir }),
    platform: PLATFORM,
    root: () => path.join(dir, 'worktrees'),
    settings: (folder) => projects.worktreeSettings(folder),
    env: async () => GIT_ENV,
    log: () => {},
  })

  const modes = ['read-only', 'agent', 'agent-full-access']
  let mode = 'agent'
  const config = (): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: mode,
      choices: modes.map((value) => ({ value, name: value })),
    },
  ]

  type TurnHandle = {
    sessionId: string
    resolve: (result: PromptResult) => void
    reject: (error: Error) => void
  }
  const pendingTurns: TurnHandle[] = []
  const turnWaiters: (() => void)[] = []
  let acp = 0
  let promptCount = 0

  const connection: Partial<AgentConnection> = {
    isClosed: false,
    systemPromptAppend: true,
    newSession: async () => ({ sessionId: `acp-${++acp}`, config: config() }),
    resumeSession: async (id) => ({ sessionId: id, config: config() }),
    setConfigOption: async (_session, id, value) => {
      if (id === 'mode') mode = String(value)
      return config()
    },
    prompt: (sessionId) => {
      promptCount += 1
      return new Promise<PromptResult>((resolve, reject) => {
        pendingTurns.push({ sessionId, resolve, reject })
        for (const notify of turnWaiters.splice(0)) notify()
      })
    },
    cancel: async (sessionId) => {
      const idx = pendingTurns.findIndex((item) => item.sessionId === sessionId)
      if (idx >= 0) {
        const [turn] = pendingTurns.splice(idx, 1)
        turn?.resolve({ stopReason: 'cancelled', tokens: null, models: [] })
      }
    },
    register: () => {},
    unregister: () => {},
    reopen: () => {},
    closeSession: async () => {},
  }

  const runtime = {
    init: { capabilities: { resumeSession: true, closeSession: true } },
    connection,
  }

  const agentStatus = () => ({
    id: 'codex' as const,
    name: 'Codex',
    capabilities: {},
    signIn: 'signed-in' as const,
    limits,
  })

  const events = {
    summary: (summary: SessionSummary) => {
      void bots.onLocalSessionUpdate({
        sessionId: summary.id,
        ...workStateOf(summary),
        branch: summary.branch,
        archivedAt: summary.archivedAt,
        origin: summary.origin,
        interrupted: summary.interrupted ?? null,
      })
    },
  }

  const sessions: SessionManager = new SessionManager({
    platform: PLATFORM,
    now,
    agents: {
      has: (id: AgentId) => id === 'codex',
      name: () => 'Codex',
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_id: string, value: unknown[]) => value,
      offersFullAccess: () => true,
      status: () => agentStatus(),
      statuses: () => [agentStatus()],
      refreshLimits: async () => {},
      whileOpening: (_id: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      authRequired: () => {},
      signedIn: () => {},
    } as unknown as AgentManager,
    projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    worktrees,
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy(events, {
      get: (target, key) => target[key as keyof typeof target] ?? (() => {}),
    }) as unknown as SessionEvents,
    settings: () => ({ ...DEFAULT_SETTINGS, continueAfterLimit }) as never,
    botWorkHasActiveRequest: (sessionId) => bots.hasActiveRequestForWorkSession(sessionId),
    reserveBotLimitSlot: (id, wake) => bots.reserveLimitSlot(id, wake),
    botWorkHasUnfinishedRequest: (sessionId) => bots.hasUnfinishedRequestForWorkSession(sessionId),
    botWorkSuperseded: (sessionId) => bots.isWorkSessionSuperseded(sessionId),
  } as ConstructorParameters<typeof SessionManager>[0])

  const remoteCalls: BotRemoteCall[] = []
  const worktreeRemovalWaiters = new Map<string, Set<() => void>>()
  const inFlightWorktreeRemovals = new Set<Promise<void>>()
  const notifyWorktreeRemoved = (sessionId: string): void => {
    const waiters = worktreeRemovalWaiters.get(sessionId)
    if (!waiters) return
    worktreeRemovalWaiters.delete(sessionId)
    for (const resolve of waiters) resolve()
  }
  const requestWaiters = new Set<{
    requestId: string
    match: (req: BotRequest) => boolean
    resolve: (req: BotRequest) => void
  }>()
  const bridge = {
    createMainSession: async () => ({ sessionId: 'main-1' }),
    createWorkSession: (params) => sessions.createBotWorkSession(params),
    sendMessage: async (id, content, options) => {
      if (sessions.has(id)) {
        await sessions.queue(id, content, undefined, undefined, undefined, { from: options?.from })
      }
    },
    addNotice: () => {},
    readLatestReply: async () => 'Completed after reset.',
    archiveSession: (id) => sessions.archive(id),
    cancelSession: (id) => sessions.cancel(id),
    cancelContinue: async (id) => {
      if (sessions.has(id)) await sessions.cancelContinue(id)
    },
    stopSession: async (id) => {
      await sessions.stopFromTool(id)
    },
    deleteSession: async () => {},
    countBotWorkSessions: () => 0,
    isBotMainNonEmpty: () => false,
    hasActiveMainSession: () => true,
    isSessionRunning: (id) => sessions.isSessionWorking(id),
    isSessionWaiting: (id) => sessions.isSessionWaiting(id),
    sessionHoldReason: (id) => sessions.sessionHoldReason(id),
    hasRunningWork: (id) => sessions.runningWork([id]).length > 0,
    botRefOf: (id) => sessions.botRefOf(id),
    workState: (id) => {
      if (!sessions.has(id)) return null
      const summary = sessions.summary(id)
      return {
        ...workStateOf(summary),
        ...(summary.archivedAt !== null ? { archivedAt: summary.archivedAt } : {}),
        ...(summary.pinnedAt !== null ? { pinnedAt: summary.pinnedAt } : {}),
        ...(summary.interrupted ? { interrupted: summary.interrupted } : {}),
      }
    },
    upsertReceiptJob: () => {},
    addHandoffEntry: () => null,
    updateHandoffEntry: () => {},
    worktreeState: (id) => sessions.worktreeState(id),
    isBotWorktreeMerged: (id) => sessions.isBotWorktreeMerged(id),
    removeBotWorktree: (id, why, options) => {
      const pending = sessions.removeBotWorktree(id, why, options).then((result) => {
        if (result === 'removed' || result === 'gone') notifyWorktreeRemoved(id)
        return result
      })
      const tracked = pending.then(
        () => undefined,
        () => undefined,
      )
      inFlightWorktreeRemovals.add(tracked)
      void tracked.finally(() => inFlightWorktreeRemovals.delete(tracked))
      return pending
    },
  } as BotSessionBridge

  const bots: BotManager = new BotManager({
    userDataPath: dir,
    platform: PLATFORM,
    homeDir: dir,
    hostName: () => 'Test',
    now,
    settings: () =>
      ({
        ...DEFAULT_SETTINGS,
        continueAfterLimit,
        bots: { maxConcurrent: opts.maxConcurrent === undefined ? 6 : opts.maxConcurrent },
      }) as never,
    projects: () => projects.list(),
    projectsScanned: () => projects.listScanned(),
    agents: () => [],
    sessions: bridge,
    emit: (event: HostEvent) => {
      if (event.type !== 'bot.request') return
      for (const waiter of [...requestWaiters]) {
        if (waiter.requestId === event.request.id && waiter.match(event.request)) {
          requestWaiters.delete(waiter)
          waiter.resolve(event.request)
        }
      }
    },
    log: () => {},
    reportDebounceMs: 1,
    remote: async (call: BotRemoteCall) => {
      remoteCalls.push(call)
      if (opts.remoteHandler) return (await opts.remoteHandler(call)) as never
      if (call.kind === 'list_targets') {
        const project = { path: '/srv/api', name: 'api' }
        const far = { hostId: 'far', name: 'Far', platform: 'linux', online: true, self: false }
        return { ok: true, data: [{ ...far, projects: [project], agents: [], load: null }] }
      }
      if (call.kind === 'dispatch_session') {
        return { ok: true, data: { sessionId: 'far-1', branch: 'kettu/far', worktree: true } }
      }
      if (call.kind === 'work_delivery') return { ok: true, data: { result: 'removed' } }
      return { ok: true, data: null }
    },
  })

  await sessions.load()
  const startupRecovery = vi.spyOn(
    bots as unknown as { runStartupRecovery(): Promise<void> },
    'runStartupRecovery',
  )
  let recoveryDone: Promise<void> | undefined
  try {
    await bots.load()
    recoveryDone = Promise.resolve(startupRecovery.mock.results[0]?.value).then(() => undefined)
  } finally {
    startupRecovery.mockRestore()
  }
  await recoveryDone

  let stopped = false
  const dispose = async () => {
    if (stopped) return
    stopped = true
    const saved = bots.dispose()
    await Promise.allSettled([...inFlightWorktreeRemovals])
    sessions.shutdown()
    await saved
    await sessions.flush()
    await projects.flush()
    projects.dispose()
  }
  cleanups.push(dispose)

  const requestOf = async (botId: string, requestId: string): Promise<BotRequest> => {
    const req = (await bots.workOf(botId)).find((item) => item.id === requestId)
    if (!req) throw new Error(`Missing request ${requestId}`)
    return req
  }

  const waitForPendingTurn = (): Promise<void> => {
    if (pendingTurns.length > 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      turnWaiters.push(resolve)
    })
  }

  const waitForRequest = async (
    botId: string,
    requestId: string,
    match: (req: BotRequest) => boolean,
  ): Promise<BotRequest> => {
    const current = await requestOf(botId, requestId)
    if (match(current)) return current
    return new Promise<BotRequest>((resolve) => {
      const waiter = { requestId, match, resolve }
      requestWaiters.add(waiter)
      void requestOf(botId, requestId).then((latest) => {
        if (requestWaiters.has(waiter) && match(latest)) {
          requestWaiters.delete(waiter)
          resolve(latest)
        }
      })
    })
  }

  const waitForWorktreeRemoved = (sessionId: string): Promise<void> => {
    if (sessions.worktreeState(sessionId) === 'removed') return Promise.resolve()
    return new Promise<void>((resolve) => {
      let waiters = worktreeRemovalWaiters.get(sessionId)
      if (!waiters) {
        waiters = new Set()
        worktreeRemovalWaiters.set(sessionId, waiters)
      }
      waiters.add(resolve)
    })
  }

  const triggerContinue = async (sessionId: string): Promise<void> => {
    const internals = sessions as unknown as { continueSession(id: string): Promise<void> }
    await internals.continueSession(sessionId)
  }

  return {
    sessions,
    bots,
    worktrees,
    pendingTurns,
    remoteCalls,
    getPromptCount: () => promptCount,
    setLimits: (next: PlanLimit[]) => {
      limits = next
    },
    setContinueAfterLimit: (next: boolean) => {
      continueAfterLimit = next
      sessions.continueSettingChanged(next)
    },
    triggerContinue,
    requestOf,
    waitForPendingTurn,
    waitForRequest,
    waitForWorktreeRemoved,
    dispose,
  }
}

async function createBot(
  h: Awaited<ReturnType<typeof startHost>>,
  repo: string,
  maxConcurrent: number | null = null,
) {
  const bot = await h.bots.create({
    name: 'IssueBot',
    handle: 'issuebot',
    agentId: 'codex',
    limits: { maxConcurrent },
    grants: [
      { kind: 'project', hostId: null, path: repo, level: 'commands' },
      { kind: 'project', hostId: 'far', path: '/srv/api', level: 'commands' },
    ],
  })
  await h.bots.ensureMainSession(bot.id)
  return bot
}

describe('Bot work plan-limit automatic continuation (#11759)', () => {
  it('waits for a free slot after reset and keeps the worktree, branch, and after-waiter', async () => {
    const { dir, repo } = await makeRepo()
    let clock = 1_800_000_000_000
    const resetsAt = clock + 2 * 3_600_000
    const h = await startHost(dir, repo, {
      now: () => clock,
      continueAfterLimit: true,
      maxConcurrent: 1,
      limits: [
        {
          window: 'five_hour',
          label: '5-hour',
          usedPercent: 100,
          resetsAt,
          state: 'reached',
          observedAt: clock,
        },
      ],
    })
    const bot = await createBot(h, repo)

    const first = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Fix bug A',
      prompt: 'Fix bug A',
      worktree: true,
    })
    const dependent = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Fix bug B after A',
      prompt: 'Fix bug B',
      worktree: true,
      after: first.id,
    })
    const independent = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Independent C',
      prompt: 'Independent C',
      worktree: true,
    })

    await h.waitForPendingTurn()
    expect(h.pendingTurns.length).toBe(1)
    const wtPath = h.sessions.summary(first.sessionId!).worktree!.path
    const branch = first.branch!
    expect(existsSync(wtPath)).toBe(true)
    expect(branchExists(repo, branch)).toBe(true)

    // The turn hits the 5-hour limit while the worktree is completely clean.
    h.pendingTurns
      .shift()!
      .reject(
        new AgentRequestError(
          'agent_error',
          'You have reached your usage limit for the 5-hour window.',
        ),
      )

    const waitingFirst = await h.waitForRequest(
      bot.id,
      first.id,
      (req) => isBotRequestWaitingLimit(req) && req.continuesAt === resetsAt,
    )
    expect(isBotRequestWaitingLimit(waitingFirst)).toBe(true)
    expect(waitingFirst.continuesAt).toBe(resetsAt)

    // Freed concurrency slot lets the independent job run while the dependent `after` job waits.
    const runningIndependent = await h.waitForRequest(
      bot.id,
      independent.id,
      (req) => req.status === 'running',
    )
    expect(runningIndependent.status).toBe('running')
    const firstWhileWaiting = await h.requestOf(bot.id, first.id)
    const depWhileWaiting = await h.requestOf(bot.id, dependent.id)
    expect(firstWhileWaiting.status).toBe('running')
    expect(firstWhileWaiting.endedAt).toBeNull()
    expect(holdsBotSlot(firstWhileWaiting)).toBe(false)
    expect(depWhileWaiting.status).toBe('queued')
    expect(depWhileWaiting.waitsFor).toBe(first.id)

    // Direct cleanup attempts also refuse to delete a worktree with a planned continuation.
    expect(await h.sessions.removeBotWorktree(first.sessionId!, 'merged')).toBe('merged_kept')
    expect(existsSync(wtPath)).toBe(true)
    expect(branchExists(repo, branch)).toBe(true)

    // The limit resets while the independent job still holds the only slot.
    await h.waitForPendingTurn()
    expect(h.pendingTurns.length).toBe(1)
    clock = resetsAt + 60_000
    h.setLimits([
      {
        window: 'five_hour',
        label: '5-hour',
        usedPercent: 0,
        resetsAt: resetsAt + 5 * 3_600_000,
        state: 'ok',
        observedAt: clock,
      },
    ])
    await h.triggerContinue(first.sessionId!)
    const work = await h.bots.workOf(bot.id)
    expect(work.filter(holdsBotSlot).map((req) => req.id)).toEqual([independent.id])
    expect(h.pendingTurns).toHaveLength(1)
    expect(h.sessions.summary(first.sessionId!).lastTurn?.continuesAt).toBe(resetsAt)
    expect(work.find((req) => req.id === dependent.id)?.waitsFor).toBe(first.id)

    h.pendingTurns.shift()!.resolve({ stopReason: 'end_turn', tokens: null, models: [] })
    const doneIndependent = await h.waitForRequest(
      bot.id,
      independent.id,
      (req) => req.status === 'delivered',
    )
    expect(doneIndependent.status).toBe('delivered')
    await h.waitForWorktreeRemoved(doneIndependent.sessionId!)

    await h.waitForPendingTurn()
    expect(h.pendingTurns.length).toBe(1)
    const resumedFirst = await h.requestOf(bot.id, first.id)
    expect(resumedFirst.status).toBe('running')
    expect(resumedFirst.continuesAt).toBeUndefined()
    expect(holdsBotSlot(resumedFirst)).toBe(true)

    // Complete the continued turn -> delivered, clean worktree removed, dependent `after` starts.
    h.pendingTurns.shift()!.resolve({ stopReason: 'end_turn', tokens: null, models: [] })
    const doneFirst = await h.waitForRequest(bot.id, first.id, (req) => req.status === 'delivered')
    expect(doneFirst.status).toBe('delivered')
    await h.waitForWorktreeRemoved(first.sessionId!)
    expect(h.sessions.worktreeState(first.sessionId!)).toBe('removed')
    expect(existsSync(wtPath)).toBe(false)
    expect(branchExists(repo, branch)).toBe(false)
    const runningDependent = await h.waitForRequest(
      bot.id,
      dependent.id,
      (req) => req.status === 'running',
    )
    expect(runningDependent.status).toBe('running')
  })

  it.each([1, null])('honors a per-Bot cap of %s for simultaneous resets', async (cap) => {
    const { dir, repo } = await makeRepo()
    let clock = 1_800_000_000_000
    const resetsAt = clock + 2 * 3_600_000
    const h = await startHost(dir, repo, {
      now: () => clock,
      maxConcurrent: null,
      limits: [
        {
          window: 'five_hour',
          label: '5-hour',
          usedPercent: 100,
          resetsAt,
          state: 'reached',
          observedAt: clock,
        },
      ],
    })
    const bot = await createBot(h, repo, cap)
    const sessions: string[] = []
    for (const title of ['A', 'B']) {
      const req = await h.bots.dispatch({
        botId: bot.id,
        targetHostId: null,
        projectPath: repo,
        title,
        prompt: title,
        worktree: true,
      })
      await h.waitForPendingTurn()
      sessions.push(req.sessionId!)
      h.pendingTurns
        .shift()!
        .reject(
          new AgentRequestError(
            'agent_error',
            'You have reached your usage limit for the 5-hour window.',
          ),
        )
      await h.waitForRequest(bot.id, req.id, isBotRequestWaitingLimit)
    }

    clock = resetsAt + 60_000
    h.setLimits([])
    if (cap === 1) {
      // A transition must not leave a prompt behind that can start without its slot.
      const switching = (h.sessions as unknown as { branchSwitches: Map<string, Promise<void>> })
        .branchSwitches
      const id = sessions[0]!
      switching.set(id, Promise.resolve())
      try {
        await h.triggerContinue(id)
        expect((await h.sessions.snapshot(id)).session.queue).toEqual([])
        expect(h.sessions.summary(id).lastTurn?.continuesAt).toBe(resetsAt)
      } finally {
        switching.delete(id)
      }
    }
    await Promise.all(sessions.map(h.triggerContinue))
    const work = await h.bots.workOf(bot.id)
    expect(work.filter(holdsBotSlot)).toHaveLength(cap ?? 2)
    await vi.waitFor(() => expect(h.pendingTurns).toHaveLength(cap ?? 2))
    const waiting = work.filter(isBotRequestWaitingLimit)
    expect(waiting).toHaveLength(cap === null ? 0 : 1)
    for (const req of waiting) await h.sessions.cancelContinue(req.sessionId!)
    for (const turn of h.pendingTurns.splice(0)) {
      turn.resolve({ stopReason: 'end_turn', tokens: null, models: [] })
    }
    for (const req of work) {
      const status = waiting.includes(req) ? 'failed' : 'delivered'
      await h.waitForRequest(bot.id, req.id, (item) => item.status === status)
    }
    expect(h.getPromptCount()).toBe(2 + (cap ?? 2))
  })

  it('marks request failed, removes clean worktree, and fails after-waiter once user cancels continue', async () => {
    const { dir, repo } = await makeRepo()
    const clock = 1_800_000_000_000
    const resetsAt = clock + 2 * 3_600_000
    const h = await startHost(dir, repo, {
      now: () => clock,
      continueAfterLimit: true,
      limits: [
        {
          window: 'five_hour',
          label: '5-hour',
          usedPercent: 100,
          resetsAt,
          state: 'reached',
          observedAt: clock,
        },
      ],
    })
    const bot = await createBot(h, repo)

    const first = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Cancel continue target',
      prompt: 'Work A',
      worktree: true,
    })
    const dependent = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Waits for A',
      prompt: 'Work B',
      worktree: true,
      after: first.id,
    })

    await h.waitForPendingTurn()
    expect(h.pendingTurns.length).toBe(1)
    const wtPath = h.sessions.summary(first.sessionId!).worktree!.path
    const branch = first.branch!

    h.pendingTurns
      .shift()!
      .reject(
        new AgentRequestError(
          'agent_error',
          'You have reached your usage limit for the 5-hour window.',
        ),
      )

    const waitingFirst = await h.waitForRequest(
      bot.id,
      first.id,
      (req) => req.continuesAt === resetsAt,
    )
    expect(waitingFirst.continuesAt).toBe(resetsAt)
    expect(existsSync(wtPath)).toBe(true)
    expect((await h.requestOf(bot.id, dependent.id)).status).toBe('queued')

    // User clicks "Don't continue".
    await h.sessions.cancelContinue(first.sessionId!)

    const failed = await h.waitForRequest(
      bot.id,
      first.id,
      (req) => req.status === 'failed' && req.continuesAt === undefined,
    )
    expect(failed.status).toBe('failed')
    expect(failed.continuesAt).toBeUndefined()
    await h.waitForWorktreeRemoved(first.sessionId!)
    expect(existsSync(wtPath)).toBe(false)
    expect(branchExists(repo, branch)).toBe(false)
    const failedDependent = await h.waitForRequest(
      bot.id,
      dependent.id,
      (req) => req.status === 'failed',
    )
    expect(failedDependent.status).toBe('failed')
  })

  it('cleans up worktree and fails request when continueAfterLimit setting is turned off', async () => {
    const { dir, repo } = await makeRepo()
    const clock = 1_800_000_000_000
    const resetsAt = clock + 2 * 3_600_000
    const h = await startHost(dir, repo, {
      now: () => clock,
      continueAfterLimit: true,
      limits: [
        {
          window: 'five_hour',
          label: '5-hour',
          usedPercent: 100,
          resetsAt,
          state: 'reached',
          observedAt: clock,
        },
      ],
    })
    const bot = await createBot(h, repo)

    const first = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Setting toggled off',
      prompt: 'Work A',
      worktree: true,
    })
    await h.waitForPendingTurn()
    expect(h.pendingTurns.length).toBe(1)
    const wtPath = h.sessions.summary(first.sessionId!).worktree!.path
    const branch = first.branch!

    h.pendingTurns
      .shift()!
      .reject(
        new AgentRequestError(
          'agent_error',
          'You have reached your usage limit for the 5-hour window.',
        ),
      )
    const waitingFirst = await h.waitForRequest(
      bot.id,
      first.id,
      (req) => req.continuesAt === resetsAt,
    )
    expect(waitingFirst.continuesAt).toBe(resetsAt)
    expect(existsSync(wtPath)).toBe(true)

    h.setContinueAfterLimit(false)

    const failed = await h.waitForRequest(bot.id, first.id, (req) => req.status === 'failed')
    expect(failed.status).toBe('failed')
    await h.waitForWorktreeRemoved(first.sessionId!)
    expect(existsSync(wtPath)).toBe(false)
    expect(branchExists(repo, branch)).toBe(false)
  })

  it('allows replacing limit-waiting work with retry_of, drops old continue and worktree, and keeps after-waiter queued', async () => {
    const { dir, repo } = await makeRepo()
    const clock = 1_800_000_000_000
    const resetsAt = clock + 2 * 3_600_000
    const h = await startHost(dir, repo, {
      now: () => clock,
      continueAfterLimit: true,
      limits: [
        {
          window: 'five_hour',
          label: '5-hour',
          usedPercent: 100,
          resetsAt,
          state: 'reached',
          observedAt: clock,
        },
      ],
    })
    const bot = await createBot(h, repo)

    const first = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Replaceable work',
      prompt: 'Work A',
      worktree: true,
    })
    const dependent = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Follow-up work',
      prompt: 'Work B',
      worktree: true,
      after: first.id,
    })

    await h.waitForPendingTurn()
    expect(h.pendingTurns.length).toBe(1)
    const oldWtPath = h.sessions.summary(first.sessionId!).worktree!.path
    const oldBranch = first.branch!

    h.pendingTurns
      .shift()!
      .reject(
        new AgentRequestError(
          'agent_error',
          'You have reached your usage limit for the 5-hour window.',
        ),
      )
    const waitingFirst = await h.waitForRequest(
      bot.id,
      first.id,
      (req) => req.continuesAt === resetsAt,
    )
    expect(waitingFirst.continuesAt).toBe(resetsAt)

    const replacement = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Replaceable work v2',
      prompt: 'Work A retry',
      worktree: true,
      retryOf: first.id,
    })

    expect(replacement.status).toBe('running')
    expect(replacement.id).not.toBe(first.id)
    await h.waitForWorktreeRemoved(first.sessionId!)
    expect(h.sessions.worktreeState(first.sessionId!)).toBe('removed')
    expect(existsSync(oldWtPath)).toBe(false)
    expect(branchExists(repo, oldBranch)).toBe(false)
    const superseded = await h.requestOf(bot.id, first.id)
    expect(superseded.supersededBy).toBe(replacement.id)
    expect(superseded.continuesAt).toBeUndefined()
    expect(h.sessions.summary(first.sessionId!).lastTurn?.continuesAt).toBeNull()
    expect((await h.requestOf(bot.id, dependent.id)).status).toBe('queued')
  })

  it.each([
    { action: 'cancel', stop: true },
    { action: 'replace', stop: true },
    { action: 'restart', stop: true },
    { action: 'delete with unavailable storage', stop: true },
    { action: 'stop and clean up', stop: true },
    { action: 'offline follow-up', stop: true },
    { action: 'tool follow-up', stop: true },
    { action: 'takeover during replacement', stop: false },
    { action: 'online', stop: true },
    { action: 'automatic continuation', stop: true },
    { action: 'takeover', stop: false },
    { action: 'detached', stop: false },
    { action: 'another bot', stop: false },
    { action: 'another request', stop: false },
    { action: 'a newer turn', stop: false },
  ])(
    'stops only the original remote limit wait after $action on reconnect',
    async ({ action, stop }) => {
      const { dir, repo } = await makeRepo()
      const clock = 1_800_000_000_000
      const resetsAt = clock + 2 * 3_600_000
      const session = { sessionId: 'far-1', branch: 'kettu/far-1', worktree: true }
      const target = { hostId: 'far', name: 'Far', platform: 'linux', self: false }
      const projects = [{ path: '/srv/api', name: 'api' }]
      let online = true
      const summary = {
        id: session.sessionId,
        agentId: 'codex',
        origin: 'bot_work',
        branch: session.branch,
        createdAt: clock,
        archivedAt: null,
        pinnedAt: null,
        status: 'ready',
        permissionCount: 0,
        lastTurn: {
          reason: 'limit',
          error: 'Rate limit reached.',
          endedAt: clock,
          continuesAt: resetsAt,
        },
      } as unknown as SessionSummary
      const callHost = async () => [summary]
      const attempts: string[] = []
      const delivered: string[] = []
      const inspecting = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const options: HostOptions = {
        now: () => clock,
        remoteHandler: async (call) => {
          if (call.kind === 'list_targets') {
            return { ok: true, data: [{ ...target, online, projects, agents: [], load: null }] }
          }
          if (call.kind === 'stop_session') attempts.push(call.sessionId)
          if (!online) return { ok: false, code: 'offline', message: 'Offline' }
          if (call.kind === 'dispatch_session') {
            summary.bot = call.bot
            return { ok: true, data: session }
          }
          if (call.kind === 'session_state') {
            const answer = await readRemoteBotSessionState({ call, callHost })
            if (action === 'takeover during replacement' && attempts.length > 0) {
              inspecting.resolve()
              await release.promise
            }
            return answer
          }
          if (call.kind === 'find_request_session') {
            return findRemoteBotRequestSession({ call, callHost })
          }
          if (call.kind === 'stop_session') delivered.push(call.sessionId)
          return { ok: true, data: null }
        },
      }
      let h = await startHost(dir, repo, options)
      const bot = await createBot(h, repo)
      const work = await h.bots.dispatch({
        botId: bot.id,
        targetHostId: 'far',
        projectPath: '/srv/api',
        title: 'Remote work',
        prompt: 'Remote work',
        worktree: true,
      })
      await h.bots.onRemoteEvent(botRemoteSessionUpdateEvent('far', summary))
      expect((await h.requestOf(bot.id, work.id)).continuesAt).toBe(resetsAt)
      if (action !== 'online') {
        online = false
        await h.bots.onRemoteEvent({ kind: 'host_offline', hostId: 'far' })
      }
      if (action === 'replace' || action === 'takeover during replacement') {
        const next = await h.bots.dispatch({
          botId: bot.id,
          targetHostId: null,
          projectPath: repo,
          title: 'Retry here',
          prompt: 'Retry here',
          worktree: true,
          retryOf: work.id,
        })
        expect(next.status).toBe('running')
      } else if (action === 'stop and clean up') {
        await h.bots.cleanupRequests([work.id])
      } else {
        await h.bots.cancelRequest(work.id)
      }
      await vi.waitFor(() => expect(attempts).toEqual([session.sessionId]))
      expect((await h.requestOf(bot.id, work.id)).status).toBe('cancelled')
      if (action === 'delete with unavailable storage') {
        // Without a durable copy, removing the last record would lose the stop on restart.
        const file = path.join(dir, 'state', 'bot-remote-stops.json')
        await rm(file, { force: true })
        await mkdir(file)
        await expect(h.bots.deleteRequests([work.id])).rejects.toMatchObject({ code: 'conflict' })
        await rm(file, { recursive: true })
      }
      if (action === 'offline follow-up') {
        await expect(h.bots.sendToWorkSession(work.id, 'Follow up')).rejects.toThrow()
      }
      if (action === 'tool follow-up') {
        await expect(
          h.bots.rearmForRework('far', session.sessionId, {
            sentBy: { origin: undefined, ceiling: undefined },
          }),
        ).rejects.toMatchObject({ code: 'conflict' })
      }
      if (action === 'restart') {
        await h.dispose()
        h = await startHost(dir, repo, options)
      }
      if (action === 'automatic continuation' || action === 'takeover') {
        summary.status = 'running'
        summary.lastTurn = null
        if (action === 'takeover') summary.botResumedAt = clock + 1
      }
      if (action === 'detached') summary.bot = null
      if (action === 'another bot') summary.bot = { ...summary.bot!, botId: 'other' }
      if (action === 'another request') summary.bot = { ...summary.bot!, requestId: 'other' }
      if (action === 'a newer turn') summary.lastTurn!.endedAt = clock + 1
      online = true
      const beforeReconnect = h.remoteCalls.length
      const reconnect = () =>
        h.bots.onRemoteEvent({ kind: 'host_online', hostId: 'far', hostName: 'Far' })
      const first = reconnect()
      if (action === 'takeover during replacement') {
        try {
          await inspecting.promise
          summary.botResumedAt = clock + 1
          summary.status = 'running'
          summary.lastTurn = null
          await h.bots.onRemoteEvent(botRemoteSessionUpdateEvent('far', summary))
        } finally {
          release.resolve()
        }
      }
      await first
      await reconnect()
      if (action !== 'online') {
        expect(h.remoteCalls.slice(beforeReconnect)).toContainEqual({
          kind: 'session_state',
          hostId: 'far',
          sessionId: session.sessionId,
          owner: { botId: bot.id, requestId: work.id },
        })
      }
      expect(delivered).toEqual(stop ? [session.sessionId] : [])
      if (stop) {
        expect((await h.requestOf(bot.id, work.id)).status).toBe('cancelled')
      }
    },
  )

  it('survives Kettu restart while waiting for limit reset, and settles cleanly if setting is off on restart', async () => {
    const { dir, repo } = await makeRepo()
    let clock = 1_800_000_000_000
    const resetsAt = clock + 2 * 3_600_000
    const reachedLimit: PlanLimit = {
      window: 'five_hour',
      label: '5-hour',
      usedPercent: 100,
      resetsAt,
      state: 'reached',
      observedAt: clock,
    }

    const h1 = await startHost(dir, repo, {
      now: () => clock,
      continueAfterLimit: true,
      limits: [reachedLimit],
    })
    const bot = await createBot(h1, repo)
    const first = await h1.bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title: 'Restart survives limit wait',
      prompt: 'Work A',
      worktree: true,
    })
    await h1.waitForPendingTurn()
    expect(h1.pendingTurns.length).toBe(1)
    const wtPath = h1.sessions.summary(first.sessionId!).worktree!.path
    const branch = first.branch!

    h1.pendingTurns
      .shift()!
      .reject(
        new AgentRequestError(
          'agent_error',
          'You have reached your usage limit for the 5-hour window.',
        ),
      )
    const waitingFirst = await h1.waitForRequest(
      bot.id,
      first.id,
      (req) => req.continuesAt === resetsAt,
    )
    expect(waitingFirst.continuesAt).toBe(resetsAt)
    await h1.dispose()

    // Restart #1: continueAfterLimit is still on -> stays waiting (no premature cut/resume),
    // and direct removeBotWorktree while session is closed (!live) still refuses removal.
    clock += 60_000
    const h2 = await startHost(dir, repo, {
      now: () => clock,
      continueAfterLimit: true,
      limits: [reachedLimit],
    })
    const afterRestart = await h2.requestOf(bot.id, first.id)
    expect(afterRestart.status).toBe('running')
    expect(afterRestart.continuesAt).toBe(resetsAt)
    expect(afterRestart.cutAt).toBeUndefined()
    expect(h2.getPromptCount()).toBe(0)
    expect(await h2.sessions.removeBotWorktree(first.sessionId!, 'merged')).toBe('merged_kept')
    expect(existsSync(wtPath)).toBe(true)
    expect(branchExists(repo, branch)).toBe(true)
    await h2.dispose()

    // Restart #2: continueAfterLimit was turned off while closed -> drops stale continuesAt,
    // reconciles request to failed, and removes the clean worktree.
    const h3 = await startHost(dir, repo, {
      now: () => clock,
      continueAfterLimit: false,
      limits: [reachedLimit],
    })
    const settled = await h3.waitForRequest(
      bot.id,
      first.id,
      (req) => req.status === 'failed' && req.continuesAt === undefined,
    )
    expect(settled.status).toBe('failed')
    expect(settled.continuesAt).toBeUndefined()
    await h3.waitForWorktreeRemoved(first.sessionId!)
    expect(existsSync(wtPath)).toBe(false)
    expect(branchExists(repo, branch)).toBe(false)
  })

  it.each(['event', 'lookup'])('handles remote limit waits via %s', async (via) => {
    const { dir, repo } = await makeRepo()
    const clock = 1_800_000_000_000
    const resetsAt = clock + 2 * 3_600_000
    let remoteSessionNum = 0
    let remoteState: BotWorkSessionState = {
      status: 'ready',
      permissionCount: 0,
      error: 'Rate limit reached.',
      lastTurnEndedAt: clock + 100,
      lastTurnReason: 'limit',
      lastTurnContinuesAt: resetsAt,
      workPending: false,
    }
    const cleanCalls: string[] = []
    const cleanWaiters = new Map<string, Set<() => void>>()
    const waitForCleanCall = (sessionId: string): Promise<void> => {
      if (cleanCalls.includes(sessionId)) return Promise.resolve()
      return new Promise<void>((resolve) => {
        let waiters = cleanWaiters.get(sessionId)
        if (!waiters) {
          waiters = new Set()
          cleanWaiters.set(sessionId, waiters)
        }
        waiters.add(resolve)
      })
    }

    const h = await startHost(dir, repo, {
      now: () => clock,
      remoteHandler: async (call) => {
        if (call.kind === 'list_targets') {
          return {
            ok: true,
            data: [
              {
                hostId: 'far',
                name: 'Far',
                platform: 'linux',
                online: true,
                self: false,
                projects: [{ path: '/srv/api', name: 'api' }],
                agents: [],
                load: null,
              },
            ],
          }
        }
        if (call.kind === 'dispatch_session' || call.kind === 'find_request_session') {
          if (call.kind === 'dispatch_session') {
            remoteSessionNum += 1
            if (via === 'lookup') return { ok: false, code: 'timeout', message: 'timeout' }
          }
          return {
            ok: true,
            data: {
              sessionId: `far-${remoteSessionNum}`,
              branch: `kettu/far-${remoteSessionNum}`,
              worktree: true,
              ...(call.kind === 'find_request_session'
                ? { createdAt: clock, state: remoteState }
                : {}),
            },
          }
        }
        if (call.kind === 'session_state') {
          return { ok: true, data: remoteState }
        }
        if (call.kind === 'work_delivery' && call.op === 'clean') {
          cleanCalls.push(call.sessionId)
          const waiters = cleanWaiters.get(call.sessionId)
          if (waiters) {
            cleanWaiters.delete(call.sessionId)
            for (const resolve of waiters) resolve()
          }
          return { ok: true, data: { result: 'removed' } }
        }
        return { ok: true, data: null }
      },
    })
    const bot = await createBot(h, repo)

    // Verify remote bridge helpers carry lastTurnContinuesAt from SessionSummary.
    const remoteSummary = {
      id: 'far-1',
      agentId: 'codex',
      title: 'Remote work',
      projectPath: '/srv/api',
      branch: 'kettu/far-1',
      status: 'ready',
      permissionCount: 0,
      error: null,
      archivedAt: null,
      createdAt: clock,
      updatedAt: clock + 100,
      lastTurn: {
        reason: 'limit',
        endedAt: clock + 100,
        error: 'Rate limit reached.',
        continuesAt: resetsAt,
      },
    } as unknown as SessionSummary
    const updateEvent = botRemoteSessionUpdateEvent('far', remoteSummary)
    expect(updateEvent.lastTurnContinuesAt).toBe(resetsAt)
    const probed = await readRemoteBotSessionState({
      call: { kind: 'session_state', hostId: 'far', sessionId: 'far-1' },
      callHost: async () => [remoteSummary],
    })
    expect(probed.ok).toBe(true)
    expect((probed.ok ? (probed.data as BotWorkSessionState) : null)?.lastTurnContinuesAt).toBe(
      resetsAt,
    )

    // 1. Remote work with planned continue stays non-terminal, keeps worktree & after-waiter.
    const remoteWork = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: 'far',
      projectPath: '/srv/api',
      title: 'Remote A',
      prompt: 'Remote A',
      worktree: true,
    })
    if (via === 'lookup') {
      expect(remoteWork).toMatchObject({
        sessionId: 'far-1',
        status: 'running',
        continuesAt: resetsAt,
      })
    }
    const remoteWaiter = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: 'far',
      projectPath: '/srv/api',
      title: 'Remote B after A',
      prompt: 'Remote B',
      worktree: true,
      after: remoteWork.id,
    })

    if (via === 'event') await h.bots.onRemoteEvent(updateEvent)
    const waitingRemote = await h.requestOf(bot.id, remoteWork.id)
    expect(waitingRemote.status).toBe('running')
    expect(waitingRemote.continuesAt).toBe(resetsAt)
    expect(cleanCalls).toEqual([])
    expect((await h.requestOf(bot.id, remoteWaiter.id)).status).toBe('queued')

    // Offline -> online reconnect does not mark cutAt or fail while remote still plans to continue.
    await h.bots.onRemoteEvent({ kind: 'host_offline', hostId: 'far' })
    expect((await h.requestOf(bot.id, remoteWork.id)).cutAt).toBeUndefined()
    await h.bots.onRemoteEvent({ kind: 'host_online', hostId: 'far', hostName: 'Far' })
    expect((await h.requestOf(bot.id, remoteWork.id)).continuesAt).toBe(resetsAt)
    expect(cleanCalls).toEqual([])

    // Remote user cancels continue -> reconnect/update drops continuesAt -> fails & cleans up.
    remoteState = {
      status: 'ready',
      permissionCount: 0,
      error: 'Rate limit reached.',
      lastTurnEndedAt: clock + 100,
      lastTurnReason: 'limit',
      workPending: false,
    }
    await h.bots.onRemoteEvent({
      ...updateEvent,
      lastTurnContinuesAt: null,
    })
    const failedRemote = await h.waitForRequest(
      bot.id,
      remoteWork.id,
      (req) => req.status === 'failed',
    )
    expect(failedRemote.status).toBe('failed')
    await waitForCleanCall('far-1')
    expect(cleanCalls).toEqual(['far-1'])
    const failedRemoteWaiter = await h.waitForRequest(
      bot.id,
      remoteWaiter.id,
      (req) => req.status === 'failed',
    )
    expect(failedRemoteWaiter.status).toBe('failed')

    // 2. Older remote peer without continuesAt in SessionSummary still fails immediately (no hang).
    const legacyWork = await h.bots.dispatch({
      botId: bot.id,
      targetHostId: 'far',
      projectPath: '/srv/api',
      title: 'Legacy peer work',
      prompt: 'Legacy peer work',
      worktree: true,
    })
    if (via === 'event') {
      await h.bots.onRemoteEvent({
        kind: 'session_update',
        hostId: 'far',
        sessionId: legacyWork.sessionId!,
        ...remoteState,
        lastTurnEndedAt: clock + 200,
      })
    }
    const failedLegacy = await h.waitForRequest(
      bot.id,
      legacyWork.id,
      (req) => req.status === 'failed',
    )
    expect(failedLegacy.status).toBe('failed')
    await waitForCleanCall(legacyWork.sessionId!)
    expect(cleanCalls).toContain(legacyWork.sessionId!)
  })
})
