import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentId, ConfigOption, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentConnection, PromptResult } from '../connection'
import { Diagnostics } from '../diagnostics'
import { HostError } from '../errors'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile, type WorktreeRecord } from '../storage'
import type { WorktreeInspection } from '../worktrees/api'
import type { PrepareState, WorktreeManager } from '../worktrees/manager'
import { BranchNaming, NAME_WAIT_MS } from '../worktrees/naming'
import type { SessionEvents } from './deps'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const BASE_OID = 'a'.repeat(40)

const tempDirs: string[] = []
const managers: SessionManager[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const mgr of managers.splice(0)) {
    mgr.shutdown()
    await mgr.flush()
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeHarness(options?: {
  ensureReady?: () => Promise<void>
  newSession?: (cwd: string) => Promise<void>
  projectsAdd?: () => Promise<void>
  syncExternalConfig?: () => Promise<boolean>
  createWorktree?: () => Promise<WorktreeRecord>
  prepareWorktree?: (
    projectPath: string,
    record: WorktreeRecord,
    onState: (state: PrepareState) => void,
  ) => Promise<PrepareState>
  renameBranch?: (slug: string) => Promise<string | null>
  collectBranchSlug?: () => Promise<string>
  sessionTitles?: boolean
  waitForSetup?: boolean
  now?: () => number
  onEvent?: (name: string) => void
}) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'yuyu-start-step1-')))
  tempDirs.push(dir)
  const repoDir = path.join(dir, 'repo')
  const wtDir = path.join(dir, 'wt-1')
  const scratchRoot = path.join(dir, 'scratch')
  await mkdir(repoDir, { recursive: true })
  await mkdir(scratchRoot, { recursive: true })

  const eventsLog: string[] = []
  const note = (name: string): void => {
    eventsLog.push(name)
    options?.onEvent?.(name)
  }

  let acpSeq = 0
  let scratchSeq = 0
  const acpCwds = new Map<string, string>()
  let modeVal = 'ask'
  const makeConfig = (): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: modeVal,
      choices: [
        { value: 'ask', name: 'Ask' },
        { value: 'auto', name: 'Auto' },
      ],
    },
  ]

  const newSession = vi.fn(async (cwd: string) => {
    note('newSession')
    if (options?.newSession) await options.newSession(cwd)
    const sessionId = `acp-${++acpSeq}`
    acpCwds.set(sessionId, cwd)
    return { sessionId, config: makeConfig() }
  })
  const setConfigOption = vi.fn(async (_sid: string, _id: string, value: string | boolean) => {
    note('setConfigOption')
    if (typeof value === 'string') modeVal = value
    return makeConfig()
  })
  const prompt = vi.fn(async (sessionId: string): Promise<PromptResult> => {
    void sessionId
    note('prompt')
    return { stopReason: 'end_turn' as StopReason, tokens: null, models: [] }
  })
  const collect = vi.fn(async (): Promise<string[]> => {
    note('collectBranchSlug')
    const slug = options?.collectBranchSlug ? await options.collectBranchSlug() : 'fix-login'
    return [JSON.stringify({ '0': slug })]
  })
  const closeSession = vi.fn(async () => {})
  const removeHidden = vi.fn(async () => {})

  const connection: Partial<AgentConnection> = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    hiddenSessions: true,
    systemPromptAppend: true,
    newSession,
    setConfigOption,
    prompt,
    collect,
    removeHidden,
    cancel: async () => {},
    register: () => {},
    unregister: () => {},
    reopen: () => {},
    closeSession,
  }

  const runtime = {
    init: { capabilities: { resumeSession: true, closeSession: true } },
    connection,
  }

  const ensureReady = vi.fn(async () => {
    note('ensureReady')
    if (options?.ensureReady) await options.ensureReady()
    return runtime as never
  })
  const authRequired = vi.fn()

  const defaultWorktree = async (): Promise<WorktreeRecord> => {
    await mkdir(wtDir, { recursive: true })
    return { path: wtDir, branch: 'yuyu/initial-branch', base: 'main', baseOid: BASE_OID }
  }
  const createWorktree = vi.fn(async () => {
    note('worktreeCreate')
    return options?.createWorktree ? options.createWorktree() : defaultWorktree()
  })
  const stopWorktree = vi.fn(() => {
    note('worktreeStop')
  })
  const inspectWorktree = vi.fn(async (): Promise<WorktreeInspection> => ({
    exists: true,
    branchExists: true,
    head: BASE_OID,
    uncommitted: 0,
    unpushed: 0,
    merged: false,
  }))
  const removeWorktree = vi.fn(async () => {
    note('worktreeRemove')
    return { branchDeleted: true }
  })
  const renameBranch = vi.fn(
    async (
      _project: string,
      _record: WorktreeRecord,
      values: { slug: string },
    ): Promise<string | null> => {
      note('renameBranch')
      return options?.renameBranch ? options.renameBranch(values.slug) : `yuyu/${values.slug}`
    },
  )
  const prepareWorktree = vi.fn(
    async (
      projectPath: string,
      record: WorktreeRecord,
      onState: (state: PrepareState) => void,
    ): Promise<PrepareState> => {
      note('prepareWorktree')
      if (options?.prepareWorktree) return options.prepareWorktree(projectPath, record, onState)
      onState({ state: 'ready' })
      return { state: 'ready' }
    },
  )

  const worktrees: Partial<WorktreeManager> = {
    settings: () =>
      ({
        branchTemplate: 'yuyu/{slug}',
        copy: [],
        setup: null,
        waitForSetup: options?.waitForSetup ?? true,
      }) as never,
    create: createWorktree as never,
    prepare: prepareWorktree as never,
    stop: stopWorktree,
    inspect: inspectWorktree as never,
    remove: removeWorktree as never,
    renameBranch: renameBranch as never,
    isIntact: async () => true,
  }

  const projectsAdd = vi.fn(async (p: string) => {
    if (options?.projectsAdd) await options.projectsAdd()
    return { path: p, name: path.basename(p), addedAt: 1, lastOpenedAt: 1 } as never
  })
  const projects: Partial<Projects> = {
    list: () => [],
    resolveDirectory: async (value: string) => value,
    add: projectsAdd,
    find: (p: string) =>
      ({ path: p, name: path.basename(p), addedAt: 1, lastOpenedAt: 1 }) as never,
    findPrimary: (p: string) =>
      ({ path: p, name: path.basename(p), addedAt: 1, lastOpenedAt: 1 }) as never,
  }

  const scratch: Partial<ScratchFolders> = {
    contains: (p: string) => p === scratchRoot || p.startsWith(`${scratchRoot}${path.sep}`),
    create: async () => {
      const folder = path.join(scratchRoot, `s-${++scratchSeq}`)
      await mkdir(folder, { recursive: true })
      return folder
    },
  }

  const agents: Partial<AgentManager> = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'Claude Code',
    restoreConfig: (_agentId: AgentId, config: ConfigOption[]) => config,
    status: () =>
      ({
        id: 'claude-code',
        state: 'ready',
        capabilities: runtime.init.capabilities,
        kettuServer: {},
        limits: [],
      }) as never,
    runtime: () => runtime as never,
    ensureReady,
    authRequired,
    whileOpening: (_id: AgentId, p) => p,
    signedIn: () => {},
    sessionsChanged: () => {},
    runningConfig: () => null,
    syncExternalConfig: options?.syncExternalConfig ?? (async () => false),
    hasStaleConfigOptions: async () => false,
  }

  const events = new Proxy({}, { get: () => () => {} }) as SessionEvents
  const now = options?.now ?? Date.now
  const manager = new SessionManager({
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    threads: null,
    platform: process.platform as never,
    projects: projects as Projects,
    scratch: scratch as ScratchFolders,
    agents: agents as AgentManager,
    events,
    diagnostics: new Diagnostics({ now }),
    worktrees: worktrees as WorktreeManager,
    now,
    portOpen: () => true,
    reportsDir: path.join(dir, 'reports'),
    settings: () =>
      ({
        sessionTitles: options?.sessionTitles ?? false,
        lightModel: { mode: 'small' },
        startModes: {},
        idleSessions: {},
        agents: {},
        git: {},
      }) as never,
    git: () => null,
  })
  await manager.load()
  managers.push(manager)

  return {
    manager,
    dir,
    repoDir,
    wtDir,
    acpCwds,
    agents: agents as AgentManager,
    eventsLog,
    newSession,
    setConfigOption,
    projectsAdd,
    prompt,
    collect,
    ensureReady,
    authRequired,
    createWorktree,
    stopWorktree,
    removeWorktree,
    renameBranch,
  }
}

describe('prepared session adoption with requestId', () => {
  it('adopts a prepared session when desktop params include requestId and deduplicates sequential/concurrent retries', async () => {
    const adoptGate = deferred<void>()
    let blockAdopt = false
    const h = await makeHarness({
      projectsAdd: async () => {
        if (blockAdopt) await adoptGate.promise
      },
    })

    const prep1 = await h.manager.prepare(
      { agentId: 'claude-code', projectPath: h.repoDir },
      'win-1',
    )
    expect(h.newSession).toHaveBeenCalledTimes(1)

    // Block adopt inside openProjectFor to test concurrent retries with the same requestId.
    blockAdopt = true
    const desktopParams = {
      agentId: 'claude-code' as const,
      projectPath: h.repoDir,
      options: { mode: 'auto' },
      prompt: [{ type: 'text' as const, text: 'First message' }],
      language: 'zh-CN',
      preparedId: prep1.id,
      source: 'user' as const,
      requestId: 'req-same-1',
    }
    const first = h.manager.create(desktopParams, 'win-1')
    await vi.waitFor(() => expect(h.projectsAdd).toHaveBeenCalledTimes(1))

    // Concurrent retry arrives while adopt is still in flight.
    const concurrentRetry = h.manager.create(desktopParams, 'win-1')
    adoptGate.resolve()

    const [created, retriedConcurrent] = await Promise.all([first, concurrentRetry])
    expect(created.id).toBe(prep1.id)
    expect(retriedConcurrent.id).toBe(prep1.id)
    expect(h.newSession).toHaveBeenCalledTimes(1)
    expect(h.setConfigOption).toHaveBeenCalledWith('acp-1', 'mode', 'auto')
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))

    // Even if the window prepares a second session, a sequential retry with the same requestId
    // returns the original session and leaves the second prepared session untouched.
    blockAdopt = false
    const prep2 = await h.manager.prepare(
      { agentId: 'claude-code', projectPath: h.repoDir },
      'win-1',
    )
    expect(h.newSession).toHaveBeenCalledTimes(2)
    const retriedSequential = await h.manager.create(
      { ...desktopParams, preparedId: prep2.id },
      'win-1',
    )
    expect(retriedSequential.id).toBe(prep1.id)
    expect(h.manager.list()).toHaveLength(1)
    expect(h.prompt).toHaveBeenCalledTimes(1)

    // Deleting the created session and retrying with the old consumed preparedId opens a fresh
    // session instead of reusing the already-adopted one twice.
    await h.manager.delete(created.id)
    const recreated = await h.manager.create(desktopParams, 'win-1')
    expect(recreated.id).not.toBe(prep1.id)
    expect(h.newSession).toHaveBeenCalledTimes(3)
  })

  it('refuses a stale preparedId from project A when creating a session in project B', async () => {
    const h = await makeHarness()
    const repoB = path.join(h.dir, 'repo-b')
    await mkdir(repoB, { recursive: true })

    const prepA = await h.manager.prepare(
      { agentId: 'claude-code', projectPath: h.repoDir },
      'win-1',
    )
    const created = await h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: repoB,
        preparedId: prepA.id,
        requestId: 'req-project-b',
        prompt: [{ type: 'text', text: 'Work in B only' }],
      },
      'win-1',
    )

    expect(created.id).not.toBe(prepA.id)
    expect(created.projectPath).toBe(repoB)
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
    const promptedAcpId = h.prompt.mock.calls[0]![0]
    expect(h.acpCwds.get(promptedAcpId)).toBe(repoB)
    expect(promptedAcpId).not.toBe(prepA.acpSessionId)

    // Another create in project B still cannot adopt prepA either.
    const secondB = await h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: repoB,
        preparedId: prepA.id,
        requestId: 'req-project-b-2',
        prompt: [{ type: 'text', text: 'Second turn in B' }],
      },
      'win-1',
    )
    expect(secondB.id).not.toBe(prepA.id)
    expect(secondB.projectPath).toBe(repoB)
  })

  it('refuses prepared adoption across no-project and project targets in both directions', async () => {
    const h = await makeHarness()

    // 1. No-project prepared session must not be adopted by a real project create.
    const prepScratch = await h.manager.prepare(
      { agentId: 'claude-code', projectPath: null },
      'win-1',
    )
    const forProject = await h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        preparedId: prepScratch.id,
        requestId: 'req-scratch-to-project',
        prompt: [{ type: 'text', text: 'In project' }],
      },
      'win-1',
    )
    expect(forProject.id).not.toBe(prepScratch.id)
    expect(forProject.scratch).toBe(false)
    expect(forProject.projectPath).toBe(h.repoDir)
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
    expect(h.acpCwds.get(h.prompt.mock.calls[0]![0])).toBe(h.repoDir)

    // 2. Real-project prepared session must not be adopted by a no-project create.
    const prepProject = await h.manager.prepare(
      { agentId: 'claude-code', projectPath: h.repoDir },
      'win-2',
    )
    const forScratch = await h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: null,
        preparedId: prepProject.id,
        requestId: 'req-project-to-scratch',
        prompt: [{ type: 'text', text: 'In scratch' }],
      },
      'win-2',
    )
    expect(forScratch.id).not.toBe(prepProject.id)
    expect(forScratch.scratch).toBe(true)
    expect(forScratch.projectPath).not.toBe(h.repoDir)
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(2))
    expect(h.acpCwds.get(h.prompt.mock.calls[1]![0])).toBe(forScratch.projectPath)
  })

  it('refuses prepared adoption when the target working directory (worktree) differs', async () => {
    const h = await makeHarness()
    const wt2 = path.join(h.dir, 'wt-2')
    await mkdir(wt2, { recursive: true })

    // Create a parent session in wt-1 and prepare a child session in wt-1.
    const parent = await h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        worktree: { base: 'main', branch: 'feat/wt-1' },
      },
      'win-1',
    )
    const prepChild = await h.manager.prepare(
      { agentId: 'claude-code', projectPath: h.repoDir, parentId: parent.id },
      'win-1',
    )
    // Simulate parent moving to a different worktree while the old preparedId is still sent.
    const parentLive = (
      h.manager as unknown as { live: Map<string, { record: { worktree?: WorktreeRecord } }> }
    ).live.get(parent.id)!
    parentLive.record.worktree = {
      path: wt2,
      branch: 'feat/wt-2',
      base: 'main',
      baseOid: BASE_OID,
    }

    const child = await h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        parentId: parent.id,
        preparedId: prepChild.id,
        requestId: 'req-different-worktree',
        prompt: [{ type: 'text', text: 'Run in wt-2' }],
      },
      'win-1',
    )
    expect(child.id).not.toBe(prepChild.id)
    expect(child.worktree?.path).toBe(wt2)
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
    expect(h.acpCwds.get(h.prompt.mock.calls[0]![0])).toBe(wt2)
  })

  it('refuses prepared adoption across different windows (portId)', async () => {
    const h = await makeHarness()

    const prepWin1 = await h.manager.prepare(
      { agentId: 'claude-code', projectPath: h.repoDir },
      'win-1',
    )
    const createdWin2 = await h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        preparedId: prepWin1.id,
        requestId: 'req-other-window',
        prompt: [{ type: 'text', text: 'From window 2' }],
      },
      'win-2',
    )

    expect(createdWin2.id).not.toBe(prepWin1.id)
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
    expect(h.prompt.mock.calls[0]![0]).not.toBe(prepWin1.acpSessionId)

    // Window 1's prepared session was not consumed by window 2.
    expect(h.manager.summary(prepWin1.id).prepared).toBeDefined()
  })

  it('refuses adopting a prepared session once its slot is marked stale', async () => {
    let externalChanged = false
    let blockNextPrepare: ReturnType<typeof deferred<void>> | null = null
    const h = await makeHarness({
      syncExternalConfig: async () => externalChanged,
      newSession: async () => {
        if (blockNextPrepare) await blockNextPrepare.promise
      },
    })

    const prepStale = await h.manager.prepare(
      { agentId: 'claude-code', projectPath: h.repoDir },
      'win-1',
    )

    // Trigger external config change so win-1's slot is marked stale while replacement fails.
    externalChanged = true
    blockNextPrepare = deferred<void>()
    const failingRefresh = h.manager.prepare(
      { agentId: 'claude-code', projectPath: h.repoDir },
      'win-1',
    )
    await vi.waitFor(() => expect(h.newSession).toHaveBeenCalledTimes(2))
    blockNextPrepare.reject(new HostError('agent_unavailable', 'refresh failed'))
    await expect(failingRefresh).rejects.toMatchObject({ code: 'agent_unavailable' })
    externalChanged = false
    blockNextPrepare = null

    const created = await h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        preparedId: prepStale.id,
        requestId: 'req-stale-prepared',
        prompt: [{ type: 'text', text: 'Fresh after stale' }],
      },
      'win-1',
    )

    expect(created.id).not.toBe(prepStale.id)
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
    expect(h.prompt.mock.calls[0]![0]).not.toBe(prepStale.acpSessionId)
  })

  it.each(['ensureReady', 'newSession'] as const)(
    'deduplicates cross-window requestId retries while waiting for sign-in (%s) so the first prompt runs once after sign-in',
    async (stage) => {
      let needAuth = true
      const h = await makeHarness({
        ensureReady:
          stage === 'ensureReady'
            ? async () => {
                if (needAuth) throw new HostError('auth_required', 'Please sign in')
              }
            : undefined,
        newSession:
          stage === 'newSession'
            ? async () => {
                if (needAuth) throw new HostError('auth_required', 'Please sign in')
              }
            : undefined,
      })

      const params = {
        agentId: 'claude-code' as const,
        projectPath: h.repoDir,
        requestId: `req-auth-${stage}`,
        prompt: [{ type: 'text' as const, text: 'Run once after sign-in' }],
      }
      const first = await h.manager.create(params, 'win-1')
      expect(first.status).toBe('auth_required')

      // Retrying the same requestId from another window must return the same live auth_required session.
      const retried = await h.manager.create(params, 'win-2')
      expect(retried.id).toBe(first.id)
      expect(retried.status).toBe('auth_required')
      expect(h.prompt).not.toHaveBeenCalled()

      // Sign-in completes: only one session should retry and run the first prompt once.
      needAuth = false
      h.agents.hooks!.signedIn('claude-code')
      await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(h.manager.summary(first.id).status).toBe('ready'))

      expect(h.manager.list()).toHaveLength(1)
      expect(h.manager.list()[0]!.id).toBe(first.id)
      expect(h.prompt).toHaveBeenCalledTimes(1)
    },
  )
})

describe('parallel ensureReady and worktree creation', () => {
  it('starts ensureReady before createWorktree finishes', async () => {
    const wtGate = deferred<WorktreeRecord>()
    const readyGate = deferred<void>()
    const h = await makeHarness({
      createWorktree: () => wtGate.promise,
      ensureReady: () => readyGate.promise,
    })

    const creating = h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        worktree: { base: 'main', branch: 'feat/parallel' },
        prompt: [{ type: 'text', text: 'Go' }],
      },
      'win-1',
    )

    // ensureReady must already be running while createWorktree is still blocked.
    await vi.waitFor(() => expect(h.ensureReady).toHaveBeenCalledTimes(1))
    expect(h.createWorktree).toHaveBeenCalledTimes(1)

    readyGate.resolve()
    await mkdir(h.wtDir, { recursive: true })
    wtGate.resolve({ path: h.wtDir, branch: 'feat/parallel', base: 'main', baseOid: BASE_OID })

    const created = await creating
    expect(created.worktree?.branch).toBe('feat/parallel')
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
  })

  it('preserves the worktree creation error even when parallel ensureReady fails first', async () => {
    const wtGate = deferred<WorktreeRecord>()
    const readyGate = deferred<void>()
    const h = await makeHarness({
      createWorktree: () => wtGate.promise,
      ensureReady: () => readyGate.promise,
    })

    const creating = h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        worktree: { base: 'main', branch: 'feat/fail-wt' },
        prompt: [{ type: 'text', text: 'Go' }],
      },
      'win-1',
    )

    await vi.waitFor(() => expect(h.ensureReady).toHaveBeenCalledTimes(1))
    readyGate.reject(new HostError('agent_unavailable', 'runtime failed first'))
    // Let the runtime rejection settle before rejecting worktree creation.
    await Promise.resolve()
    wtGate.reject(new HostError('git_error', 'worktree add failed'))

    await expect(creating).rejects.toMatchObject({
      code: 'git_error',
      message: 'worktree add failed',
    })
    expect(h.manager.list()).toHaveLength(0)
    expect(h.newSession).not.toHaveBeenCalled()
  })

  it.each(['before', 'after'] as const)(
    'discards the newly created worktree and branch when ensureReady fails %s createWorktree',
    async (order) => {
      const wtGate = deferred<WorktreeRecord>()
      const readyGate = deferred<void>()
      const h = await makeHarness({
        createWorktree: () => wtGate.promise,
        ensureReady: () => readyGate.promise,
      })

      const creating = h.manager.create(
        {
          agentId: 'claude-code',
          projectPath: h.repoDir,
          worktree: { base: 'main', branch: 'feat/fail-agent' },
          prompt: [{ type: 'text', text: 'Go' }],
        },
        'win-1',
      )

      await vi.waitFor(() => expect(h.ensureReady).toHaveBeenCalledTimes(1))
      await mkdir(h.wtDir, { recursive: true })
      const wt = { path: h.wtDir, branch: 'feat/fail-agent', base: 'main', baseOid: BASE_OID }

      if (order === 'before') {
        readyGate.reject(new HostError('agent_unavailable', 'agent crashed'))
        await Promise.resolve()
        wtGate.resolve(wt)
      } else {
        wtGate.resolve(wt)
        await vi.waitFor(() => expect(h.eventsLog).toContain('prepareWorktree'))
        readyGate.reject(new HostError('agent_unavailable', 'agent crashed'))
      }

      await expect(creating).rejects.toMatchObject({
        code: 'agent_unavailable',
        message: 'agent crashed',
      })
      expect(h.stopWorktree).toHaveBeenCalledWith(h.wtDir)
      await vi.waitFor(() => expect(h.removeWorktree).toHaveBeenCalledTimes(1))
      expect(h.removeWorktree).toHaveBeenCalledWith(
        h.repoDir,
        wt,
        expect.objectContaining({ branch: 'delete' }),
      )
      expect(h.manager.list()).toHaveLength(0)
    },
  )

  it('keeps official auth_required waiting for sign-in while discarding worktree on third-party provider auth_required', async () => {
    // 1. Official agent auth_required preserves existing sign-in recovery flow.
    const official = await makeHarness({
      ensureReady: async () => {
        throw new HostError('auth_required', 'Please sign in')
      },
    })
    const waiting = await official.manager.create(
      {
        agentId: 'claude-code',
        projectPath: official.repoDir,
        worktree: { base: 'main', branch: 'feat/auth-official' },
        prompt: [{ type: 'text', text: 'Go' }],
      },
      'win-1',
    )
    expect(waiting.status).toBe('auth_required')
    expect(official.authRequired).toHaveBeenCalledTimes(1)
    expect(official.removeWorktree).not.toHaveBeenCalled()

    // 2. Third-party provider auth_required does not enter official sign-in recovery: discard worktree and reject.
    const custom = await makeHarness({
      ensureReady: async () => {
        throw new HostError('auth_required', 'Invalid provider key')
      },
    })
    await expect(
      custom.manager.create(
        {
          agentId: 'claude-code',
          projectPath: custom.repoDir,
          provider: { providerId: 'custom-prov', model: 'm1' },
          worktree: { base: 'main', branch: 'feat/auth-provider' },
          prompt: [{ type: 'text', text: 'Go' }],
        },
        'win-1',
      ),
    ).rejects.toMatchObject({ code: 'auth_required', message: 'Invalid provider key' })
    expect(custom.authRequired).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(custom.removeWorktree).toHaveBeenCalledTimes(1))
    expect(custom.manager.list()).toHaveLength(0)
  })

  it('cancels startup and discards the worktree if the session is deleted while prefetched ensureReady is still pending', async () => {
    const readyGate = deferred<void>()
    const h = await makeHarness({
      ensureReady: () => readyGate.promise,
    })

    const creating = h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        worktree: { base: 'main', branch: 'feat/cancel-start' },
        prompt: [{ type: 'text', text: 'Go' }],
      },
      'win-1',
    )

    await vi.waitFor(() => expect(h.manager.list()).toHaveLength(1))
    const startingId = h.manager.list()[0]!.id
    await h.manager.delete(startingId)
    readyGate.resolve()

    await expect(creating).rejects.toMatchObject({ code: 'not_found' })
    expect(h.newSession).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(h.removeWorktree).toHaveBeenCalledTimes(1))
  })

  it('re-acquires the runtime if the prefetched connection closed during worktree creation', async () => {
    const wtGate = deferred<WorktreeRecord>()
    const h = await makeHarness({
      createWorktree: () => wtGate.promise,
    })
    const staleConnection = {
      isClosed: true,
      closed: Promise.resolve(),
      newSession: vi.fn(),
    }
    const freshRuntime = await h.ensureReady()
    h.ensureReady.mockClear()
    h.ensureReady
      .mockResolvedValueOnce({ init: { capabilities: {} }, connection: staleConnection } as never)
      .mockResolvedValueOnce(freshRuntime)

    const creating = h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        worktree: { base: 'main', branch: 'feat/stale-prefetch' },
        prompt: [{ type: 'text', text: 'Go' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.ensureReady).toHaveBeenCalledTimes(1))
    await mkdir(h.wtDir, { recursive: true })
    wtGate.resolve({
      path: h.wtDir,
      branch: 'feat/stale-prefetch',
      base: 'main',
      baseOid: BASE_OID,
    })

    const created = await creating
    expect(created.worktree?.branch).toBe('feat/stale-prefetch')
    expect(h.ensureReady).toHaveBeenCalledTimes(2)
    expect(staleConnection.newSession).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
  })
})

describe('BranchNaming budget from start and parallel branch naming', () => {
  it('caps settle wait to the remaining portion of NAME_WAIT_MS from construction', async () => {
    vi.useFakeTimers()
    let clock = 10_000
    const slug = deferred<string | null>()
    const naming = new BranchNaming(slug.promise, () => clock)

    // 2000ms elapse during worktree creation before settle() is called.
    clock += 2_000
    const apply = vi.fn(async () => {})
    let settled = false
    const waiting = naming.settle(apply, NAME_WAIT_MS).then(() => {
      settled = true
    })

    await vi.advanceTimersByTimeAsync(999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await waiting
    expect(settled).toBe(true)
    expect(apply).not.toHaveBeenCalled()

    // A slug arriving after the timeout is never applied.
    slug.resolve('too-late')
    await Promise.resolve()
    expect(apply).not.toHaveBeenCalled()
  })

  it('applies a slug that resolved before settle even when more than NAME_WAIT_MS has passed', async () => {
    let clock = 10_000
    const naming = new BranchNaming(Promise.resolve('ready-early'), () => clock)
    clock += NAME_WAIT_MS + 1_500

    const apply = vi.fn(async () => {})
    await naming.settle(apply, NAME_WAIT_MS)
    expect(apply).toHaveBeenCalledWith('ready-early')
  })

  it('does not wait when NAME_WAIT_MS has already elapsed and slug is still pending, and honors drop()', async () => {
    let clock = 10_000
    const pendingSlug = deferred<string | null>()
    const expired = new BranchNaming(pendingSlug.promise, () => clock)
    clock += NAME_WAIT_MS + 500
    const applyExpired = vi.fn(async () => {})
    await expired.settle(applyExpired, NAME_WAIT_MS)
    expect(applyExpired).not.toHaveBeenCalled()
    pendingSlug.resolve('late-slug')
    await Promise.resolve()
    expect(applyExpired).not.toHaveBeenCalled()

    const droppedSlug = deferred<string | null>()
    const dropped = new BranchNaming(droppedSlug.promise, () => clock)
    dropped.drop()
    droppedSlug.resolve('dropped-slug')
    const applyDropped = vi.fn(async () => {})
    await dropped.settle(applyDropped, NAME_WAIT_MS)
    expect(applyDropped).not.toHaveBeenCalled()
  })

  it('starts writeBranchSlug in parallel with createWorktree and still renames before sending the first prompt', async () => {
    const wtGate = deferred<WorktreeRecord>()
    const slugGate = deferred<string>()
    const h = await makeHarness({
      sessionTitles: true,
      waitForSetup: true,
      createWorktree: () => wtGate.promise,
      collectBranchSlug: () => slugGate.promise,
    })

    const creating = h.manager.create(
      {
        agentId: 'claude-code',
        projectPath: h.repoDir,
        worktree: { base: 'main' },
        prompt: [{ type: 'text', text: 'Fix login timeout' }],
      },
      'win-1',
    )

    // writeBranchSlug must start before createWorktree finishes.
    await vi.waitFor(() => expect(h.collect).toHaveBeenCalledTimes(1))
    expect(h.createWorktree).toHaveBeenCalledTimes(1)

    await mkdir(h.wtDir, { recursive: true })
    wtGate.resolve({ path: h.wtDir, branch: 'yuyu/initial', base: 'main', baseOid: BASE_OID })

    const created = await creating
    // First prompt stays held until branch rename finishes.
    expect(h.prompt).not.toHaveBeenCalled()
    expect(h.renameBranch).not.toHaveBeenCalled()

    slugGate.resolve('fix-login-timeout')
    await vi.waitFor(() => expect(h.prompt).toHaveBeenCalledTimes(1))
    expect(h.renameBranch).toHaveBeenCalledTimes(1)
    expect(h.eventsLog.indexOf('renameBranch')).toBeLessThan(h.eventsLog.indexOf('prompt'))
    expect(h.manager.summary(created.id).worktree?.branch).toBe('yuyu/fix-login-timeout')
  })

  it('drops in-flight branch naming when createWorktree fails and skips waiting when naming already exceeded 3s', async () => {
    // 1. Worktree creation failure drops the parallel branch naming.
    const wtFailGate = deferred<WorktreeRecord>()
    const failSlugGate = deferred<string>()
    const hFail = await makeHarness({
      sessionTitles: true,
      waitForSetup: true,
      createWorktree: () => wtFailGate.promise,
      collectBranchSlug: () => failSlugGate.promise,
    })
    const failing = hFail.manager.create(
      {
        agentId: 'claude-code',
        projectPath: hFail.repoDir,
        worktree: { base: 'main' },
        prompt: [{ type: 'text', text: 'Fix login timeout' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hFail.collect).toHaveBeenCalledTimes(1))
    wtFailGate.reject(new HostError('git_error', 'cannot create worktree'))
    await expect(failing).rejects.toMatchObject({ code: 'git_error' })
    failSlugGate.resolve('never-applied')
    await Promise.resolve()
    expect(hFail.renameBranch).not.toHaveBeenCalled()

    // 2. When worktree creation already exceeded NAME_WAIT_MS and naming is still pending,
    // the first prompt releases immediately without waiting another 3s and late slugs do not rename.
    let clock = 50_000
    const slowWtGate = deferred<WorktreeRecord>()
    const neverSlug = deferred<string>()
    const hSlow = await makeHarness({
      sessionTitles: true,
      waitForSetup: true,
      now: () => clock,
      createWorktree: () => slowWtGate.promise,
      collectBranchSlug: () => neverSlug.promise,
    })
    const creating = hSlow.manager.create(
      {
        agentId: 'claude-code',
        projectPath: hSlow.repoDir,
        worktree: { base: 'main' },
        prompt: [{ type: 'text', text: 'Slow branch naming' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hSlow.collect).toHaveBeenCalledTimes(1))
    clock += NAME_WAIT_MS + 100
    await mkdir(hSlow.wtDir, { recursive: true })
    slowWtGate.resolve({
      path: hSlow.wtDir,
      branch: 'yuyu/fallback',
      base: 'main',
      baseOid: BASE_OID,
    })

    const created = await creating
    await vi.waitFor(() => expect(hSlow.prompt).toHaveBeenCalledTimes(1))
    expect(hSlow.renameBranch).not.toHaveBeenCalled()
    expect(hSlow.manager.summary(created.id).worktree?.branch).toBe('yuyu/fallback')
    neverSlug.resolve('late-ignored')
    await Promise.resolve()
    expect(hSlow.renameBranch).not.toHaveBeenCalled()
  })
})
