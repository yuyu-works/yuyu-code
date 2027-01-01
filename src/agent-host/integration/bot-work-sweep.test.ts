// What Bots leave behind: a worktree goes once nothing in it is kept nowhere else, and its session
// is archived with it when the user asked for that, also for work that could not go as it ended.
// Runs real git, worktrees, sessions and Bots together, on a clock the tests move.

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import {
  botDeliveryMerged,
  type BotDelivery,
  type BotDeliveryAction,
  type BotDeliveryStep,
} from '@shared/bot-delivery'
import type {
  BotRemoteAnswer,
  BotRemoteCall,
  BotRequest,
  BotSessionRef,
  BotWorkSessionState,
} from '@shared/bots'
import type { Platform } from '@shared/platform'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { AgentId, ConfigOption, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import { BotManager, type BotManagerDeps, type BotSessionBridge } from '../bots/manager'
import { BotWorkUserSends } from '../bots/user-send'
import type { AgentConnection, PromptResult } from '../connection'
import { DamagedRecords } from '../damaged-records'
import { Diagnostics } from '../diagnostics'
import type { GitServiceApi } from '../git/api'
import { createExec } from '../git/exec'
import { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import { projectsFile, returnedFile, sessionsFile } from '../storage'
import { createValidators } from '../validate'
import { createWorktreeGit } from '../worktrees/git'
import { WorktreeManager } from '../worktrees/manager'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const PATIENT = 20_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const PLATFORM = process.platform as Platform
const GIT_ENV = {
  ...process.env,
  LC_ALL: 'C',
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
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: 'pipe' }).trim()
}

/** A project that sits on `main`, whose remote has `dev` too, and a clone where others merge. */
async function makeProject() {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-bot-work-sweep-')))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const repo = path.join(dir, 'app')
  const elsewhere = path.join(dir, 'elsewhere')
  git(dir, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  git(dir, 'init', '-q', '-b', 'main', 'app')
  await writeFile(path.join(repo, 'notes.txt'), 'first\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'first')
  git(repo, 'remote', 'add', 'origin', path.join(dir, 'origin.git'))
  git(repo, 'push', '-q', '-u', 'origin', 'main')
  git(repo, 'push', '-q', 'origin', 'main:dev')
  git(dir, 'clone', '-q', '-b', 'dev', path.join(dir, 'origin.git'), 'elsewhere')
  return {
    dir,
    repo,
    /** Its repositories, by where they are in the project. */
    repos: [''],
    /** Merges a pushed branch on the remote, as a pull request is. */
    mergeInto(into: 'dev' | 'main', branch: string, how: 'merge' | 'squash' = 'merge'): void {
      git(elsewhere, 'fetch', '-q')
      git(elsewhere, 'switch', '-q', into)
      if (how === 'squash') {
        git(elsewhere, 'merge', '-q', '--squash', `origin/${branch}`)
        git(elsewhere, 'commit', '-q', '-m', 'squashed')
      } else {
        git(elsewhere, 'merge', '-q', '--no-ff', '--no-edit', `origin/${branch}`)
      }
      git(elsewhere, 'push', '-q', 'origin', into)
    },
  }
}

type Project = Awaited<ReturnType<typeof makeProject>>
type ProjectFolder = Pick<Project, 'dir' | 'repo' | 'repos'>

/** A project folder with two repositories in it, whose work gets a worktree of each. */
async function makeProjectOfTwo(): Promise<ProjectFolder> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-bot-work-sweep-')))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const repo = path.join(dir, 'app')
  const repos = ['api', 'web']
  for (const name of repos) {
    await mkdir(path.join(repo, name), { recursive: true })
    git(path.join(repo, name), 'init', '-q', '-b', 'main')
    git(path.join(repo, name), 'commit', '-q', '--allow-empty', '-m', 'first')
  }
  return { dir, repo, repos }
}

/** A project folder with two repositories, each with its own bare remote and peer clone. */
async function makeProjectOfTwoWithRemotes() {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-bot-work-sweep-')))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const repo = path.join(dir, 'app')
  const repos = ['api', 'web'] as const
  const elsewhere = new Map<string, string>()
  for (const name of repos) {
    const bare = path.join(dir, `origin-${name}.git`)
    const local = path.join(repo, name)
    const peer = path.join(dir, `elsewhere-${name}`)
    await mkdir(local, { recursive: true })
    git(dir, 'init', '-q', '--bare', '-b', 'main', bare)
    git(local, 'init', '-q', '-b', 'main')
    await writeFile(path.join(local, 'notes.txt'), `${name}\n`)
    git(local, 'add', '.')
    git(local, 'commit', '-q', '-m', 'first')
    git(local, 'remote', 'add', 'origin', bare)
    git(local, 'push', '-q', '-u', 'origin', 'main')
    git(local, 'push', '-q', 'origin', 'main:dev')
    git(dir, 'clone', '-q', '-b', 'dev', bare, peer)
    elsewhere.set(name, peer)
  }
  return {
    dir,
    repo,
    repos: [...repos],
    mergeInto(name: (typeof repos)[number], into: 'dev' | 'main', branch: string): void {
      const peer = elsewhere.get(name)!
      git(peer, 'fetch', '-q')
      git(peer, 'switch', '-q', into)
      git(peer, 'merge', '-q', '--no-ff', '--no-edit', `origin/${branch}`)
      git(peer, 'push', '-q', 'origin', into)
    },
  }
}

/** Another computer, by what it answers here and what it was asked. */
function anotherComputer() {
  const far = {
    online: true,
    archives: true,
    /** What it says of the work's session. */
    state: { lastTurnEndedAt: null } as Partial<BotWorkSessionState>,
    clean: 'removed' as 'removed' | 'kept',
    /** What the work's session there reported. */
    delivery: null as BotDelivery | null,
    asked: [] as string[],
    answer(call: BotRemoteCall): BotRemoteAnswer {
      if (call.kind === 'list_targets') {
        const project = { path: '/srv/api', name: 'api' }
        const self = { hostId: 'far', name: 'Far', platform: 'linux', online: true, self: false }
        return { ok: true, data: [{ ...self, projects: [project], agents: [], load: null }] }
      }
      if (call.kind === 'dispatch_session') {
        return { ok: true, data: { sessionId: 'far-1', branch: 'kettu/far', worktree: true } }
      }
      if (call.kind === 'read_session_reply') return { ok: true, data: 'Done.' }
      if (!far.online) return { ok: false, code: 'offline', message: 'Host far is offline.' }
      if (call.kind === 'session_state') {
        const idle = { status: 'closed', permissionCount: 0, error: null, workPending: false }
        return { ok: true, data: { ...idle, ...far.state } }
      }
      if (call.kind === 'work_delivery') {
        if (call.op !== 'clean') return { ok: true, data: { delivery: far.delivery } }
        far.asked.push(`clean after ${call.turnEndedAt}`)
        return { ok: true, data: { result: far.clean } }
      }
      if (call.kind === 'archive_session') {
        far.asked.push(call.ifUnused ? 'archive if unused' : 'archive')
        if (!far.archives) return { ok: false, code: 'failed', message: 'Turned off there.' }
      }
      return { ok: true, data: null }
    },
  }
  return far
}

/** One run of the host on the project's folder at `clock`; a second one there is a restart. */
async function startHost(
  { dir, repo, repos }: ProjectFolder,
  options: { archives?: boolean; clock?: number; firstLookMs?: number } = {},
) {
  let clock = options.clock ?? Date.UTC(2026, 0, 5, 9)
  const now = () => clock
  const settings = {
    archives: options.archives ?? true,
    /** Where new worktrees go. */
    root: path.join(dir, 'worktrees'),
  }
  const far = anotherComputer()
  const projects = new Projects({
    file: projectsFile(dir, () => {}),
    platform: PLATFORM,
    now,
  } as ConstructorParameters<typeof Projects>[0])
  await projects.load()
  await projects.add(repo)
  const damaged = new DamagedRecords(dir, () => {})
  await damaged.load()
  const exec = createExec(() => GIT_ENV).exec
  const worktrees = new WorktreeManager({
    git: createWorktreeGit({
      exec: async (file, args, options) => {
        if (
          (args[0] === 'merge-tree' && seen.failMergeTree) ||
          (args[0] === 'remote' && seen.failRemoteAt > 0 && --seen.failRemoteAt === 0)
        ) {
          return { code: null, stdout: '', stderr: '', failure: 'timeout', message: 'timed out' }
        }
        return exec(file, args, options)
      },
      platform: PLATFORM,
      homeDir: dir,
    }),
    platform: PLATFORM,
    root: () => settings.root,
    settings: (folder) => projects.worktreeSettings(folder),
    projectRepositories: async () => ({
      projectRoot: repo,
      repositories: repos.map((name) => path.join(repo, name)),
    }),
    env: async () => GIT_ENV,
    log: () => {},
  })

  let mode = 'agent'
  const config = (): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: mode,
      choices: ['read-only', 'agent', 'agent-full-access'].map((value) => ({ value, name: value })),
    },
  ]
  const turns: ((stopReason?: StopReason) => void)[] = []
  const turnWaiters: (() => void)[] = []
  const summaryListeners = new Set<(summary: SessionSummary) => void>()
  const inFlight = new Set<Promise<void>>()
  const track = <T>(promise: Promise<T>): Promise<T> => {
    const done = promise.then(
      () => undefined,
      () => undefined,
    )
    inFlight.add(done)
    void done.finally(() => inFlight.delete(done))
    return promise
  }
  let acp = 0
  const connection: Partial<AgentConnection> = {
    isClosed: false,
    systemPromptAppend: true,
    newSession: async () => ({ sessionId: `acp-${++acp}`, config: config() }),
    resumeSession: async (id) => ({ sessionId: id, config: config() }),
    setConfigOption: async (_session, id, value) => {
      if (id === 'mode') mode = String(value)
      return config()
    },
    prompt: () =>
      new Promise<PromptResult>((resolve) => {
        turns.push((stopReason = 'end_turn') => resolve({ stopReason, tokens: null, models: [] }))
        for (const notify of turnWaiters.splice(0)) notify()
      }),
    cancel: async () => turns.shift()?.('cancelled'),
    register: () => {},
    unregister: () => {},
    reopen: () => {},
    closeSession: async () => {},
  }
  const runtime = {
    init: { capabilities: { resumeSession: true, closeSession: true } },
    connection,
  }
  const stateOf = (summary: SessionSummary): BotWorkSessionState & { agentId: AgentId } => ({
    status: summary.status,
    permissionCount: summary.permissionCount,
    error: summary.error ?? null,
    lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
    lastTurnReason: summary.lastTurn?.reason ?? null,
    workPending: summary.workPending === true,
    interrupted: summary.interrupted ?? null,
    agentId: summary.agentId,
    ...(summary.archivedAt !== null ? { archivedAt: summary.archivedAt } : {}),
    ...(summary.pinnedAt !== null ? { pinnedAt: summary.pinnedAt } : {}),
  })
  const events = {
    summary: (summary: SessionSummary) => {
      for (const listener of [...summaryListeners]) listener(summary)
      void track(
        bots.onLocalSessionUpdate({
          sessionId: summary.id,
          ...stateOf(summary),
          branch: summary.branch,
          origin: summary.origin,
        }),
      )
    },
  }
  const sessions: SessionManager = new SessionManager({
    platform: PLATFORM,
    agents: {
      has: (id: AgentId) => id === 'codex',
      name: () => 'Codex',
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_id: string, value: unknown[]) => value,
      offersFullAccess: () => true,
      status: () => ({ capabilities: {}, signIn: 'signed-in' }),
      whileOpening: (_id: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      authRequired: () => {},
      signedIn: () => {},
    } as unknown as AgentManager,
    projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    worktrees,
    file: sessionsFile(dir, () => {}, { onDamaged: (found) => damaged.note('sessions', found) }),
    damaged,
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => seen.git,
    events: new Proxy(events, {
      get: (target, key) => target[key as keyof typeof target] ?? (() => {}),
    }) as unknown as SessionEvents,
    settings: () => ({ startModes: {}, autoArchiveFinishedBotWork: settings.archives }) as never,
    botWorkHasActiveRequest: (sessionId) => bots.hasActiveRequestForWorkSession(sessionId),
    sessionInUse: () => seen.waited,
    terminalsOpen: async () => seen.terminal,
    now,
  } as ConstructorParameters<typeof SessionManager>[0])

  /** What a test says of a session that only a running agent or another part would bring about. */
  const seen = {
    hold: null as string | null,
    terminal: false,
    failMergeTree: false,
    failRemoteAt: 0,
    /** Whether something else here waits on it, as an open inbox card does. */
    waited: false,
    state: {} as Partial<BotWorkSessionState>,
    /** What happens while the project is fetched. */
    fetching: null as (() => void) | null,
    /** The git of the sessions, which only work sent here from another computer needs. */
    git: null as GitServiceApi | null,
  }
  const reports: string[] = []
  const reportWaiters: (() => void)[] = []
  const bridge = {
    createMainSession: async () => ({ sessionId: 'main-1' }),
    createWorkSession: (params) => sessions.createBotWorkSession(params),
    sendMessage: async (id, content) => {
      reports.push(`${id} ${JSON.stringify(content)}`)
      for (const notify of reportWaiters.splice(0)) notify()
    },
    addNotice: () => {},
    readLatestReply: async () => 'Done.',
    archiveSession: (id) => track(sessions.archive(id, true)),
    stopSession: (id) => sessions.cancel(id),
    deleteSession: async () => {},
    countBotWorkSessions: () => 0,
    isBotMainNonEmpty: () => false,
    hasActiveMainSession: () => true,
    isSessionRunning: (id) => sessions.isSessionWorking(id),
    isSessionWaiting: (id) => sessions.isSessionWaiting(id),
    isWorkSessionActive: (id) => sessions.isWorkSessionActive(id),
    hasRunningWork: (id) => sessions.runningWork([id]).length > 0,
    sessionHoldReason: (id) => seen.hold ?? sessions.sessionHoldReason(id),
    botRefOf: (id) => sessions.botRefOf(id),
    workHeldOpen: (id) => sessions.workHeldOpen(id),
    workState: (id) => {
      if (!sessions.has(id)) return null
      const restoredAt = sessions.restoredAt(id)
      return { ...stateOf(sessions.summary(id)), restoredAt, ...seen.state }
    },
    upsertReceiptJob: () => {},
    addHandoffEntry: () => null,
    updateHandoffEntry: () => {},
    worktreeState: (id) => sessions.worktreeState(id),
    worktreeRepositories: (id) => sessions.worktreeRepositories(id),
    isBotWorktreeMerged: (...args) => sessions.isBotWorktreeMerged(...args),
    removeBotWorktree: (...args) => track(sessions.removeBotWorktree(...args)),
  } as BotSessionBridge
  const bots: BotManager = new BotManager({
    userDataPath: dir,
    platform: PLATFORM,
    homeDir: dir,
    hostName: () => 'Test',
    settings: () => ({
      ...DEFAULT_SETTINGS,
      bots: { maxConcurrent: 6 },
      autoArchiveFinishedBotWork: settings.archives,
    }),
    projects: () => projects.list(),
    projectsScanned: () => projects.listScanned(),
    agents: () => [],
    sessions: bridge,
    damaged,
    emit: () => {},
    log: () => {},
    reportDebounceMs: 1,
    finishedWorkDelayMs: options.firstLookMs,
    fetchProject: async (folder: string) => {
      git(folder, 'fetch', '-q', '--prune')
      seen.fetching?.()
    },
    remote: async (call: BotRemoteCall) => far.answer(call),
    now,
  } as unknown as BotManagerDeps)
  const internal = bots as unknown as {
    deliveryActions: {
      sweepDeliveries(): Promise<void>
      cleanUpDelivery(request: BotRequest, options?: { recheckSiblings?: boolean }): Promise<void>
      cleanUpUndelivered(
        request: BotRequest,
        reason?: string,
        left?: { turnEndedAt?: number },
      ): Promise<boolean>
      maybeAutoArchiveFinishedWork(request: BotRequest, late?: boolean): Promise<boolean>
      archiveFinishedWork(): Promise<void>
      heldCleanups: { arm(): void; stop(): void }
    }
    flushMainReports(botId: string): Promise<void>
    deliveryCleaning: Set<string>
    finishingRequests: Map<string, symbol>
    autoArchivingWork: Set<string>
    flushingReports: Map<string, number>
    reportingRequests: Map<string, number>
    deliveryRechecks: Map<string, boolean>
  }
  // The tests move `clock` by hand and drive sweeps through `round()`; keep the 5 s real-time
  // held-cleanup timer from firing behind that clock on a busy machine.
  const heldCleanupTimer = vi
    .spyOn(internal.deliveryActions.heldCleanups, 'arm')
    .mockImplementation(() => {})
  const wrapTracked = <T extends object, K extends keyof T>(
    target: T,
    key: K,
  ): { mockRestore(): void } => {
    const original = target[key] as unknown as (...args: unknown[]) => Promise<unknown>
    return vi.spyOn(target, key as never).mockImplementation(function (
      this: unknown,
      ...args: unknown[]
    ) {
      return track(original.apply(this, args))
    } as never)
  }
  const trackedSpies = [
    wrapTracked(internal.deliveryActions, 'cleanUpDelivery'),
    wrapTracked(internal.deliveryActions, 'cleanUpUndelivered'),
    wrapTracked(internal.deliveryActions, 'maybeAutoArchiveFinishedWork'),
    wrapTracked(internal.deliveryActions, 'archiveFinishedWork'),
    wrapTracked(internal, 'flushMainReports'),
  ]

  await sessions.load()
  await bots.load()
  const sends = new BotWorkUserSends(sessions, bots, now)

  let stopped = false
  const stop = async (): Promise<number> => {
    if (stopped) return clock
    stopped = true
    heldCleanupTimer.mockRestore()
    for (const spy of trackedSpies) spy.mockRestore()
    await bots.dispose()
    await Promise.allSettled([...inFlight])
    sessions.shutdown()
    await sessions.flush()
    await projects.flush()
    projects.dispose()
    return clock
  }
  cleanups.push(async () => void (await stop()))

  const hasPendingWork = () =>
    inFlight.size > 0 ||
    internal.deliveryCleaning.size +
      internal.finishingRequests.size +
      internal.autoArchivingWork.size +
      internal.flushingReports.size +
      internal.reportingRequests.size +
      internal.deliveryRechecks.size >
      0
  const quiet = async (): Promise<void> => {
    while (inFlight.size > 0) await Promise.allSettled([...inFlight])
    if (hasPendingWork()) {
      await vi.waitFor(() => expect(hasPendingWork()).toBe(false), PATIENT)
    }
    while (inFlight.size > 0) await Promise.allSettled([...inFlight])
  }
  const running = (): Promise<void> => {
    if (turns.length > 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      turnWaiters.push(resolve)
    })
  }
  const waitForSummary = (
    sessionId: string,
    match: (summary: SessionSummary) => boolean,
  ): Promise<void> => {
    if (sessions.has(sessionId) && match(sessions.summary(sessionId))) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const listener = (summary: SessionSummary) => {
        if (summary.id !== sessionId || !match(summary)) return
        summaryListeners.delete(listener)
        resolve()
      }
      summaryListeners.add(listener)
    })
  }
  /** Waits for the report of work that ends, and for what the host does after it. */
  const reported = async (ends: () => unknown): Promise<void> => {
    const before = reports.length
    const waitReport = new Promise<void>((resolve) => {
      const check = () => {
        if (reports.length > before) resolve()
        else reportWaiters.push(check)
      }
      reportWaiters.push(check)
    })
    clock += MINUTE
    await ends()
    if (reports.length <= before) await waitReport
    await quiet()
  }
  return {
    now,
    sessions,
    worktrees,
    bots,
    settings,
    seen,
    far,
    stop,
    quiet,
    running,
    waitForSummary,
    /** The round the host makes every 15 minutes, `later` than now. */
    async round(later = 15 * MINUTE): Promise<void> {
      clock += later
      await internal.deliveryActions.sweepDeliveries()
      await quiet()
    },
    /** Lets time pass without a round. */
    pass(ms: number): void {
      clock += ms
    },
    reported,
    endTurn: () => turns.shift()!(),
    end: () => reported(() => turns.shift()!()),
    /** The session goes on by itself, as when a background task ends, which is no more of the work. */
    async wake(work: Work): Promise<void> {
      await sessions.queue(work.sessionId, [{ type: 'text', text: 'done' }], 'port')
      await running()
      turns.shift()!()
      await waitForSummary(work.sessionId, () => !sessions.isSessionWorking(work.sessionId))
    },
    /** The user writes in the session itself. */
    async say(work: Work): Promise<void> {
      await sends.run(work.sessionId, () =>
        sessions.queue(work.sessionId, [{ type: 'text', text: 'and this?' }], 'port'),
      )
      await running()
    },
    request: async (work: Work): Promise<BotRequest> =>
      (await bots.workOf(work.botId)).find((item) => item.id === work.id)!,
    /** What is left of the work: its worktree on disk, and its session in the list. */
    left: (work: Work) => ({
      worktree: sessions.worktreeState(work.sessionId) === 'active' && existsSync(work.folder),
      session: sessions.summary(work.sessionId).archivedAt === null,
    }),
  }
}

type Host = Awaited<ReturnType<typeof startHost>>

interface Work {
  botId: string
  id: string
  sessionId: string
  folder: string
  branch: string
}

const KEPT = { worktree: true, session: true }
const CLEANED = { worktree: false, session: true }
const GONE = { worktree: false, session: false }

let bots = 0

async function makeBot(h: Host, { repo }: ProjectFolder): Promise<string> {
  const { id } = await h.bots.create({
    name: 'Worker',
    handle: `worker-${++bots}`,
    agentId: 'codex',
    grants: [
      { kind: 'project', hostId: null, path: repo, level: 'commands' },
      { kind: 'project', hostId: 'far', path: '/srv/api', level: 'commands' },
    ],
  })
  await h.bots.ensureMainSession(id)
  return id
}

/** Hands a new Bot work, whose first turn runs on. */
async function startWork(h: Host, project: ProjectFolder): Promise<Work> {
  const botId = await makeBot(h, project)
  const { id, sessionId } = await h.bots.dispatch({
    botId,
    targetHostId: null,
    projectPath: project.repo,
    title: 'Work',
    prompt: 'Work',
  })
  await h.running()
  const { worktree } = h.sessions.summary(sessionId!)
  return {
    botId,
    id,
    sessionId: sessionId!,
    folder: worktree!.path,
    branch: worktree!.branch,
  }
}

async function commitWork(
  { folder, branch }: Pick<Work, 'folder' | 'branch'>,
  { file = 'work.txt', push = true } = {},
): Promise<void> {
  await writeFile(path.join(folder, file), 'work\n')
  git(folder, 'add', '.')
  git(folder, 'commit', '-q', '-m', 'work')
  if (push) git(folder, 'push', '-q', 'origin', branch)
}

const reportOf = (steps: BotDeliveryStep[]) => ({
  summary: 'Did the work',
  checks: [{ name: 'Tests', ok: true }],
  checksMs: 1000,
  rule: steps.length > 0 ? 'Push, open a pull request into dev and merge it' : null,
  steps,
})

const MERGED_INTO_DEV: BotDeliveryStep[] = [
  { kind: 'push', state: 'done' },
  { kind: 'pr', state: 'done', pr: 12 },
  { kind: 'merge', state: 'done', into: 'dev' },
]

/** What a card says of a change that is yet to be merged. */
const toMergeInto = (into: string): BotDeliveryStep[] => [
  { kind: 'push', state: 'done' },
  { kind: 'pr', state: 'done', pr: 12 },
  { kind: 'merge', state: 'todo', into },
]

/** Work whose pushed change its card says is merged into `dev`, which is for a test to do. */
async function deliveredWork(h: Host, project: Project, steps = MERGED_INTO_DEV): Promise<Work> {
  const work = await startWork(h, project)
  await commitWork(work)
  await h.bots.reportDelivery(work.sessionId, reportOf(steps))
  await h.end()
  return work
}

/** Work with nothing to deliver that ended while something still held its session. */
async function heldWork(h: Host, project: ProjectFolder): Promise<Work> {
  const work = await startWork(h, project)
  h.seen.hold = 'context'
  await h.end()
  h.seen.hold = null
  expect(h.left(work)).toEqual(KEPT)
  return work
}

/** Finished work whose worktree went as it ended, while its session was not to be archived. */
async function cleanedWork(h: Host, project: Project): Promise<Work> {
  h.settings.archives = false
  const work = await startWork(h, project)
  await h.end()
  h.settings.archives = true
  expect(h.left(work)).toEqual(CLEANED)
  return work
}

/** Work that another computer sent here and that ended, and how that one asks to clean it up. */
async function workSentHere(h: Host, project: ProjectFolder) {
  const bot: BotSessionRef = {
    botId: 'bot-far',
    role: 'work',
    sourceKind: 'main',
    homeHostId: 'home',
  }
  const { sessionId, branch } = await h.sessions.createBotWorkSession({
    projectPath: project.repo,
    agentId: 'codex',
    model: null,
    prompt: 'Work',
    title: 'Work',
    level: 'commands',
    bot,
  })
  await h.running()
  h.endTurn()
  await h.waitForSummary(sessionId, () => h.sessions.sessionHoldReason(sessionId) === null)
  const folder = h.sessions.summary(sessionId).worktree!.path
  const work: Work = { botId: bot.botId, id: '', sessionId, folder, branch: branch! }
  const fetched: string[] = []
  const service = {
    branchPullRequests: () => new Map(),
    fetch: async (folder: string) => {
      fetched.push(folder)
      git(folder, 'fetch', '-q')
      h.seen.fetching?.()
    },
  }
  const clean = () => {
    h.seen.git = service as unknown as GitServiceApi
    return h.sessions.botWorkDelivery(sessionId, { op: 'clean', why: 'merged' }, 'home')
  }
  return { work, clean, fetched }
}

type Hold = [string, (h: Host, work: Work, on: boolean) => void | Promise<void>]

/** What shows that someone may still go on with a session, for as long as it lasts. */
const HELD_OPEN: Hold[] = [
  ['is in front of the user', (h, work, on) => h.sessions.show(on ? [work.sessionId] : [], 'port')],
  ['holds a draft', (h, work, on) => h.sessions.noteDrafts(on ? [work.sessionId] : [], null)],
  ['has a terminal open', (h, _work, on) => void (h.seen.terminal = on)],
  ['is waited on by something else', (h, _work, on) => void (h.seen.waited = on)],
]

const PINNED: Hold = ['is pinned', (h, work, on) => h.sessions.pin(work.sessionId, on)]

/** What keeps a session where it is, for as long as it lasts. */
const IN_USE: Hold[] = [
  PINNED,
  ['waits for an answer', (h, _work, on) => void (h.seen.state = on ? { permissionCount: 1 } : {})],
  ['has a background task', (h, _work, on) => void (h.seen.hold = on ? 'background' : null)],
  ...HELD_OPEN,
]

/** Takes a folder away, as the drive it is on is when that is not connected, and back again. */
async function unplug(folder: string): Promise<() => Promise<void>> {
  await rename(folder, `${folder}-away`)
  return () => rename(`${folder}-away`, folder)
}

/** The branches of the worktrees git has an entry for, in each repository of the project. */
const listed = ({ repo, repos }: ProjectFolder) =>
  repos.map((name) => {
    const [, ...linked] = git(path.join(repo, name), 'worktree', 'list', '--porcelain').split(
      '\n\n',
    )
    return linked.map((entry) => /^branch refs\/heads\/(.+)$/m.exec(entry)?.[1]).sort()
  })

/** Changes a saved file while no host runs. */
async function changeSaved(
  { dir }: Project,
  name: string,
  change: (saved: Record<'sessions' | 'requests', Record<string, unknown>[]>) => void,
): Promise<void> {
  const file = path.join(dir, 'state', name)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  change(saved)
  await writeFile(file, JSON.stringify(saved))
}

describe('work merged into another branch than the project sits on', () => {
  it.each(['merge', 'squash'] as const)('goes after a %s, and not before', async (how) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project)
    // The card says merged, while the remote's branch does not have it.
    await h.round()
    expect(h.left(work)).toEqual(KEPT)

    project.mergeInto('dev', work.branch, how)
    await h.round(HOUR)
    expect(h.left(work)).toEqual(GONE)
    expect((await h.request(work)).archivedAt).not.toBeNull()
    expect(git(project.repo, 'show', 'origin/dev:work.txt')).toBe('work')
  })

  it('reuses an unmerged local inspection across sweeps but rechecks a new remote tip', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project, toMergeInto('dev'))
    const inspect = vi.spyOn(h.worktrees, 'inspect')
    // Finishing the work can itself have triggered a background check.
    await h.round(6 * HOUR)
    expect(inspect).toHaveBeenCalledOnce()
    await h.round()
    expect(inspect).toHaveBeenCalledOnce()
    project.mergeInto('dev', work.branch)
    await h.round(HOUR)
    expect(h.left(work)).toEqual(GONE)
    expect(botDeliveryMerged((await h.request(work)).delivery)).toBe(true)
  })

  it('counts as merged while something still holds its session, and goes after that', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project, toMergeInto('dev'))
    const merged = async () => botDeliveryMerged((await h.request(work)).delivery)
    h.seen.hold = 'background'
    await h.round()
    expect(await merged()).toBe(false)
    project.mergeInto('dev', work.branch)
    await h.round()
    expect(await merged()).toBe(true)
    expect(h.left(work)).toEqual(KEPT)
    h.seen.hold = null
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it.each(IN_USE)('stays while its session %s, with its card merged', async (_name, use) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project, toMergeInto('dev'))
    use(h, work, true)
    project.mergeInto('dev', work.branch)
    await h.round()
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    expect(botDeliveryMerged((await h.request(work)).delivery)).toBe(true)
    use(h, work, false)
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it('stays as long as the user has it pinned, and goes within a day of that', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project, toMergeInto('main'))
    h.sessions.pin(work.sessionId, true)
    project.mergeInto('main', work.branch)
    await h.round()
    await h.round(30 * DAY)
    expect(h.left(work)).toEqual(KEPT)
    h.sessions.pin(work.sessionId, false)
    await h.round(DAY)
    expect(h.left(work)).toEqual(GONE)
  })

  it.each<[string, (h: Host, work: Work, on: boolean) => Promise<unknown>, typeof GONE]>([
    [
      'took it back from the archive',
      ({ sessions }, { sessionId }, on) =>
        on ? sessions.unarchive(sessionId) : sessions.archive(sessionId),
      GONE,
    ],
    [
      'put it back in the Tasks panel',
      ({ bots }, { id }, on) => (on ? bots.unarchiveRequests([id]) : bots.archiveRequests([id])),
      CLEANED,
    ],
  ])('stays once the user %s, until they undo that', async (_name, takeBack, left) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project)
    await takeBack(h, work, false)
    h.pass(HOUR)
    await takeBack(h, work, true)
    project.mergeInto('dev', work.branch)
    await h.round()
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    await takeBack(h, work, false)
    await h.round()
    expect(h.left(work)).toEqual(left)
  })

  it('goes when its session was deleted, which nobody can have open', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await deliveredWork(before, project, toMergeInto('dev'))
    project.mergeInto('dev', work.branch)
    const clock = await before.stop()
    await changeSaved(project, 'sessions.json', ({ sessions }) => {
      sessions.splice(
        sessions.findIndex((item) => item.id === work.sessionId),
        1,
      )
    })
    const h = await startHost(project, { clock })
    await h.round()
    expect((await h.request(work)).delivery?.cleanedAt).toBe(h.now())
  })

  it('stays when its card names a branch that it pushed itself', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await startWork(h, project)
    await commitWork(work)
    git(work.folder, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/1')
    await h.bots.reportDelivery(work.sessionId, reportOf(toMergeInto('feat/1')))
    await h.end()
    const elsewhere = path.join(project.dir, 'elsewhere')
    git(elsewhere, 'fetch', '-q')
    git(elsewhere, 'switch', '-q', 'feat/1')
    git(elsewhere, 'commit', '-q', '--allow-empty', '-m', 'more')
    git(elsewhere, 'push', '-q', 'origin', 'feat/1')
    await h.round()
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    expect(botDeliveryMerged((await h.request(work)).delivery)).toBe(false)
  })

  it('shares one fetch across 50 delivery checks and retries a failed fetch', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const first = await workSentHere(h, project)
    const second = await workSentHere(h, project)
    h.seen.terminal = true
    const count = () => first.fetched.length + second.fetched.length
    await Promise.all([first.clean(), second.clean()])
    for (let i = 2; i < 50; i++) await (i % 2 ? first : second).clean()
    expect(count()).toBe(1)
    h.pass(MINUTE - 1)
    await second.clean()
    expect(count()).toBe(1)
    h.pass(1)
    h.seen.fetching = () => {
      throw new Error('offline')
    }
    await first.clean()
    h.seen.fetching = null
    await second.clean()
    expect(count()).toBe(3)
    await h.sessions.botWorkDelivery(
      first.work.sessionId,
      { op: 'clean', why: 'merged', explain: true },
      'home',
    )
    expect(count()).toBe(4)
  })

  it('fetches again for a new delivery after a sibling checked the same repository', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const first = await workSentHere(h, project)
    const second = await workSentHere(h, project)
    await commitWork(first.work, { file: 'other.txt' })
    await commitWork(second.work)
    await h.sessions.reportRemoteBotDelivery(first.work.sessionId, reportOf(toMergeInto('dev')))
    expect(await first.clean()).toEqual({ result: 'kept' })
    expect(first.fetched).toEqual([project.repo])

    h.pass(1_000)
    project.mergeInto('dev', second.work.branch)
    h.seen.git = null
    await h.sessions.reportRemoteBotDelivery(second.work.sessionId, reportOf(MERGED_INTO_DEV))
    expect(await second.clean()).toEqual({ result: 'removed' })
    expect(second.fetched).toEqual([project.repo])
    expect(existsSync(first.work.folder)).toBe(true)
    expect(existsSync(second.work.folder)).toBe(false)
  })

  it('only skips a known unmerged checkout until its inputs change or six hours pass', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work)
    await h.sessions.reportRemoteBotDelivery(work.sessionId, reportOf(toMergeInto('dev')))
    const inspect = vi.spyOn(h.worktrees, 'inspect')
    const kept = async (calls: number) => {
      expect(await clean()).toEqual({ result: 'kept' })
      expect(inspect).toHaveBeenCalledTimes(calls)
    }
    await kept(1)
    h.pass(15 * MINUTE)
    await kept(1)
    h.pass(6 * HOUR - 15 * MINUTE)
    await kept(2)
    git(project.repo, 'commit', '-q', '--allow-empty', '-m', 'advance base')
    await kept(3)
    await commitWork(work, { file: 'more.txt' })
    await kept(4)
    h.pass(MINUTE)
    await kept(5)
    git(work.folder, 'switch', '-q', '--detach', 'HEAD~')
    await kept(6)
    await kept(7)
  })

  it('keeps unrelated inspections when cleaning a branch rewrites the repository config', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const first = await workSentHere(h, project)
    const other = await workSentHere(h, project)
    await commitWork(first.work)
    await commitWork(other.work, { file: 'other.txt' })
    git(first.work.folder, 'branch', '--set-upstream-to', 'origin/' + first.work.branch)
    await h.sessions.reportRemoteBotDelivery(first.work.sessionId, reportOf(toMergeInto('dev')))
    expect(await other.clean()).toEqual({ result: 'kept' })
    project.mergeInto('dev', first.work.branch)
    h.pass(15 * MINUTE)
    expect(await first.clean()).toEqual({ result: 'removed' })
    const inspect = vi.spyOn(h.worktrees, 'inspect')
    expect(await other.clean()).toEqual({ result: 'kept' })
    expect(await other.clean()).toEqual({ result: 'kept' })
    expect(inspect).not.toHaveBeenCalled()
    expect(other.fetched).toHaveLength(1)
  })

  it('reuses the inspection beside inactive children but never beside held or shared work', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work)
    const trees = h.sessions.worktrees
    const [owner] = trees.worktreeUsers(work.folder)
    const child = { ...owner!, id: 'child', parentId: work.sessionId, origin: 'subagent' as const }
    const archived = { ...owner!, id: 'archived', archivedAt: h.now() }
    const users = vi.spyOn(trees, 'worktreeUsers').mockReturnValue([owner!, child, archived])
    const inspect = vi.spyOn(h.worktrees, 'inspect')
    const check = async (calls: number) => {
      h.pass(15 * MINUTE)
      expect(await clean()).toEqual({ result: 'kept' })
      expect(inspect).toHaveBeenCalledTimes(calls)
    }
    await check(1)
    await check(1)
    child.lastTurn = { reason: 'limit', endedAt: h.now(), continuesAt: h.now() + HOUR }
    await check(2)
    await check(3)
    users.mockReturnValue([owner!, { ...archived, archivedAt: undefined }])
    await check(4)
    await check(5)
  })

  it('checks again on a new turn even when the checkout stays put', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work)
    await clean()
    h.seen.git = null
    h.pass(MINUTE)
    await h.wake(work)
    const inspect = vi.spyOn(h.worktrees, 'inspect')
    expect(await clean()).toEqual({ result: 'kept' })
    expect(inspect).toHaveBeenCalledOnce()
  })

  it('rechecks the delivery branch after a transient remote lookup failure', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work)
    await h.sessions.reportRemoteBotDelivery(work.sessionId, reportOf(toMergeInto('dev')))
    project.mergeInto('dev', work.branch, 'merge')
    // The shared refs were read successfully. Fail the remote lookup during inspection.
    h.seen.failRemoteAt = 2
    expect(await clean()).toEqual({ result: 'kept' })
    expect(h.seen.failRemoteAt).toBe(0)
    expect(await clean()).toEqual({ result: 'removed' })
  })

  it('retries an inconclusive squash merge check on the next question', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work)
    await commitWork(work, { file: 'second.txt' })
    await h.sessions.reportRemoteBotDelivery(work.sessionId, reportOf(toMergeInto('dev')))
    project.mergeInto('dev', work.branch, 'squash')
    h.seen.failMergeTree = true
    expect(await clean()).toEqual({ result: 'kept' })
    h.seen.failMergeTree = false
    expect(await clean()).toEqual({ result: 'removed' })
  })

  it('checks dirty merged work every time and never skips a discard', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work, { push: false })
    const inspect = vi.spyOn(h.worktrees, 'inspect')
    expect(await clean()).toEqual({ result: 'kept' })
    expect(await clean()).toEqual({ result: 'kept' })
    expect(inspect).toHaveBeenCalledTimes(1)
    await h.sessions.botWorkDelivery(work.sessionId, { op: 'clean', why: 'discarded' }, 'home')
    expect(inspect).toHaveBeenCalledTimes(2)
    git(project.repo, 'merge', '-q', '--ff-only', work.branch)
    const draft = path.join(work.folder, 'draft')
    await writeFile(draft, 'keep')
    expect(await clean()).toEqual({ result: 'kept' })
    expect(await clean()).toEqual({ result: 'kept' })
    expect(inspect).toHaveBeenCalledTimes(4)
    await rm(draft)
    expect(await clean()).toEqual({ result: 'removed' })
  })

  it('checks the remote again immediately before a manual merge', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work)
    await h.sessions.reportRemoteBotDelivery(work.sessionId, reportOf(toMergeInto('dev')))
    expect(await clean()).toEqual({ result: 'kept' })
    project.mergeInto('dev', work.branch)
    const params = createValidators('linux')['sessions.botWorkDelivery']({
      sessionId: work.sessionId,
      op: 'clean',
      why: 'merged',
      fresh: true,
    })
    expect(await h.sessions.botWorkDelivery(work.sessionId, params, 'home')).toEqual({
      result: 'removed',
    })
  })

  it('goes when the computer that sent it here asks for that', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work)
    await h.sessions.reportRemoteBotDelivery(work.sessionId, reportOf(MERGED_INTO_DEV))
    expect(await clean()).toEqual({ result: 'kept' })
    project.mergeInto('dev', work.branch)
    h.pass(MINUTE)
    expect(await clean()).toEqual({ result: 'removed' })
    expect(existsSync(work.folder)).toBe(false)
  })

  it.each<Hold>([
    ['has it pinned', (h, work, on) => h.sessions.pin(work.sessionId, on)],
    ...HELD_OPEN.slice(0, 1),
    [
      'took it back from the archive',
      async ({ sessions, pass }, { sessionId }, on) => {
        await sessions.archive(sessionId)
        pass(HOUR)
        if (on) await sessions.unarchive(sessionId)
      },
    ],
  ])('stays there while someone %s, and says it is merged', async (_name, use) => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    await commitWork(work)
    await h.sessions.reportRemoteBotDelivery(work.sessionId, reportOf(toMergeInto('dev')))
    await use(h, work, true)
    expect(await clean()).toEqual({ result: 'kept' })
    project.mergeInto('dev', work.branch)
    h.pass(MINUTE)
    expect(await clean()).toEqual({ result: 'kept', merged: true })
    expect(existsSync(work.folder)).toBe(true)
    await use(h, work, false)
    expect(await clean()).toEqual({ result: 'removed' })
  })

  it.each<[string, BotDeliveryStep[] | null]>([
    ['a merged change', MERGED_INTO_DEV],
    ['nothing to deliver', null],
  ])('stays there with %s when someone opens it during the fetch', async (_name, steps) => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    if (steps) {
      await commitWork(work)
      await h.sessions.reportRemoteBotDelivery(work.sessionId, reportOf(steps))
      project.mergeInto('dev', work.branch)
    }
    h.seen.fetching = () => void (h.seen.terminal = true)
    expect(await clean()).toMatchObject({ result: 'kept' })
    expect(existsSync(work.folder)).toBe(true)
    h.seen.fetching = null
    h.seen.terminal = false
    expect(await clean()).toEqual({ result: 'removed' })
  })

  it.each<[string, (work: Work) => Promise<void>]>([
    ['an uncommitted file', (work) => writeFile(path.join(work.folder, 'more.txt'), 'more\n')],
    ['a later commit', (work) => commitWork(work, { file: 'more.txt', push: false })],
  ])('stays with %s', async (_name, add) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project)
    project.mergeInto('dev', work.branch)
    await add(work)
    await h.round()
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    expect(await readFile(path.join(work.folder, 'more.txt'), 'utf8')).not.toBe('')
  })

  it('stays while the drive of its worktree is away, says so once, and goes after that', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project)
    project.mergeInto('dev', work.branch)
    const plugIn = await unplug(h.settings.root)
    await h.round()
    await h.round(HOUR)
    expect(h.sessions.summary(work.sessionId).archivedAt).toBeNull()
    expect((await h.request(work)).delivery?.cleanedAt).toBeUndefined()
    const { entries } = await h.sessions.snapshot(work.sessionId)
    expect(entries.filter((entry) => entry.kind === 'notice')).toHaveLength(1)
    await plugIn()
    await h.round(4 * HOUR)
    expect(h.left(work)).toEqual(GONE)
  })

  it('stays while the user has not said what to do with the change', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project, [])
    await h.round()
    await h.round(2 * DAY)
    expect(h.left(work)).toEqual(KEPT)
  })

  it('fetches every repository in a multi-repository project to see remote merges and clean up', async () => {
    const project = await makeProjectOfTwoWithRemotes()
    const h = await startHost(project)
    const work = await startWork(h, project)
    for (const name of project.repos) {
      await commitWork({ folder: path.join(work.folder, name), branch: work.branch })
    }
    await h.bots.reportDelivery(work.sessionId, reportOf(toMergeInto('dev')))
    await h.end()

    // Before remote merge, both repositories stay unmerged.
    await h.round()
    expect(h.left(work)).toEqual(KEPT)
    expect(botDeliveryMerged((await h.request(work)).delivery)).toBe(false)

    // Merging only one repository still keeps the multi-repo worktree.
    project.mergeInto('api', 'dev', work.branch)
    await h.round(HOUR)
    expect(h.left(work)).toEqual(KEPT)
    expect(botDeliveryMerged((await h.request(work)).delivery)).toBe(false)

    // Once every repository is merged on its remote, one sweep fetches both, removes the worktree,
    // and marks the delivery merged and cleaned.
    project.mergeInto('web', 'dev', work.branch)
    await h.round(4 * HOUR)
    expect(h.left(work)).toEqual(GONE)
    const settled = await h.request(work)
    expect(botDeliveryMerged(settled.delivery)).toBe(true)
    expect(settled.delivery?.cleanedAt).toBeDefined()
    expect(settled.archivedAt).not.toBeNull()
  })

  it('fetches every repository on the computer that ran multi-repository work from another host', async () => {
    const project = await makeProjectOfTwoWithRemotes()
    const h = await startHost(project)
    const { work, clean, fetched } = await workSentHere(h, project)
    for (const name of project.repos) {
      await commitWork({ folder: path.join(work.folder, name), branch: work.branch })
    }
    await h.sessions.reportRemoteBotDelivery(work.sessionId, reportOf(MERGED_INTO_DEV))

    expect(await clean()).toEqual({ result: 'kept' })
    expect(fetched).toEqual(project.repos.map((name) => path.join(project.repo, name)))

    for (const name of project.repos) project.mergeInto(name as 'api' | 'web', 'dev', work.branch)
    h.pass(MINUTE)
    expect(await clean()).toEqual({ result: 'removed' })
    expect(existsSync(work.folder)).toBe(false)
  })
})

describe('work with nothing to deliver', () => {
  it.each<[string, Partial<BotWorkSessionState>]>([
    ['its session was held as it did', {}],
    ['no turn of its session is known to have ended', { lastTurnEndedAt: null }],
  ])('goes a day after it ended, when %s', async (_name, state) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    h.seen.state = state
    await h.round(23 * HOUR)
    expect(h.left(work)).toEqual(KEPT)
    await h.round(HOUR)
    expect(h.left(work)).toEqual(GONE)
    expect((await h.request(work)).archivedAt).not.toBeNull()
  })

  it('waits another day once its session went on', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    h.pass(20 * HOUR)
    await h.say(work)
    h.seen.hold = 'context'
    await h.end()
    h.seen.hold = null
    await h.round(23 * HOUR)
    expect(h.left(work)).toEqual(KEPT)
    await h.round(HOUR)
    expect(h.left(work)).toEqual(GONE)
  })

  it('goes after a restart as well', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await heldWork(before, project)
    const h = await startHost(project, { clock: await before.stop() })
    await h.round(23 * HOUR)
    expect(h.left(work)).toEqual(KEPT)
    await h.round(HOUR)
    expect(h.left(work)).toEqual(GONE)
  })

  it('goes from cancelled work, a day after its session last did anything', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await startWork(h, project)
    h.seen.hold = 'background'
    await h.bots.cancelRequest(work.id)
    h.pass(HOUR)
    await h.wake(work)
    h.seen.hold = null
    await h.round(23 * HOUR)
    expect(h.left(work)).toEqual(KEPT)
    await h.round(HOUR)
    // Only work that was done is archived.
    expect(h.left(work)).toEqual(CLEANED)
  })

  it('goes from an archived session, a day after the user last had it', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const [archived, restored] = [await heldWork(h, project), await heldWork(h, project)]
    await h.sessions.archive(archived.sessionId)
    await h.sessions.archive(restored.sessionId)
    h.pass(20 * HOUR)
    await h.sessions.unarchive(restored.sessionId)
    await h.bots.unarchiveRequests([restored.id])
    await h.round(10 * HOUR)
    expect(h.left(archived)).toEqual(GONE)
    expect(h.left(restored)).toEqual(KEPT)
    await h.round(14 * HOUR)
    await h.round(DAY)
    expect(h.left(restored)).toEqual(CLEANED)
  })

  it.each(IN_USE)('stays while its session %s', async (_name, use) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    use(h, work, true)
    await h.round(DAY)
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    use(h, work, false)
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it('stays when someone opens it while its project is fetched', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    h.seen.fetching = () => void (h.seen.terminal = true)
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
  })

  it('stays on this computer while someone has it open, whoever sent it here', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work, clean } = await workSentHere(h, project)
    h.seen.terminal = true
    expect(await clean()).toEqual({ result: 'kept' })
    expect(existsSync(work.folder)).toBe(true)
    h.seen.terminal = false
    expect(await clean()).toEqual({ result: 'removed' })
  })

  it('is not fetched for again once it is gone, however often it is asked for', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { clean, fetched } = await workSentHere(h, project)
    expect(await clean()).toEqual({ result: 'removed' })
    expect(await clean()).toEqual({ result: 'gone' })
    expect(await clean()).toEqual({ result: 'gone' })
    expect(fetched).toEqual([project.repo])
  })

  it.each<[string, (work: Work) => Promise<void>, (work: Work, project: Project) => unknown]>([
    [
      'an uncommitted file',
      (work) => writeFile(path.join(work.folder, 'notes.md'), 'notes\n'),
      (work) => rm(path.join(work.folder, 'notes.md')),
    ],
    [
      'a commit that is nowhere else',
      (work) => commitWork(work, { push: false }),
      (work, { repo }) => git(repo, 'merge', '-q', work.branch),
    ],
    [
      'a commit that waits for its merge',
      (work) => commitWork(work),
      (work, project) => project.mergeInto('main', work.branch),
    ],
  ])('stays, and says nothing, while it holds %s', async (_name, add, settle) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    await add(work)
    await h.round(DAY)
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    const { entries } = await h.sessions.snapshot(work.sessionId)
    expect(entries.filter((entry) => entry.kind === 'notice')).toEqual([])
    await settle(work, project)
    await h.round(DAY)
    expect(h.left(work)).toEqual(GONE)
  })

  it('stays while its project is out of reach, as on a drive not connected', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    const away = path.join(project.dir, 'away')
    const worktrees = path.join(project.dir, 'worktrees')
    await rename(project.repo, `${away}-app`)
    await rename(worktrees, `${away}-worktrees`)
    await h.round(DAY)
    await rename(`${away}-app`, project.repo)
    await rename(`${away}-worktrees`, worktrees)
    expect(h.left(work)).toEqual(KEPT)
    await h.round(DAY)
    expect(h.left(work)).toEqual(GONE)
  })
})

describe.each([
  ['one repository', makeProject],
  ['several repositories', makeProjectOfTwo],
])('work whose worktree cannot be seen, in a project of %s', (_name, make) => {
  /** Where the work has the project's first repository. */
  const checkout = (project: ProjectFolder, work: Work) => path.join(work.folder, project.repos[0]!)

  it('stays while only the drive that has it is away, and can be gone on with later', async () => {
    const project = await make()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    const notes = path.join(checkout(project, work), 'more.txt')
    await writeFile(notes, 'more\n')
    const plugIn = await unplug(h.settings.root)
    await h.round(DAY)
    await h.round(DAY)
    expect(h.sessions.summary(work.sessionId).archivedAt).toBeNull()
    expect(listed(project)).toEqual(project.repos.map(() => [work.branch]))
    await plugIn()
    expect(h.left(work)).toEqual(KEPT)
    expect(git(checkout(project, work), 'status', '--short')).toBe('?? more.txt')
    await h.say(work)
    await h.end()
    expect(await readFile(notes, 'utf8')).toBe('more\n')
    await rm(notes)
    await h.round(DAY)
    expect(h.left(work)).toEqual(GONE)
  })

  it('stays when git forgot it and its branch while that drive was away', async () => {
    const project = await make()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    const notes = path.join(checkout(project, work), 'more.txt')
    await writeFile(notes, 'more\n')
    const plugIn = await unplug(h.settings.root)
    for (const name of project.repos) {
      git(path.join(project.repo, name), 'worktree', 'prune')
      git(path.join(project.repo, name), 'branch', '-q', '-D', work.branch)
    }
    await h.round(DAY)
    await plugIn()
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    // Without this file nothing shows that the folder was ever a worktree.
    await rm(path.join(checkout(project, work), '.git'))
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    expect(await readFile(notes, 'utf8')).toBe('more\n')
  })

  it('stays when it and its project go out of reach just as it is removed', async () => {
    const project = await make()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    const plugIn: (() => Promise<void>)[] = []
    const remove = vi.spyOn(WorktreeManager.prototype, 'remove')
    cleanups.push(async () => remove.mockRestore())
    remove.mockImplementationOnce(async function (this: WorktreeManager, ...args) {
      for (const folder of [project.repo, h.settings.root]) plugIn.push(await unplug(folder))
      return this.remove(...args)
    })
    await h.round(DAY)
    expect(plugIn).toHaveLength(2)
    for (const back of plugIn) await back()
    expect(h.left(work)).toEqual(KEPT)
    await h.round(DAY)
    expect(h.left(work)).toEqual(GONE)
  })

  it('leaves the others on that drive as they are, also a pinned and an unmerged one', async () => {
    const project = await make()
    const h = await startHost(project)
    const plain = await heldWork(h, project)
    const pinned = await heldWork(h, project)
    const unmerged = await heldWork(h, project)
    h.sessions.pin(pinned.sessionId, true)
    await commitWork({ ...unmerged, folder: checkout(project, unmerged) }, { push: false })
    const works = [plain, pinned, unmerged]
    const branches = (some: Work[]) =>
      project.repos.map(() => some.map((work) => work.branch).sort())
    const plugIn = await unplug(h.settings.root)
    await h.round(DAY)
    await h.round(DAY)
    expect(listed(project)).toEqual(branches(works))
    await plugIn()
    expect(works.map(h.left)).toEqual([KEPT, KEPT, KEPT])
    await h.round(DAY)
    expect(works.map(h.left)).toEqual([GONE, KEPT, KEPT])
    expect(listed(project)).toEqual(branches([pinned, unmerged]))
  })

  it('stays while its repositories are away, although its own folder is gone', async () => {
    const project = await make()
    const h = await startHost(project)
    const work = await heldWork(h, project)
    await commitWork({ ...work, folder: checkout(project, work) }, { push: false })
    await rm(work.folder, { recursive: true })
    const repos = project.repos.map((name) => path.join(project.repo, name))
    const plugIn = await Promise.all(repos.map(unplug))
    await h.round(DAY)
    await h.round(DAY)
    for (const back of plugIn) await back()
    expect(h.sessions.summary(work.sessionId).archivedAt).toBeNull()
    expect(h.sessions.worktreeState(work.sessionId)).toBe('active')
    expect(listed(project)).toEqual(project.repos.map(() => [work.branch]))
  })

  it('goes when someone deleted its folder, and git keeps its entries for the others', async () => {
    const project = await make()
    const h = await startHost(project)
    const beside = await heldWork(h, project)
    const deleted = await heldWork(h, project)
    h.settings.root = path.join(project.dir, 'drive')
    const away = await heldWork(h, project)
    for (const { sessionId } of [beside, away]) h.sessions.pin(sessionId, true)
    const plugIn = await unplug(h.settings.root)
    await rm(deleted.folder, { recursive: true })
    await h.round(DAY)
    expect(h.left(deleted)).toEqual(GONE)
    expect(listed(project)).toEqual(project.repos.map(() => [beside.branch, away.branch].sort()))
    await plugIn()
    expect([beside, away].map(h.left)).toEqual([KEPT, KEPT])
    expect(git(checkout(project, away), 'branch', '--show-current')).toBe(away.branch)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'stays while the folder it is in cannot be read',
    async () => {
      const project = await make()
      const h = await startHost(project)
      const work = await heldWork(h, project)
      const { root } = h.settings
      cleanups.push(() => chmod(root, 0o700))
      await chmod(root, 0)
      await h.round(DAY)
      await h.round(DAY)
      expect(listed(project)).toEqual(project.repos.map(() => [work.branch]))
      await chmod(root, 0o700)
      expect(h.left(work)).toEqual(KEPT)
      await h.round(DAY)
      expect(h.left(work)).toEqual(GONE)
    },
  )
})

/** What the session of the work is told, once, of something in its worktree. */
const saysOf = ({ sessionId }: Work, place: string) => [
  sessionId,
  expect.objectContaining({ description: expect.stringContaining(place) }),
  { once: true },
]

describe.each([
  ['one repository', makeProject],
  ['several repositories', makeProjectOfTwo],
])('work with a repository in a folder that git ignores, in a project of %s', (_name, make) => {
  /** Puts a clone with a commit of its own in the last repository, and tells how to save that. */
  const cloneInto = async (project: ProjectFolder, work: Work) => {
    const name = project.repos.at(-1)!
    const repo = path.join(project.repo, name)
    await appendFile(path.join(repo, '.git', 'info', 'exclude'), '.inside/\n')
    const inside = path.join(work.folder, name, '.inside')
    await mkdir(inside)
    git(inside, 'clone', '-q', repo, 'copy')
    const copy = path.join(inside, 'copy')
    git(copy, 'commit', '-q', '--allow-empty', '-m', 'only here')
    return { copy, save: () => git(copy, 'push', '-q', 'origin', 'HEAD:refs/heads/saved') }
  }
  it('stays as it ends, says once what for, and goes once that is saved', async () => {
    const project = await make()
    const h = await startHost(project)
    const work = await startWork(h, project)
    const { copy, save } = await cloneInto(project, work)
    const says = vi.spyOn(h.sessions, 'addBotNotice')
    await h.end()
    expect(h.left(work)).toEqual(KEPT)
    await h.round(DAY)
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    expect(git(copy, 'log', '-1', '--format=%s')).toBe('only here')
    expect(says.mock.calls).toEqual([saysOf(work, copy)])
    save()
    await h.round(DAY)
    expect(h.left(work)).toEqual(GONE)
  })
})

describe('merged work with a repository in a folder that git ignores', () => {
  it('stays with its card merged, says once what for, and goes once that is saved', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project, toMergeInto('dev'))
    const says = vi.spyOn(h.sessions, 'addBotNotice')
    await appendFile(path.join(project.repo, '.git', 'info', 'exclude'), '.inside/\n')
    const inner = path.join(work.folder, '.inside')
    git(work.folder, 'worktree', 'add', '-q', '-b', 'inner', inner)
    await writeFile(path.join(inner, 'more.txt'), 'only here\n')
    project.mergeInto('dev', work.branch)
    await h.round()
    await h.round(DAY)
    expect(h.left(work)).toEqual(KEPT)
    expect(await readFile(path.join(inner, 'more.txt'), 'utf8')).toBe('only here\n')
    expect(botDeliveryMerged((await h.request(work)).delivery)).toBe(true)
    expect(says.mock.calls).toEqual([saysOf(work, inner)])
    git(inner, 'add', '.')
    git(inner, 'commit', '-q', '-m', 'saved')
    await h.round()
    expect(h.left(work)).toEqual(GONE)
    expect(git(project.repo, 'show', 'inner:more.txt')).toBe('only here')
  })
})

describe('finished work whose worktree is gone', () => {
  it('is archived in the first round after a start', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await cleanedWork(before, project)
    const h = await startHost(project, { clock: await before.stop() })
    expect(h.left(work)).toEqual(CLEANED)
    await h.round()
    expect(h.left(work)).toEqual(GONE)
    expect((await h.request(work)).archivedAt).not.toBeNull()
  })

  it('is archived soon after a start, ahead of the first round', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await cleanedWork(before, project)
    const h = await startHost(project, { clock: await before.stop(), firstLookMs: 1 })
    await h.waitForSummary(work.sessionId, (summary) => summary.archivedAt !== null)
    await h.quiet()
    expect(h.left(work)).toEqual(GONE)
  })

  it('is archived when the user removed the worktree of a change long merged', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await deliveredWork(h, project)
    await h.round(10 * DAY)
    expect(h.left(work)).toEqual(KEPT)
    const state = await h.sessions.inspectWorktree(work.sessionId)
    await h.sessions.removeWorktree(work.sessionId, 'keep', state)
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it.each(IN_USE)('stays while its session %s', async (_name, use) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await cleanedWork(h, project)
    use(h, work, true)
    await h.round()
    await h.round(DAY)
    expect(h.left(work)).toEqual(CLEANED)
    use(h, work, false)
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it.each(IN_USE)(
    'stays while its session %s, once its worktree was removed',
    async (_name, use) => {
      const project = await makeProject()
      const h = await startHost(project)
      const work = await deliveredWork(h, project)
      const state = await h.sessions.inspectWorktree(work.sessionId)
      await h.sessions.removeWorktree(work.sessionId, 'keep', state)
      use(h, work, true)
      await h.round()
      await h.round(DAY)
      expect(h.left(work)).toEqual(CLEANED)
      expect((await h.request(work)).delivery?.cleanedAt).toBeDefined()
      use(h, work, false)
      await h.round()
      expect(h.left(work)).toEqual(GONE)
    },
  )

  it('is archived although a window keeps it loaded, since the user looked at it', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await cleanedWork(h, project)
    h.sessions.watch(work.sessionId, 'port')
    h.sessions.show([work.sessionId], 'port', true)
    h.sessions.show([], 'port', true)
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it.each<[string, (h: Host, work: Work) => void, (h: Host) => void]>([
    [
      'is hidden or minimized',
      ({ sessions }, { sessionId }) => {
        sessions.show([sessionId], 'port', true)
        sessions.show([], 'port', false)
      },
      ({ sessions }) => sessions.portClosed('port'),
    ],
    [
      'has loaded it but shows nothing yet',
      ({ sessions }, { sessionId }) => sessions.watch(sessionId, 'port'),
      ({ sessions }) => sessions.show([], 'port', true),
    ],
  ])('stays while a window that has it open %s', async (_name, open, leave) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await cleanedWork(h, project)
    open(h, work)
    await h.round()
    await h.round(DAY)
    expect(h.left(work)).toEqual(CLEANED)
    leave(h)
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it('stays while a message waits in it that a restart kept from being sent', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await cleanedWork(before, project)
    const clock = await before.stop()
    await changeSaved(project, 'sessions.json', ({ sessions }) => {
      const content = [{ type: 'text', text: 'and this?' }]
      sessions.find((item) => item.id === work.sessionId)!.queue = [{ id: 'q', at: clock, content }]
    })
    const h = await startHost(project, { clock })
    await h.round()
    await h.round(DAY)
    expect(h.left(work)).toEqual(CLEANED)
  })

  it('stays while a session under it, which would go along, holds a draft', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await cleanedWork(before, project)
    const clock = await before.stop()
    await changeSaved(project, 'sessions.json', ({ sessions }) => {
      const own = sessions.find((item) => item.id === work.sessionId)!
      const plain = { origin: 'user', worktree: undefined, bot: undefined }
      sessions.push({ ...own, ...plain, id: 'under', parentId: work.sessionId })
    })
    const h = await startHost(project, { clock })
    h.sessions.noteDrafts(['under'], null)
    await h.round()
    expect(h.left(work)).toEqual(CLEANED)
    h.sessions.noteDrafts([], null)
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it.each(['this', 'an older'])(
    'stays once the user took it back from the archive in %s version',
    async (version) => {
      const project = await makeProject()
      const before = await startHost(project)
      const work = await cleanedWork(before, project)
      await before.round()
      expect(before.left(work)).toEqual(GONE)
      before.pass(HOUR)
      await before.sessions.unarchive(work.sessionId)
      await before.bots.unarchiveRequests([work.id])
      const clock = await before.stop()
      await changeSaved(project, 'bots-requests.json', ({ requests }) => {
        const saved = requests.find((item) => item.id === work.id)!
        expect(saved.restoredAt).toBe(clock)
        // Only the record of the session told of it.
        if (version === 'an older') delete saved.restoredAt
      })
      const h = await startHost(project, { clock })
      await h.round()
      await h.round(2 * DAY)
      expect(h.left(work)).toEqual(CLEANED)
    },
  )

  it('stays once the user put it back in the Tasks panel, until it is gone on with', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await cleanedWork(before, project)
    before.pass(HOUR)
    // Clearing it from there leaves its session where it is.
    await before.bots.archiveRequests([work.id])
    await before.bots.unarchiveRequests([work.id])
    await before.round()
    expect(before.left(work)).toEqual(CLEANED)
    const h = await startHost(project, { clock: await before.stop() })
    await h.round()
    await h.round(2 * DAY)
    expect(h.left(work)).toEqual(CLEANED)
    expect((await h.request(work)).archivedAt).toBeNull()
    await h.say(work)
    await h.end()
    await h.round()
    expect(h.left(work)).toEqual(GONE)
  })

  it("stays when the session is the user's own by now", async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await cleanedWork(h, project)
    h.sessions.detachSession(work.sessionId)
    await h.round()
    expect(h.left(work)).toEqual(CLEANED)
  })

  it.each([
    ['cleaned up', cleanedWork],
    ['delivered', deliveredWork],
  ])('is not taken for gone when the record of it did not read, once %s', async (_name, make) => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await make(before, project)
    const clock = await before.stop()
    await changeSaved(project, 'sessions.json', ({ sessions }) => {
      sessions.find((item) => item.id === work.sessionId)!.worktree = { path: 7 }
    })
    const h = await startHost(project, { clock })
    await h.round()
    await h.round(2 * DAY)
    expect(h.sessions.summary(work.sessionId).archivedAt).toBeNull()
    expect((await h.request(work)).delivery?.cleanedAt).toBeUndefined()
  })

  it.each<BotDeliveryAction>(['discard', 'merge', 'push_pr'])(
    'takes no %s for a change while the record of its worktree does not read',
    async (action) => {
      const project = await makeProject()
      const before = await startHost(project)
      const work = await deliveredWork(before, project, [])
      const clock = await before.stop()
      await changeSaved(project, 'sessions.json', ({ sessions }) => {
        sessions.find((item) => item.id === work.sessionId)!.worktree = { path: 7 }
      })
      const h = await startHost(project, { clock })
      const delivery = structuredClone((await h.request(work)).delivery)
      await expect(h.bots.deliveryAction(work.id, action)).rejects.toMatchObject({
        code: 'conflict',
        message: expect.stringContaining('could not be read'),
      })
      expect((await h.request(work)).delivery).toEqual(delivery)
      expect(h.sessions.summary(work.sessionId).archivedAt).toBeNull()
    },
  )

  it('is not gone when the computer that sent it discards it while its record does not read', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const { work } = await workSentHere(before, project)
    const clock = await before.stop()
    await changeSaved(project, 'sessions.json', ({ sessions }) => {
      sessions.find((item) => item.id === work.sessionId)!.worktree = { path: 7 }
    })
    const h = await startHost(project, { clock })
    const discard = h.sessions.botWorkDelivery(
      work.sessionId,
      { op: 'clean', why: 'discarded' },
      'home',
    )
    expect(await discard).toEqual({ result: 'kept' })
  })

  it('can still be thrown away once its session was deleted', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await deliveredWork(before, project, [])
    const clock = await before.stop()
    await changeSaved(project, 'sessions.json', ({ sessions }) => {
      sessions.splice(
        sessions.findIndex((item) => item.id === work.sessionId),
        1,
      )
    })
    const h = await startHost(project, { clock })
    const { delivery } = await h.bots.deliveryAction(work.id, 'discard')
    expect(delivery).toMatchObject({ choice: 'discard', cleanedAt: h.now() })
  })

  it.each<[string, (work: Work) => Record<string, unknown>]>([
    ['may be anything', () => ({})],
    ['went on in it', ({ sessionId }) => ({ id: 'later', sessionId })],
    ['came out of it', ({ id }) => ({ id: 'under', parentRequestId: id })],
  ])('stays when work that %s did not read, also on the starts after', async (_name, record) => {
    const project = await makeProject()
    const before = await startHost(project)
    const cleaned = await cleanedWork(before, project)
    const held = await heldWork(before, project)
    let clock = await before.stop()
    await changeSaved(project, 'bots-requests.json', ({ requests }) => {
      requests.push(record(cleaned), record(held))
    })
    // The first start leaves it out of the file, so that the second reads all there is.
    for (const start of ['first', 'second']) {
      const h = await startHost(project, { clock })
      await h.round()
      await h.round(2 * DAY)
      expect(h.left(cleaned), start).toEqual(CLEANED)
      expect(h.left(held), start).toEqual(KEPT)
      clock = await h.stop()
    }
  })
})

it('keeps undelivered worktrees while archiving is turned off', async () => {
  const project = await makeProject()
  const h = await startHost(project, { archives: false })
  const delivered = await deliveredWork(h, project)
  const held = await heldWork(h, project)
  let fetches = 0
  h.seen.fetching = () => {
    fetches += 1
  }
  project.mergeInto('dev', delivered.branch)
  await h.round()
  await h.round(DAY)
  await h.round(DAY)
  expect(h.left(delivered)).toEqual(CLEANED)
  expect(h.left(held)).toEqual(KEPT)
  expect(fetches).toBe(1)
  expect((await h.request(delivered)).archivedAt).toBeNull()

  h.settings.archives = true
  await h.round()
  expect(h.left(delivered)).toEqual(GONE)
  expect(h.left(held)).toEqual(GONE)
})

it('keeps undelivered work if archiving is turned off during the sweep', async () => {
  const project = await makeProject()
  const h = await startHost(project, { archives: true })
  const held = await heldWork(h, project)
  let reads = 0
  Object.defineProperty(h.settings, 'archives', {
    configurable: true,
    get: () => ++reads <= 2,
  })

  await h.round(DAY)

  expect(h.left(held)).toEqual(KEPT)
  expect(reads).toBeGreaterThan(2)
})

describe('work on another computer', () => {
  /** Work there that ended with nothing to deliver, while its worktree could not go. */
  async function farWork(h: Host, project: Project): Promise<Work> {
    const botId = await makeBot(h, project)
    const { id, sessionId } = await h.bots.dispatch({
      botId,
      targetHostId: 'far',
      projectPath: '/srv/api',
      title: 'Work',
      prompt: 'Work',
    })
    h.far.clean = 'kept'
    await h.reported(() => {
      h.far.state = { lastTurnEndedAt: h.now(), lastTurnReason: 'end_turn' }
      return h.bots.onRemoteEvent({
        kind: 'session_update',
        hostId: 'far',
        sessionId: sessionId!,
        status: 'ready',
        permissionCount: 0,
        lastTurnEndedAt: h.now(),
        lastTurnReason: 'end_turn',
        ...(h.far.delivery ? { deliveryAt: h.far.delivery.reportedAt } : {}),
      })
    })
    h.far.clean = 'removed'
    h.far.asked.length = 0
    return { botId, id, sessionId: sessionId!, folder: '', branch: 'kettu/far' }
  }

  it('is asked for a day after it ended, by the turn it stopped at, and archived', async () => {
    const project = await makeProject()
    const before = await startHost(project)
    const work = await farWork(before, project)
    const h = await startHost(project, { clock: await before.stop() })
    h.far.state = before.far.state
    await h.round(23 * HOUR)
    expect(h.far.asked).toEqual([])
    await h.round(HOUR)
    const { lastTurnEndedAt } = h.far.state
    expect(h.far.asked).toEqual([`clean after ${lastTurnEndedAt}`, 'archive if unused'])
    expect((await h.request(work)).archivedAt).not.toBeNull()
    await h.round(DAY)
    expect(h.far.asked).toHaveLength(2)
  })

  it('is not asked to clean undelivered work while archiving is turned off', async () => {
    const project = await makeProject()
    const h = await startHost(project, { archives: false })
    const work = await farWork(h, project)

    await h.round(DAY)
    await h.round(DAY)

    expect(h.far.asked).toEqual([])
    expect((await h.request(work)).archivedAt).toBeNull()
  })

  it('is archived only when nobody has it there, also once its change was merged', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    h.far.delivery = {
      ...reportOf(toMergeInto('dev')),
      ...{ base: 'main', added: 1, removed: 0, files: 1, reportedAt: h.now() },
    }
    const work = await farWork(h, project)
    await h.round()
    const { lastTurnEndedAt } = h.far.state
    expect(h.far.asked).toEqual([`clean after ${lastTurnEndedAt}`, 'archive if unused'])
    expect((await h.request(work)).archivedAt).not.toBeNull()
  })

  it('is archived there without a look when the user asks for that', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await farWork(h, project)
    await h.bots.archiveRequest(work.id)
    expect(h.far.asked).toEqual(['archive'])
  })

  it.each<[string, (h: Host, on: boolean) => void]>([
    ['is out of reach', (h, on) => void (h.far.online = !on)],
    ['has it pinned', (h, on) => void (h.far.state.pinnedAt = on ? 1 : null)],
    ['works on it', (h, on) => void (h.far.state.status = on ? 'running' : 'closed')],
    ['waits for an answer', (h, on) => void (h.far.state.permissionCount = on ? 1 : 0)],
  ])('stays while that computer %s', async (_name, use) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await farWork(h, project)
    use(h, true)
    await h.round(DAY)
    await h.round(DAY)
    expect(h.far.asked).toEqual([])
    use(h, false)
    await h.round()
    expect((await h.request(work)).archivedAt).not.toBeNull()
  })

  it.each<[string, string, (h: Host, on: boolean) => void]>([
    ['keeps its worktree', 'clean', (h, on) => void (h.far.clean = on ? 'kept' : 'removed')],
    ['does not archive it', 'archive', (h, on) => void (h.far.archives = !on)],
  ])('is asked for once a day while that computer %s', async (_name, what, refuse) => {
    const project = await makeProject()
    const h = await startHost(project)
    const work = await farWork(h, project)
    refuse(h, true)
    await h.round(DAY)
    await h.round()
    await h.round()
    expect(h.far.asked.filter((asked) => asked.startsWith(what))).toHaveLength(1)
    refuse(h, false)
    await h.round(DAY)
    expect((await h.request(work)).archivedAt).not.toBeNull()
  })
})

describe('work another computer sent here', () => {
  /** Archives it as that computer asks: once its work is long over, or because the user said so. */
  const archive = async (h: Host, { sessionId }: Work, ifUnused: boolean) => {
    await h.sessions.archiveFromTool(sessionId, true, ifUnused)
    return h.sessions.summary(sessionId).archivedAt !== null
  }

  it.each([PINNED, ...HELD_OPEN])(
    'is archived only on request while its session %s',
    async (_name, use) => {
      const project = await makeProject()
      const h = await startHost(project)
      const [asked, left] = [await workSentHere(h, project), await workSentHere(h, project)]
      use(h, asked.work, true)
      await expect(archive(h, asked.work, true)).rejects.toMatchObject({ code: 'conflict' })
      expect(h.sessions.summary(asked.work.sessionId).archivedAt).toBeNull()
      expect(await archive(h, asked.work, false)).toBe(true)
      use(h, left.work, true)
      await expect(archive(h, left.work, true)).rejects.toMatchObject({ code: 'conflict' })
      use(h, left.work, false)
      expect(await archive(h, left.work, true)).toBe(true)
    },
  )

  it('stays once the user took it back from the archive, until it is gone on with', async () => {
    const project = await makeProject()
    const h = await startHost(project)
    const { work } = await workSentHere(h, project)
    h.pass(HOUR)
    expect(await archive(h, work, true)).toBe(true)
    await h.sessions.unarchive(work.sessionId)
    h.pass(2 * DAY)
    await expect(archive(h, work, true)).rejects.toMatchObject({ code: 'conflict' })
    await h.wake(work)
    expect(await archive(h, work, true)).toBe(true)
  })
})
