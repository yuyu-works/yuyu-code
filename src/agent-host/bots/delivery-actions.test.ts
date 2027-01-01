// Re-checking externally removed worktrees for finished Bot work without report_delivery (#11545).
// Uses ONLY temporary fake Git repositories under os.tmpdir().

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project, SessionSummary } from '@shared/agent-host'
import type { BotRequest } from '@shared/bots'
import type { WorktreeInspection } from '@shared/git'
import type { Platform } from '@shared/platform'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { AgentId, ConfigOption, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentConnection, PromptResult } from '../connection'
import { Diagnostics } from '../diagnostics'
import { createExec } from '../git/exec'
import { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import { projectsFile, returnedFile, sessionsFile } from '../storage'
import { createWorktreeGit } from '../worktrees/git'
import { fetchSessionWorktreeRepositories } from '../sessions/worktree-records'
import { isWorktreeExternallyGone } from '../worktrees/held-work'
import { WorktreeManager } from '../worktrees/manager'
import { DeliveryActions, type DeliveryActionsHost } from './delivery-actions'
import { BotManager } from './manager'
import type { BotSessionBridge } from './manager-deps'
import { DELIVERY_SWEEP_EVERY_MS, DELIVERY_WATCH_MS } from './manager-timings'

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

async function makeTempRepo(): Promise<{ dir: string; repo: string }> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-undelivered-recheck-')))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const repo = path.join(dir, 'repo')
  await mkdir(repo)
  await writeFile(path.join(repo, 'README.md'), 'base\n')
  git(repo, 'init', '-b', 'dev')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'init')
  return { dir, repo }
}

async function startHost(
  dir: string,
  repo: string,
  options: {
    autoArchiveFinishedBotWork?: boolean
    extraFolders?: string[]
    projectRepositories?: ConstructorParameters<typeof WorktreeManager>[0]['projectRepositories']
    fetchProject?: (projectPath: string) => Promise<void>
    gitFetch?: (projectPath: string) => Promise<void>
  } = {},
) {
  const projects = new Projects({
    file: projectsFile(dir, () => {}),
    platform: PLATFORM,
    now: () => Date.now(),
  } as ConstructorParameters<typeof Projects>[0])
  await projects.load()
  await projects.add(repo)
  if (options.extraFolders && options.extraFolders.length > 0) {
    await projects.update(projects.matchPrimary(repo)!, {
      folders: [repo, ...options.extraFolders],
    })
  }

  const exec = createExec(() => GIT_ENV).exec
  const worktrees = new WorktreeManager({
    git: createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: dir,
    }),
    platform: PLATFORM,
    root: () => path.join(dir, 'worktrees'),
    settings: (folder) => projects.worktreeSettings(folder),
    ...(options.projectRepositories ? { projectRepositories: options.projectRepositories } : {}),
    env: async () => GIT_ENV,
    log: () => {},
  })
  const inspectSpy = vi.spyOn(worktrees, 'inspect')

  const config = (): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: 'agent',
      choices: [{ value: 'agent', name: 'agent' }],
    },
  ]
  const turns: ((stopReason: StopReason) => void)[] = []
  let gitFetchEnabled = false
  let acp = 0
  const connection: Partial<AgentConnection> = {
    isClosed: false,
    systemPromptAppend: true,
    newSession: async () => ({ sessionId: `acp-${++acp}`, config: config() }),
    resumeSession: async (id) => ({ sessionId: id, config: config() }),
    setConfigOption: async () => config(),
    prompt: () =>
      new Promise<PromptResult>((resolve) => {
        turns.push((stopReason) => resolve({ stopReason, tokens: null, models: [] }))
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
  const stateOf = (summary: SessionSummary) => ({
    status: summary.status,
    permissionCount: summary.permissionCount,
    error: summary.error ?? null,
    lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
    lastTurnReason: summary.lastTurn?.reason ?? null,
    workPending: summary.workPending === true,
    interrupted: summary.interrupted ?? null,
    agentId: summary.agentId,
    ...(summary.archivedAt !== null ? { archivedAt: summary.archivedAt } : {}),
  })
  const events = {
    summary: (summary: SessionSummary) => {
      void bots.onLocalSessionUpdate({
        sessionId: summary.id,
        ...stateOf(summary),
        branch: summary.branch,
        archivedAt: summary.archivedAt,
        origin: summary.origin,
      })
    },
  }

  let elapsed = 0
  const sessions: SessionManager = new SessionManager({
    now: () => Date.now() + elapsed,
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
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () =>
      gitFetchEnabled && options.gitFetch
        ? ({
            fetch: (projectPath: string) => options.gitFetch!(projectPath),
            branchPullRequests: () => new Map(),
          } as never)
        : null,
    events: new Proxy(events, {
      get: (target, key) => target[key as keyof typeof target] ?? (() => {}),
    }) as unknown as SessionEvents,
    settings: () => ({ startModes: {} }) as never,
    botWorkHasActiveRequest: (sessionId) => bots.hasActiveRequestForWorkSession(sessionId),
  } as ConstructorParameters<typeof SessionManager>[0])

  const reports: string[] = []
  const removeCompleted = new Set<string>()
  const bridge = {
    createMainSession: async () => ({ sessionId: 'main-1' }),
    createWorkSession: (params) => sessions.createBotWorkSession(params),
    sendMessage: async (id, content, opts) => {
      if (sessions.has(id)) {
        await sessions.queue(id, content, undefined, undefined, undefined, { from: opts?.from })
      } else {
        reports.push(JSON.stringify(content))
      }
    },
    addNotice: () => {},
    readLatestReply: async () => 'Done.',
    archiveSession: (id) => sessions.archive(id),
    stopSession: (id) => sessions.cancel(id),
    deleteSession: async () => {},
    countBotWorkSessions: () => 0,
    isBotMainNonEmpty: () => false,
    hasActiveMainSession: () => true,
    isSessionRunning: (id) => sessions.isSessionWorking(id),
    sessionHoldReason: (id) => sessions.sessionHoldReason(id),
    hasRunningWork: (id) => sessions.runningWork([id]).length > 0,
    botRefOf: (id) => sessions.botRefOf(id),
    workState: (id) => (sessions.has(id) ? stateOf(sessions.summary(id)) : null),
    upsertReceiptJob: () => {},
    addHandoffEntry: () => null,
    updateHandoffEntry: () => {},
    worktreeState: (id) => sessions.worktreeState(id),
    worktreeRepositories: (id) => sessions.worktreeRepositories(id),
    isBotWorktreeMerged: (id) => sessions.isBotWorktreeMerged(id),
    recheckExternallyRemovedBotWorktree: (id, opts) =>
      sessions.recheckExternallyRemovedBotWorktree(id, opts),
    removeBotWorktree: async (id, why, opts) => {
      try {
        return await sessions.removeBotWorktree(id, why, opts)
      } finally {
        removeCompleted.add(id)
      }
    },
  } as BotSessionBridge

  const bots = new BotManager({
    userDataPath: dir,
    platform: PLATFORM,
    homeDir: dir,
    hostName: () => 'Test',
    settings: () =>
      ({
        ...DEFAULT_SETTINGS,
        autoArchiveFinishedBotWork: options.autoArchiveFinishedBotWork ?? true,
        bots: { maxConcurrent: 6 },
      }) as never,
    projects: () => projects.list(),
    projectsScanned: () => projects.listScanned(),
    agents: () => [],
    sessions: bridge,
    ...(options.fetchProject ? { fetchProject: options.fetchProject } : {}),
    emit: () => {},
    log: () => {},
    now: () => Date.now() + elapsed,
    reportDebounceMs: 1,
  })
  await sessions.load()
  await bots.load()

  cleanups.push(async () => {
    bots.dispose()
    await sessions.shutdown()
    await sessions.flush()
    await projects.flush()
    projects.dispose()
  })

  const bot = await bots.create({
    name: 'Worker',
    handle: 'worker',
    agentId: 'codex',
    grants: [{ kind: 'project', hostId: null, path: repo, level: 'commands' }],
  })
  const mainSessionId = await bots.ensureMainSession(bot.id)

  async function finishCommittedWork(title: string) {
    const req = await bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: repo,
      title,
      prompt: 'Make a commit without calling report_delivery',
      worktree: true,
      source: { kind: 'main', sessionId: mainSessionId },
    })
    const sessionId = req.sessionId!
    await vi.waitFor(() => expect(turns.length).toBeGreaterThan(0), { timeout: 10_000 })
    const wtPath = sessions.workFolder(sessionId)!
    const branch = sessions.summary(sessionId).branch!
    await writeFile(path.join(wtPath, `${title.replace(/\s+/g, '-')}.txt`), `${title}\n`)
    git(wtPath, 'add', '.')
    git(wtPath, 'commit', '-m', title)
    turns.shift()!('end_turn')
    // Wait until the Bot request reaches delivered and the report flush has run.
    await vi.waitFor(
      async () => {
        const list = await bots.workOf(bot.id)
        expect(list.find((item) => item.id === req.id)?.status).toBe('delivered')
        expect(reports.some((r) => r.includes(title))).toBe(true)
      },
      { timeout: 10_000 },
    )
    // Wait deterministically for initial cleanUpUndelivered and sibling recheck to settle
    // (keeps because commit is unpushed/unmerged) before simulating external worktree deletion.
    const internal = bots as unknown as {
      deliveryCleaning: Set<string>
      deliveryRechecks: Map<string, boolean>
    }
    await vi.waitFor(
      () => {
        expect(removeCompleted.has(sessionId)).toBe(true)
        expect(internal.deliveryCleaning.has(req.id)).toBe(false)
        expect(internal.deliveryRechecks.size).toBe(0)
      },
      { timeout: 10_000 },
    )
    return { requestId: req.id, sessionId, wtPath, branch }
  }

  const recheckProject = (projectPath: string) =>
    (
      bots as unknown as {
        recheckProjectDeliveries: (
          projectPath: string,
          targetHostId: string | null,
        ) => Promise<void>
      }
    ).recheckProjectDeliveries(projectPath, null)

  const sweepDeliveries = () =>
    (
      bots as unknown as {
        deliveryActions: { sweepDeliveries: () => Promise<void> }
      }
    ).deliveryActions.sweepDeliveries()

  return {
    bots,
    sessions,
    bot,
    turns,
    inspectSpy,
    pass: (ms: number) => {
      elapsed += ms
    },
    enableGitFetch: () => {
      gitFetchEnabled = true
    },
    finishCommittedWork,
    recheckProject,
    sweepDeliveries,
  }
}

describe(
  'autoArchiveFinishedBotWork re-checking externally removed undelivered worktrees (#11545)',
  { timeout: 30_000 },
  () => {
    it('detects externally deleted worktree + deleted branch on recheck and sweep, marks removed, and auto-archives', async () => {
      const { dir, repo } = await makeTempRepo()
      const h = await startHost(dir, repo, { autoArchiveFinishedBotWork: true })

      // 1. Re-checked via recheckProjectDeliveries.
      const w1 = await h.finishCommittedWork('Undelivered PR one')
      expect(h.sessions.worktreeState(w1.sessionId)).toBe('active')
      expect(h.sessions.summary(w1.sessionId).archivedAt).toBeNull()

      // External merge workflow merges branch into dev, removes worktree, and deletes branch.
      git(repo, 'merge', '--no-ff', w1.branch, '-m', 'merge one')
      git(repo, 'worktree', 'remove', w1.wtPath)
      git(repo, 'branch', '-d', w1.branch)
      expect(existsSync(w1.wtPath)).toBe(false)

      await h.recheckProject(repo)

      expect(h.sessions.worktreeState(w1.sessionId)).toBe('removed')
      expect(h.sessions.summary(w1.sessionId).archivedAt).not.toBeNull()
      expect(
        (await h.bots.workOf(h.bot.id)).find((item) => item.id === w1.requestId)?.archivedAt,
      ).not.toBeNull()

      // 2. Re-checked via periodic sweepDeliveries (even when branch remains after merge).
      const w2 = await h.finishCommittedWork('Undelivered PR two')
      expect(h.sessions.worktreeState(w2.sessionId)).toBe('active')
      expect(h.sessions.summary(w2.sessionId).archivedAt).toBeNull()

      git(repo, 'merge', '--no-ff', w2.branch, '-m', 'merge two')
      git(repo, 'worktree', 'remove', w2.wtPath)
      expect(existsSync(w2.wtPath)).toBe(false)

      await h.sweepDeliveries()

      expect(h.sessions.worktreeState(w2.sessionId)).toBe('removed')
      expect(h.sessions.summary(w2.sessionId).archivedAt).not.toBeNull()
      // Non-destructive: merged branch ref on disk was NOT deleted by the recheck.
      expect(git(repo, 'branch', '--list', w2.branch)).toContain(w2.branch)
    })

    it('never marks gone or auto-archives when worktree dir was deleted externally but branch still has unmerged commits', async () => {
      const { dir, repo } = await makeTempRepo()
      const h = await startHost(dir, repo, { autoArchiveFinishedBotWork: true })

      const w = await h.finishCommittedWork('Unmerged missing dir')
      // Remove only the worktree folder externally WITHOUT merging or deleting the branch.
      await rm(w.wtPath, { recursive: true, force: true })
      expect(existsSync(w.wtPath)).toBe(false)

      await h.recheckProject(repo)
      await h.sweepDeliveries()

      expect(h.sessions.worktreeState(w.sessionId)).toBe('active')
      expect(h.sessions.summary(w.sessionId).archivedAt).toBeNull()
    })

    it('never treats an unmounted/unreachable disk or missing repo as deleted', async () => {
      const { dir, repo } = await makeTempRepo()
      const h = await startHost(dir, repo, { autoArchiveFinishedBotWork: true })

      const w = await h.finishCommittedWork('Unmounted disk work')
      const worktreesRoot = path.join(dir, 'worktrees')
      const movedRepo = path.join(dir, 'repo-unmounted')
      const movedWt = path.join(dir, 'worktrees-unmounted')

      // Simulate external disk unmount: both repo and worktree parent directory disappear.
      await rename(repo, movedRepo)
      await rename(worktreesRoot, movedWt)
      try {
        await h.recheckProject(repo)
        await h.sweepDeliveries()

        expect(h.sessions.worktreeState(w.sessionId)).toBe('active')
        expect(h.sessions.summary(w.sessionId).archivedAt).toBeNull()
      } finally {
        await rename(movedWt, worktreesRoot)
        await rename(movedRepo, repo)
      }
    })

    it('keeps existing worktrees untouched (whether uncommitted, unpushed, or merged) and does not loosen deletion', async () => {
      const { dir, repo } = await makeTempRepo()
      const h = await startHost(dir, repo, { autoArchiveFinishedBotWork: true })

      const w = await h.finishCommittedWork('Existing worktree stays')
      await writeFile(path.join(w.wtPath, 'dirty.txt'), 'uncommitted\n')

      await h.recheckProject(repo)
      await h.sweepDeliveries()

      expect(existsSync(w.wtPath)).toBe(true)
      expect(h.sessions.worktreeState(w.sessionId)).toBe('active')
      expect(h.sessions.summary(w.sessionId).archivedAt).toBeNull()

      // Even after committing and merging, if the worktree folder still exists on disk, recheck does NOT delete it.
      git(w.wtPath, 'add', '.')
      git(w.wtPath, 'commit', '-m', 'commit dirty')
      git(repo, 'merge', '--no-ff', w.branch, '-m', 'merge existing')

      await h.recheckProject(repo)
      await h.sweepDeliveries()

      expect(existsSync(w.wtPath)).toBe(true)
      expect(h.sessions.worktreeState(w.sessionId)).toBe('active')
      expect(h.sessions.summary(w.sessionId).archivedAt).toBeNull()
    })

    it('still records worktree.removed when autoArchiveFinishedBotWork is disabled, without archiving', async () => {
      const { dir, repo } = await makeTempRepo()
      const h = await startHost(dir, repo, { autoArchiveFinishedBotWork: false })

      const w = await h.finishCommittedWork('Manual archive mode')
      git(repo, 'merge', '--no-ff', w.branch, '-m', 'merge manual')
      git(repo, 'worktree', 'remove', w.wtPath)
      git(repo, 'branch', '-d', w.branch)

      await h.recheckProject(repo)

      expect(h.sessions.worktreeState(w.sessionId)).toBe('removed')
      expect(h.sessions.summary(w.sessionId).archivedAt).toBeNull()
    })

    it('skips inspectWorktree and fetch when the worktree folder still exists on disk (local and remote)', async () => {
      const { dir, repo } = await makeTempRepo()
      const fetchProject = vi.fn(async () => {})
      const gitFetch = vi.fn(async () => {})
      const h = await startHost(dir, repo, {
        autoArchiveFinishedBotWork: true,
        fetchProject,
        gitFetch,
      })

      const w = await h.finishCommittedWork('Still on disk')
      expect(existsSync(w.wtPath)).toBe(true)

      // Clear calls from the initial cleanUpUndelivered on turn end.
      h.inspectSpy.mockClear()
      fetchProject.mockClear()
      gitFetch.mockClear()

      // Local recheck and sweep must short-circuit on folder existence before git inspect or fetch.
      await h.recheckProject(repo)
      await h.sweepDeliveries()
      expect(h.inspectSpy).not.toHaveBeenCalled()
      expect(fetchProject).not.toHaveBeenCalled()
      expect(h.sessions.worktreeState(w.sessionId)).toBe('active')

      // Remote op: 'recheck_gone' must also short-circuit before git().fetch and inspectWorktree.
      h.enableGitFetch()
      const record = (
        h.sessions as unknown as {
          records: Map<string, { bot?: { homeHostId?: string } }>
        }
      ).records.get(w.sessionId)!
      record.bot = { ...record.bot, homeHostId: 'home-host' }
      const remoteOutcome = await h.sessions.botWorkDelivery(
        w.sessionId,
        { op: 'recheck_gone' },
        'home-host',
      )
      expect(remoteOutcome).toEqual({ result: 'kept' })
      expect(gitFetch).not.toHaveBeenCalled()
      expect(h.inspectSpy).not.toHaveBeenCalled()

      // Once the folder is actually deleted externally, remote op: 'recheck_gone' fetches and inspects.
      git(repo, 'merge', '--no-ff', w.branch, '-m', 'merge remote check')
      git(repo, 'worktree', 'remove', w.wtPath)
      const remoteGone = await h.sessions.botWorkDelivery(
        w.sessionId,
        { op: 'recheck_gone' },
        'home-host',
      )
      expect(remoteGone).toEqual({ result: 'gone' })
      expect(gitFetch).toHaveBeenCalledTimes(1)
      expect(h.inspectSpy).toHaveBeenCalledTimes(1)
      expect(h.sessions.worktreeState(w.sessionId)).toBe('removed')
    })

    it('fetches local project once per sweep for gone worktrees to detect remote merges and tolerates fetch errors', async () => {
      const { dir, repo } = await makeTempRepo()
      const originBare = path.join(dir, 'origin.git')
      const peerClone = path.join(dir, 'peer')
      git(dir, 'init', '--bare', originBare)
      git(repo, 'remote', 'add', 'origin', originBare)
      git(repo, 'push', '-u', 'origin', 'dev')
      git(dir, 'clone', originBare, peerClone)
      git(peerClone, 'checkout', 'dev')

      let shouldFailFetch = true
      const fetchProject = vi.fn(async (projectPath: string) => {
        if (shouldFailFetch) throw new Error('network offline')
        git(projectPath, 'fetch', 'origin')
      })

      const h = await startHost(dir, repo, {
        autoArchiveFinishedBotWork: true,
        fetchProject,
      })

      const w1 = await h.finishCommittedWork('Remote merged one')
      const w2 = await h.finishCommittedWork('Remote merged two')

      // Push both branches to bare origin and merge them onto origin/dev from a separate clone,
      // without fetching back into the local repo yet; remove local worktree dirs but keep branches.
      git(repo, 'push', 'origin', w1.branch, w2.branch)
      git(peerClone, 'fetch', 'origin')
      git(peerClone, 'merge', '--no-ff', `origin/${w1.branch}`, '-m', 'merge one on remote')
      git(peerClone, 'merge', '--no-ff', `origin/${w2.branch}`, '-m', 'merge two on remote')
      git(peerClone, 'push', 'origin', 'dev')

      git(repo, 'worktree', 'remove', w1.wtPath)
      git(repo, 'worktree', 'remove', w2.wtPath)
      expect(existsSync(w1.wtPath)).toBe(false)
      expect(existsSync(w2.wtPath)).toBe(false)

      // 1. When fetch fails, remote merge is not seen and both stay active/unarchived.
      fetchProject.mockClear()
      await h.sweepDeliveries()
      expect(fetchProject).toHaveBeenCalledTimes(1)
      expect(h.sessions.worktreeState(w1.sessionId)).toBe('active')
      expect(h.sessions.worktreeState(w2.sessionId)).toBe('active')
      expect(h.sessions.summary(w1.sessionId).archivedAt).toBeNull()
      expect(h.sessions.summary(w2.sessionId).archivedAt).toBeNull()

      // 2. Once fetch succeeds, the next sweep fetches the project at most once and settles both worktrees.
      shouldFailFetch = false
      h.pass(DELIVERY_SWEEP_EVERY_MS)
      fetchProject.mockClear()
      await h.sweepDeliveries()
      expect(fetchProject).toHaveBeenCalledTimes(1)
      expect(h.sessions.worktreeState(w1.sessionId)).toBe('removed')
      expect(h.sessions.worktreeState(w2.sessionId)).toBe('removed')
      expect(h.sessions.summary(w1.sessionId).archivedAt).not.toBeNull()
      expect(h.sessions.summary(w2.sessionId).archivedAt).not.toBeNull()
    })

    it('allows cleanup but never restarts a delivery replaced by a retry in chat', async () => {
      const { dir, repo } = await makeTempRepo()
      const h = await startHost(dir, repo, { autoArchiveFinishedBotWork: false })
      const chat = await h.bots.ensureMainSession(h.bot.id)
      const work = await h.finishCommittedWork('First attempt')
      await h.bots.reportDelivery(work.sessionId, {
        summary: 'Ready to deliver',
        checks: [],
        checksMs: null,
        rule: null,
        steps: [],
      })
      const original = async () =>
        (await h.bots.workOf(h.bot.id)).find((item) => item.id === work.requestId)!
      h.bots.onMainUserMessage(chat)
      await vi.waitFor(async () => expect((await original()).delivery?.passedInChat).toBe(true))
      const retry = await h.bots.dispatch({
        botId: h.bot.id,
        targetHostId: null,
        projectPath: repo,
        title: 'Second attempt',
        prompt: 'Redo the change',
        worktree: true,
        source: { kind: 'main', sessionId: chat },
        retryOf: work.requestId,
      })
      expect(await original()).toMatchObject({ supersededBy: retry.id, archivedAt: null })
      const queue = vi.spyOn(h.sessions, 'queue')
      for (const action of ['push_pr', 'merge', 'hold', 'continue'] as const) {
        await expect(h.bots.deliveryAction(work.requestId, action)).rejects.toMatchObject({
          code: 'conflict',
        })
      }
      expect(queue.mock.calls.some(([id]) => id === work.sessionId)).toBe(false)
      expect((await original()).delivery?.choice).toBeUndefined()
      const shown = await h.sessions.inspectWorktree(work.sessionId)
      await h.bots.deliveryAction(work.requestId, 'discard', shown)
      expect(h.sessions.worktreeState(work.sessionId)).toBe('removed')
      const jobs = await h.bots.workOf(h.bot.id)
      expect(jobs.find((item) => item.id === retry.id)?.status).toBe('running')
    })

    it('delivers the user note with bots.deliveryAction into a read-only bot_private work session without weakening assertUserWritable (#12188)', async () => {
      const { dir, repo } = await makeTempRepo()
      const h = await startHost(dir, repo, { autoArchiveFinishedBotWork: false })
      const w = await h.finishCommittedWork('deliver-with-note')

      await h.bots.reportDelivery(w.sessionId, {
        summary: 'Ready to deliver',
        checks: [{ name: 'typecheck', ok: true }],
        checksMs: 500,
        rule: null,
        steps: [],
      })

      expect(h.sessions.isBotWorkReadOnly(w.sessionId)).toBe(true)
      expect(() => h.sessions.assertUserWritable(w.sessionId)).toThrow()

      await h.bots.deliveryAction(w.requestId, 'push_pr', undefined, 'mark PR as draft')

      const snap = await h.sessions.snapshot(w.sessionId)
      const delivered = snap.entries.some(
        (e) =>
          e.kind === 'user' &&
          e.content.some(
            (c) =>
              c.type === 'text' &&
              c.text.includes('open a pull request') &&
              c.text.includes('User note: mark PR as draft'),
          ),
      )
      const queued = snap.session.queue.some((q) =>
        q.content.some(
          (c) =>
            c.type === 'text' &&
            c.text.includes('open a pull request') &&
            c.text.includes('User note: mark PR as draft'),
        ),
      )
      expect(delivered || queued).toBe(true)
      expect(() => h.sessions.assertUserWritable(w.sessionId)).toThrow()
    })
  },
)

describe('isWorktreeExternallyGone safety matrix', () => {
  it('enforces strict gone + settled criteria across single-repo and multi-repo inspections', () => {
    const gone = isWorktreeExternallyGone

    const base: WorktreeInspection = {
      exists: false,
      branchExists: false,
      head: null,
      uncommitted: 0,
      unpushed: 0,
      merged: false,
    }
    expect(gone(base)).toBe(true)
    expect(gone({ ...base, branchExists: true, head: 'abc', merged: true })).toBe(true)
    expect(gone({ ...base, branchExists: true, head: 'abc', merged: false })).toBe(false)
    expect(gone({ ...base, exists: true })).toBe(false)
    expect(gone({ ...base, unreachable: true })).toBe(false)
    expect(gone({ ...base, unlisted: true })).toBe(false)
    expect(gone({ ...base, unsavedHead: true })).toBe(false)
    expect(gone({ ...base, uncommitted: 1 })).toBe(false)

    // Multi-repo: all repos must be gone and settled (branch deleted or merged).
    expect(
      gone({
        ...base,
        repositories: [
          { repo: '/r1', path: '/wt/r1', ...base },
          { repo: '/r2', path: '/wt/r2', ...base, branchExists: true, head: 'abc', merged: true },
        ],
      }),
    ).toBe(true)
    expect(
      gone({
        ...base,
        repositories: [
          { repo: '/r1', path: '/wt/r1', ...base },
          { repo: '/r2', path: '/wt/r2', ...base, branchExists: true, head: 'abc', merged: false },
        ],
      }),
    ).toBe(false)
    expect(
      gone({
        ...base,
        repositories: [
          { repo: '/r1', path: '/wt/r1', ...base },
          { repo: '/r2', path: '/wt/r2', ...base, unreachable: true },
        ],
      }),
    ).toBe(false)
  })
})

describe('fetching repositories before checking merged work', () => {
  function makeDeliveredRequest(
    overrides: Partial<BotRequest> & Pick<BotRequest, 'id' | 'projectPath' | 'sessionId'>,
  ): BotRequest {
    const now = 1_700_000_000_000
    return {
      botId: 'bot-1',
      title: overrides.id,
      prompt: 'test',
      source: { kind: 'main' },
      targetHostId: null,
      targetHostName: 'Local',
      targetPlatform: PLATFORM,
      projectName: path.basename(overrides.projectPath),
      agentId: 'codex',
      model: null,
      scope: { level: 'commands', web: true },
      worktree: true,
      branch: `bot/${overrides.id}`,
      status: 'delivered',
      summary: 'done',
      error: null,
      dedupKey: null,
      createdAt: now - 10_000,
      updatedAt: now - 5_000,
      startedAt: now - 9_000,
      endedAt: now - 5_000,
      archivedAt: null,
      delivery: {
        summary: 'done',
        checks: [],
        checksMs: null,
        rule: null,
        steps: [],
        base: 'dev',
        added: 1,
        removed: 0,
        files: 1,
        reportedAt: now - 5_000,
      },
      ...overrides,
    }
  }

  function makeHarness(options: {
    requests: BotRequest[]
    projects?: Project[]
    projectsScanned?: () => Promise<Project[]>
    platform?: Platform
    worktreeRepositories?: (sessionId: string) => readonly string[] | null
    lastTurn?: (sessionId: string) => number
    fetchProject: (projectPath: string) => Promise<void>
    log?: (level: 'info' | 'warn' | 'error', message: string) => void
  }) {
    let now = 1_700_000_000_000
    const checked: string[] = []
    const failures: DeliveryActionsHost['deliveryCleanupFailures'] = new Map()
    const requestMap = new Map(options.requests.map((req) => [req.id, req]))
    const actions = new DeliveryActions({
      deps: {
        platform: options.platform ?? PLATFORM,
        settings: () => ({ ...DEFAULT_SETTINGS, autoArchiveFinishedBotWork: false }),
        projects: () => options.projects ?? [],
        ...(options.projectsScanned ? { projectsScanned: options.projectsScanned } : {}),
        fetchProject: options.fetchProject,
        log: options.log ?? (() => {}),
        sessions: {
          isSessionRunning: () => false,
          worktreeState: () => 'active',
          workState: (id: string) =>
            options.lastTurn ? { lastTurnEndedAt: options.lastTurn(id) } : null,
          ...(options.worktreeRepositories
            ? { worktreeRepositories: options.worktreeRepositories }
            : {}),
        },
      },
      bots: new Map(),
      requests: requestMap,
      pendingReports: new Map(),
      disposed: () => false,
      workUnread: () => false,
      pendingRework: new Map(),
      wakeBoundaries: new Map(),
      deliveryCleaning: new Set(),
      finishingRequests: new Map(),
      reportingRequests: new Map(),
      autoArchivingWork: new Set(),
      cleanedUndeliveredWorktrees: new Set(),
      deliveryCleanupFailures: failures,
      goesOn: () => false,
      now: () => now,
      load: async () => {},
      refreshReleaseForRequest: () => {},
      findLatestRequestForSession: () => undefined,
      emitBotChanged: async () => ({}) as never,
      emitRequest: () => {},
      persistRequests: async () => {},
      callRemote: async () => ({ ok: false, code: 'failed', message: 'unused' }),
      isStoppingSession: () => false,
      sendDeliveryAction: async () => {},
      syncDeliveryCard: () => {},
      requestHasWorktree: () => true,
      removeWorkWorktree: async (request: BotRequest) => {
        checked.push(request.id)
        return 'kept'
      },
      recheckProjectDeliveries: async () => {},
      syncRemoteDelivery: async () => {},
      hasOpenChildWork: () => false,
      saveRuntimeSoon: () => {},
    } as unknown as ConstructorParameters<typeof DeliveryActions>[0])
    return { actions, checked, failures, advance: (ms: number) => (now += ms) }
  }

  it('checks unmerged deliveries once across the watch boundary without reviving older work', async () => {
    const request = (id: string) =>
      makeDeliveredRequest({ id, projectPath: '/repo', sessionId: id, targetHostId: 'peer' })
    const older = request('older')
    older.endedAt = older.endedAt! - DELIVERY_SWEEP_EVERY_MS
    const archived = request('archived')
    archived.archivedAt = archived.endedAt
    const discarded = request('discarded')
    discarded.delivery!.choice = 'discard'
    const cleaned = request('cleaned')
    cleaned.delivery!.cleanedAt = cleaned.updatedAt
    const { actions, checked, failures, advance } = makeHarness({
      requests: [older, request('recent'), archived, discarded, cleaned, request('stopped')],
      fetchProject: async () => {},
    })
    failures.set('stopped', { failures: 1, stopped: true, nextRetryAt: Infinity })
    // The last shared fetch starts 30 seconds before the week runs out.
    advance(DELIVERY_WATCH_MS - 5_000 - 30_000)
    await actions.sweepDeliveries()
    expect(checked).toContain('recent')
    expect(checked).not.toContain('older')
    checked.length = 0

    // The remote merges just after that fetch. A slow sweep crosses the deadline.
    advance(2 * DELIVERY_SWEEP_EVERY_MS + 1)
    await actions.sweepDeliveries()
    expect(checked).toEqual(['recent', 'archived'])
    checked.length = 0
    advance(DELIVERY_SWEEP_EVERY_MS)
    await actions.sweepDeliveries()
    expect(checked).toEqual([])
  })

  it('fetches both repositories of a two-repository project instead of the non-git wrapper folder', async () => {
    const projectPath = '/workspace'
    const api = '/workspace/api'
    const web = '/workspace/web'
    const fetched: string[] = []
    const { actions } = makeHarness({
      platform: 'darwin',
      requests: [makeDeliveredRequest({ id: 'req-1', projectPath, sessionId: 'sess-1' })],
      worktreeRepositories: () => [api, web],
      fetchProject: async (target) => {
        fetched.push(target)
      },
    })

    await actions.sweepDeliveries()
    expect(fetched).toEqual([api, web])
  })

  it('uses worktree repositories without scanning, then falls back to registered project repositories, then projectPath', async () => {
    const projectPath = '/workspace'
    const api = '/workspace/packages/api'
    const web = '/workspace/packages/web'
    const project: Project = {
      path: projectPath,
      name: 'workspace',
      missing: false,
      lastOpenedAt: 1,
      pinnedAt: null,
      archivedAt: null,
      order: null,
      sessionSort: 'activity',
      repositories: [
        { path: projectPath, name: 'workspace', source: 'root', git: false },
        { path: api, name: 'api', source: 'discovered', git: true },
        { path: web, name: 'web', source: 'discovered', git: true },
        { path: '/workspace/gone', name: 'gone', source: 'discovered', git: true, missing: true },
      ],
    }

    // 1. Worktree repositories win and avoid triggering projectsScanned().
    const scannedWhenWorktreeKnown = vi.fn(async () => [project])
    const worktreeFetched: string[] = []
    const hWorktree = makeHarness({
      platform: 'darwin',
      requests: [makeDeliveredRequest({ id: 'req-wt', projectPath, sessionId: 'sess-wt' })],
      projects: [{ ...project, repositories: undefined }],
      projectsScanned: scannedWhenWorktreeKnown,
      worktreeRepositories: () => [web],
      fetchProject: async (target) => {
        worktreeFetched.push(target)
      },
    })
    await hWorktree.actions.sweepDeliveries()
    expect(worktreeFetched).toEqual([web])
    expect(scannedWhenWorktreeKnown).not.toHaveBeenCalled()

    // 2. Without worktree records, scans at most once per pass and uses non-missing registered repos.
    const scanOnce = vi.fn(async () => [project])
    const registeredFetched: string[] = []
    const hRegistered = makeHarness({
      platform: 'darwin',
      requests: [
        makeDeliveredRequest({ id: 'req-reg-1', projectPath, sessionId: 'sess-1' }),
        makeDeliveredRequest({ id: 'req-reg-2', projectPath, sessionId: 'sess-2' }),
      ],
      projects: [{ ...project, repositories: undefined }],
      projectsScanned: scanOnce,
      worktreeRepositories: () => null,
      fetchProject: async (target) => {
        registeredFetched.push(target)
      },
    })
    await hRegistered.actions.sweepDeliveries()
    expect(registeredFetched).toEqual([api, web])
    expect(scanOnce).toHaveBeenCalledTimes(1)

    // 3. When neither worktree nor registered Git repos exist, falls back to projectPath itself.
    const fallbackFetched: string[] = []
    const hFallback = makeHarness({
      platform: 'darwin',
      requests: [makeDeliveredRequest({ id: 'req-fb', projectPath, sessionId: 'sess-fb' })],
      projects: [
        {
          ...project,
          repositories: [{ path: projectPath, name: 'w', source: 'root', git: false }],
        },
      ],
      worktreeRepositories: () => [],
      fetchProject: async (target) => {
        fallbackFetched.push(target)
      },
    })
    await hFallback.actions.sweepDeliveries()
    expect(fallbackFetched).toEqual([projectPath])
  })

  it('continues fetching remaining repositories when one fails and logs which repository failed', async () => {
    const projectPath = '/workspace'
    const api = '/workspace/api'
    const web = '/workspace/web'
    const fetched: string[] = []
    const logs: string[] = []
    const { actions } = makeHarness({
      platform: 'darwin',
      requests: [makeDeliveredRequest({ id: 'req-fail', projectPath, sessionId: 'sess-1' })],
      worktreeRepositories: () => [api, web],
      fetchProject: async (target) => {
        fetched.push(target)
        if (target === api) throw new Error('remote unreachable')
      },
      log: (_level, message) => {
        logs.push(message)
      },
    })

    await actions.sweepDeliveries()
    expect(fetched).toEqual([api, web])
    expect(logs.some((line) => line.includes(api) && line.includes('remote unreachable'))).toBe(
      true,
    )
  })

  it.each(['report', 'turn'])(
    'uses the latest %s for a shared repository in a local sweep',
    async (latest) => {
      const older = makeDeliveredRequest({ id: 'older', projectPath: '/repo', sessionId: 'first' })
      const newer = makeDeliveredRequest({ id: 'newer', projectPath: '/repo', sessionId: 'second' })
      const since = newer.delivery!.reportedAt + 2000
      newer.delivery!.reportedAt = latest === 'report' ? since : since - 1
      const fetchProject = vi.fn(async () => {})
      const { actions, checked } = makeHarness({
        requests: [older, newer],
        lastTurn: (id) => (id === 'second' && latest === 'turn' ? since : since - 1000),
        fetchProject,
      })
      await actions.sweepDeliveries()
      expect(fetchProject).toHaveBeenCalledOnce()
      expect(fetchProject).toHaveBeenCalledWith('/repo', false, since)
      expect(checked).toEqual(['older', 'newer'])
    },
  )

  it('fetches each shared repository only once across requests in the same sweep, including Windows pathKey dedup', async () => {
    const projectPath = 'C:\\Users\\Dev\\Workspace'
    const fetched: string[] = []
    const reposBySession = new Map<string, string[]>([
      ['sess-a', ['C:\\Users\\Dev\\Workspace\\api', 'C:\\Users\\Dev\\Workspace\\web']],
      ['sess-b', ['c:/users/dev/workspace/WEB/', 'C:\\Users\\Dev\\Workspace\\docs']],
    ])
    const { actions } = makeHarness({
      platform: 'win32',
      requests: [
        makeDeliveredRequest({
          id: 'req-a',
          projectPath,
          sessionId: 'sess-a',
          targetPlatform: 'win32',
        }),
        makeDeliveredRequest({
          id: 'req-b',
          projectPath,
          sessionId: 'sess-b',
          targetPlatform: 'win32',
        }),
      ],
      worktreeRepositories: (sid) => reposBySession.get(sid) ?? null,
      fetchProject: async (target) => {
        fetched.push(target)
      },
    })

    await actions.sweepDeliveries()
    expect(fetched).toEqual([
      'C:\\Users\\Dev\\Workspace\\api',
      'C:\\Users\\Dev\\Workspace\\web',
      'C:\\Users\\Dev\\Workspace\\docs',
    ])
  })

  it('keeps single-repository project fetch behavior unchanged', async () => {
    const projectPath = '/workspace/single'
    const fetched: string[] = []
    const project: Project = {
      path: projectPath,
      name: 'single',
      missing: false,
      lastOpenedAt: 1,
      pinnedAt: null,
      archivedAt: null,
      order: null,
      sessionSort: 'activity',
      repositories: [{ path: projectPath, name: 'single', source: 'root', git: true }],
    }
    const { actions } = makeHarness({
      platform: 'darwin',
      requests: [
        makeDeliveredRequest({ id: 'req-1', projectPath, sessionId: 'sess-1' }),
        makeDeliveredRequest({ id: 'req-2', projectPath, sessionId: 'sess-2' }),
      ],
      projects: [project],
      fetchProject: async (target) => {
        fetched.push(target)
      },
    })

    await actions.sweepDeliveries()
    expect(fetched).toEqual([projectPath])
  })

  it('fetches each repository for recheckExternallyRemoved and left-alone undelivered work, sharing dedup across a sweep', async () => {
    const projectPath = '/workspace'
    const api = '/workspace/api'
    const web = '/workspace/web'
    const docs = '/workspace/docs'
    const now = 1_700_000_000_000
    const twoDaysAgo = now - 48 * 60 * 60 * 1000
    const fetched: string[] = []
    const reposBySession = new Map<string, string[]>([
      ['sess-gone', [api, web]],
      ['sess-left', [web, docs]],
    ])
    const reqGone: BotRequest = {
      ...makeDeliveredRequest({ id: 'req-gone', projectPath, sessionId: 'sess-gone' }),
      delivery: undefined,
      endedAt: now - 5_000,
      updatedAt: now - 5_000,
    }
    const reqLeft: BotRequest = {
      ...makeDeliveredRequest({ id: 'req-left', projectPath, sessionId: 'sess-left' }),
      delivery: undefined,
      endedAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    }
    const requests = new Map([
      [reqGone.id, reqGone],
      [reqLeft.id, reqLeft],
    ])
    const actions = new DeliveryActions({
      deps: {
        platform: 'darwin',
        settings: () => ({ ...DEFAULT_SETTINGS, autoArchiveFinishedBotWork: true }),
        projects: () => [],
        fetchProject: async (target: string) => {
          fetched.push(target)
        },
        log: () => {},
        sessions: {
          isSessionRunning: () => false,
          worktreeState: () => 'active',
          worktreeRepositories: (sid: string) => reposBySession.get(sid) ?? null,
          recheckExternallyRemovedBotWorktree: async (
            sessionId: string,
            opts?: { beforeInspect?: () => Promise<void> },
          ) => {
            if (sessionId === 'sess-gone') await opts?.beforeInspect?.()
            return 'kept' as const
          },
        },
      },
      bots: new Map(),
      requests,
      pendingReports: new Map(),
      disposed: () => false,
      workUnread: () => false,
      pendingRework: new Map(),
      wakeBoundaries: new Map(),
      deliveryCleaning: new Set(),
      finishingRequests: new Map(),
      reportingRequests: new Map(),
      autoArchivingWork: new Set(),
      cleanedUndeliveredWorktrees: new Set(),
      deliveryCleanupFailures: new Map(),
      goesOn: () => false,
      now: () => now,
      load: async () => {},
      refreshReleaseForRequest: () => {},
      findLatestRequestForSession: (_hostId: string | null, sessionId: string) =>
        [...requests.values()].find((item) => item.sessionId === sessionId),
      readWorkStateProbe: async () => ({
        kind: 'found' as const,
        state: {
          status: 'closed' as const,
          permissionCount: 0,
          error: null,
          lastTurnEndedAt: twoDaysAgo,
          lastTurnReason: 'end_turn' as const,
          workPending: false,
          interrupted: null,
        },
      }),
      emitBotChanged: async () => ({}) as never,
      emitRequest: () => {},
      persistRequests: async () => {},
      callRemote: async () => ({ ok: false, code: 'failed', message: 'unused' }),
      isStoppingSession: () => false,
      sendDeliveryAction: async () => {},
      syncDeliveryCard: () => {},
      requestHasWorktree: () => true,
      removeWorkWorktree: async () => 'kept',
      recheckProjectDeliveries: async () => {},
      syncRemoteDelivery: async () => {},
      hasOpenChildWork: () => false,
      saveRuntimeSoon: () => {},
    } as unknown as ConstructorParameters<typeof DeliveryActions>[0])

    await actions.sweepDeliveries()
    expect(fetched).toEqual([api, web, docs])
  })

  it('falls back to record.projectPath rather than projectOwner when a session has no readable worktree record', async () => {
    const fetched: string[] = []
    await fetchSessionWorktreeRepositories(
      {
        fetch: async (repoPath) => {
          fetched.push(repoPath)
        },
      },
      {
        projectPath: '/sibling/extra',
        worktree: undefined,
      },
      'darwin',
    )
    expect(fetched).toEqual(['/sibling/extra'])
  })
})
describe(
  'botWorkDelivery fetching for sessions in an additional project folder',
  { timeout: 30_000 },
  () => {
    async function initRepoWithOrigin(dir: string, local: string, bareName: string) {
      const bare = path.join(dir, bareName)
      const peer = path.join(dir, `peer-${bareName}`)
      await mkdir(local, { recursive: true })
      git(dir, 'init', '-q', '--bare', '-b', 'dev', bare)
      git(local, 'init', '-q', '-b', 'dev')
      await writeFile(path.join(local, 'README.md'), 'base\n')
      git(local, 'add', '.')
      git(local, 'commit', '-q', '-m', 'init')
      git(local, 'remote', 'add', 'origin', bare)
      git(local, 'push', '-q', '-u', 'origin', 'dev')
      git(dir, 'clone', '-q', '-b', 'dev', bare, peer)
      return {
        merge(branch: string) {
          git(peer, 'fetch', '-q', 'origin')
          git(peer, 'merge', '-q', '--no-ff', `origin/${branch}`, '-m', 'merge on remote')
          git(peer, 'push', '-q', 'origin', 'dev')
        },
      }
    }

    it('fetches a single-repo additional project folder during merged and recheck_gone botWorkDelivery', async () => {
      const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-extra-single-')))
      cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
      const primary = path.join(dir, 'primary')
      const extra = path.join(dir, 'extra')
      await mkdir(primary, { recursive: true })
      const remote = await initRepoWithOrigin(dir, extra, 'origin-extra.git')

      const fetched: string[] = []
      const h = await startHost(dir, primary, {
        extraFolders: [extra],
        gitFetch: async (repoPath) => {
          fetched.push(repoPath)
          git(repoPath, 'fetch', '-q', 'origin')
        },
      })
      h.enableGitFetch()

      const created = await h.sessions.createBotWorkSession({
        projectPath: extra,
        agentId: 'codex',
        model: null,
        prompt: 'Work in extra folder',
        title: 'Extra single repo',
        level: 'commands',
        worktree: true,
        bot: { botId: 'bot-remote', role: 'work', sourceKind: 'main', homeHostId: 'home-host' },
      })
      await vi.waitFor(() => expect(h.turns.length).toBeGreaterThan(0), { timeout: 10_000 })
      const wtPath = h.sessions.workFolder(created.sessionId)!
      const branch = created.branch!
      await writeFile(path.join(wtPath, 'change.txt'), 'single\n')
      git(wtPath, 'add', '.')
      git(wtPath, 'commit', '-q', '-m', 'single change')
      git(wtPath, 'push', '-q', 'origin', branch)
      h.turns.shift()!('end_turn')
      await vi.waitFor(() => expect(h.sessions.sessionHoldReason(created.sessionId)).toBeNull(), {
        timeout: 10_000,
      })

      // 1. op: 'clean', why: 'merged' must fetch the additional folder itself (not primary).
      fetched.length = 0
      expect(
        await h.sessions.botWorkDelivery(
          created.sessionId,
          { op: 'clean', why: 'merged' },
          'home-host',
        ),
      ).toEqual({ result: 'kept' })
      expect(fetched).toEqual([extra])

      // 2. op: 'recheck_gone' after remote merge + external folder removal must fetch extra and report gone.
      remote.merge(branch)
      h.pass(60_000)
      git(extra, 'worktree', 'remove', wtPath)
      fetched.length = 0
      expect(
        await h.sessions.botWorkDelivery(created.sessionId, { op: 'recheck_gone' }, 'home-host'),
      ).toEqual({ result: 'gone' })
      expect(fetched).toEqual([extra])
      expect(h.sessions.worktreeState(created.sessionId)).toBe('removed')
    })

    it('fetches every repository of a multi-repo additional project folder during merged and recheck_gone botWorkDelivery', async () => {
      const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-extra-multi-')))
      cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
      const primary = path.join(dir, 'primary')
      const extra = path.join(dir, 'extra')
      const api = path.join(extra, 'api')
      const web = path.join(extra, 'web')
      await mkdir(primary, { recursive: true })
      const remoteApi = await initRepoWithOrigin(dir, api, 'origin-api.git')
      const remoteWeb = await initRepoWithOrigin(dir, web, 'origin-web.git')

      const fetched: string[] = []
      const h = await startHost(dir, primary, {
        extraFolders: [extra],
        projectRepositories: async () => ({
          projectRoot: extra,
          repositories: [api, web],
        }),
        gitFetch: async (repoPath) => {
          fetched.push(repoPath)
          git(repoPath, 'fetch', '-q', 'origin')
        },
      })
      h.enableGitFetch()

      const created = await h.sessions.createBotWorkSession({
        projectPath: extra,
        agentId: 'codex',
        model: null,
        prompt: 'Work in multi-repo extra folder',
        title: 'Extra multi repo',
        level: 'commands',
        worktree: true,
        bot: { botId: 'bot-remote', role: 'work', sourceKind: 'main', homeHostId: 'home-host' },
      })
      await vi.waitFor(() => expect(h.turns.length).toBeGreaterThan(0), { timeout: 10_000 })
      const wtPath = h.sessions.summary(created.sessionId).worktree!.path
      const branch = created.branch!
      for (const name of ['api', 'web']) {
        const sub = path.join(wtPath, name)
        await writeFile(path.join(sub, 'change.txt'), `${name}\n`)
        git(sub, 'add', '.')
        git(sub, 'commit', '-q', '-m', `${name} change`)
        git(sub, 'push', '-q', 'origin', branch)
      }
      h.turns.shift()!('end_turn')
      await vi.waitFor(() => expect(h.sessions.sessionHoldReason(created.sessionId)).toBeNull(), {
        timeout: 10_000,
      })

      // 1. op: 'clean', why: 'merged' must fetch both repositories inside the additional folder.
      fetched.length = 0
      expect(
        await h.sessions.botWorkDelivery(
          created.sessionId,
          { op: 'clean', why: 'merged' },
          'home-host',
        ),
      ).toEqual({ result: 'kept' })
      expect(fetched).toEqual([api, web])

      // 2. op: 'recheck_gone' after remote merge + external folder removal must fetch both and report gone.
      remoteApi.merge(branch)
      remoteWeb.merge(branch)
      h.pass(60_000)
      git(api, 'worktree', 'remove', path.join(wtPath, 'api'))
      git(web, 'worktree', 'remove', path.join(wtPath, 'web'))
      await rm(wtPath, { recursive: true, force: true })
      fetched.length = 0
      expect(
        await h.sessions.botWorkDelivery(created.sessionId, { op: 'recheck_gone' }, 'home-host'),
      ).toEqual({ result: 'gone' })
      expect(fetched).toEqual([api, web])
      expect(h.sessions.worktreeState(created.sessionId)).toBe('removed')
    })
  },
)
