import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentId, ConfigOption, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentConnection, PromptResult } from '../connection'
import { Diagnostics } from '../diagnostics'
import { HostError } from '../errors'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import type { WorktreeManager } from '../worktrees/manager'
import type { SessionEvents } from './deps'

const tempDirs: string[] = []
const managers: SessionManager[] = []

afterEach(async () => {
  for (const mgr of managers.splice(0)) {
    mgr.shutdown()
    await mgr.flush()
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createTimingHarness(delays: {
  worktreeMs?: number
  ensureReadyMs?: number
  newSessionMs?: number
  failWorktree?: boolean
}) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-create-timing-')))
  tempDirs.push(dir)
  const repoDir = path.join(dir, 'secret-repo-name')
  const wtRoot = path.join(dir, 'secret-worktrees')
  await mkdir(repoDir, { recursive: true })
  await mkdir(wtRoot, { recursive: true })

  let clock = 1_000_000
  const advance = (ms: number | undefined): void => {
    if (ms && ms > 0) clock += ms
  }

  const logs: Array<{ level: string; message: string }> = []
  const diagnostics = new Diagnostics(() => clock)
  diagnostics.onLog((entry) => logs.push({ level: entry.level, message: entry.message }))

  const makeConfig = (): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: 'agent',
      choices: [{ value: 'agent', name: 'Agent' }],
    },
  ]

  let acpSeq = 0
  const connection: Partial<AgentConnection> = {
    isClosed: false,
    systemPromptAppend: true,
    newSession: async () => {
      advance(delays.newSessionMs)
      return { sessionId: `acp-${++acpSeq}`, config: makeConfig() }
    },
    setConfigOption: async () => makeConfig(),
    prompt: async (): Promise<PromptResult> => ({
      stopReason: 'end_turn' as StopReason,
      tokens: null,
      models: [],
    }),
    cancel: async () => {},
    register: () => {},
    unregister: () => {},
    reopen: () => {},
    closeSession: async () => {},
  }

  const runtime = {
    init: { capabilities: { resumeSession: true, closeSession: true } },
    connection,
  }

  const secretBranch = 'feat/secret-branch-name'
  const secretWtPath = path.join(wtRoot, 'secret-worktree-folder')

  const worktrees: Partial<WorktreeManager> = {
    settings: () => ({ waitForSetup: false }) as never,
    prepare: async (_project, _record, onState) => {
      onState({ state: 'ready' })
      return { state: 'ready' }
    },
    stop: () => {},
    isIntact: async () => true,
    create: async () => {
      advance(delays.worktreeMs)
      if (delays.failWorktree) {
        throw new HostError('git_error', 'synthetic worktree failure')
      }
      await mkdir(secretWtPath, { recursive: true })
      return {
        path: secretWtPath,
        branch: secretBranch,
        base: 'origin/dev',
        baseOid: 'a'.repeat(40),
      }
    },
  }

  const projects: Partial<Projects> = {
    resolveDirectory: async (value: string) => value,
    add: async () =>
      ({
        path: repoDir,
        name: 'secret-repo-name',
        addedAt: clock,
        lastOpenedAt: clock,
      }) as never,
    find: () =>
      ({
        path: repoDir,
        name: 'secret-repo-name',
        addedAt: clock,
        lastOpenedAt: clock,
      }) as never,
    findPrimary: () =>
      ({
        path: repoDir,
        name: 'secret-repo-name',
        addedAt: clock,
        lastOpenedAt: clock,
      }) as never,
  }

  const scratch: Partial<ScratchFolders> = {
    contains: () => false,
    create: async () => path.join(dir, 'scratch'),
  }

  const agents: Partial<AgentManager> = {
    has: () => true,
    assertEnabled: () => {},
    name: () => 'Codex',
    status: () => ({ id: 'codex', kettuServer: {}, limits: [] }) as never,
    ensureReady: async () => {
      advance(delays.ensureReadyMs)
      return runtime as never
    },
    whileOpening: (_id: AgentId, p) => p,
    signedIn: () => {},
    sessionsChanged: () => {},
    runningConfig: () => null,
    syncExternalConfig: async () => false,
    hasStaleConfigOptions: async () => false,
  }

  const events = new Proxy({}, { get: () => () => {} }) as SessionEvents

  const manager = new SessionManager({
    file: sessionsFile(path.join(dir, 'sessions.json')),
    returned: returnedFile(path.join(dir, 'returned.json')),
    platform: process.platform as never,
    projects: projects as Projects,
    scratch: scratch as ScratchFolders,
    agents: agents as AgentManager,
    events,
    diagnostics,
    worktrees: worktrees as WorktreeManager,
    now: () => clock,
    portOpen: () => true,
    reportsDir: path.join(dir, 'reports'),
    settings: () =>
      ({
        sessionTitles: false,
        startModes: {},
        idleSessions: {},
        agents: {},
        git: {},
      }) as never,
    git: () => null,
  })
  await manager.load()
  managers.push(manager)

  return { manager, repoDir, secretWtPath, secretBranch, logs }
}

describe('slow session create timing diagnostics', () => {
  it('logs per-step ms breakdown without paths, branch names, or repo names when create takes >= 2000ms', async () => {
    const { manager, repoDir, secretWtPath, secretBranch, logs } = await createTimingHarness({
      worktreeMs: 1500,
      ensureReadyMs: 300,
      newSessionMs: 700,
    })

    await manager.create({
      agentId: 'codex',
      projectPath: repoDir,
      worktree: { base: 'origin/dev' },
    })

    const slowLogs = logs.filter((entry) => entry.message.startsWith('Slow session create ('))
    expect(slowLogs).toHaveLength(1)
    const line = slowLogs[0]!.message
    expect(slowLogs[0]!.level).toBe('info')
    expect(line).toContain('total=2500ms')
    expect(line).toContain('worktree=1500ms')
    expect(line).toContain('ensureReady=300ms')
    expect(line).toContain('newSession=700ms')
    expect(line).not.toContain('secret-repo-name')
    expect(line).not.toContain('secret-worktree-folder')
    expect(line).not.toContain(secretBranch)
    expect(line).not.toContain(repoDir)
    expect(line).not.toContain(secretWtPath)
    expect(line).not.toContain('origin/dev')
    expect(line).toMatch(/^Slow session create \([a-zA-Z]+=\d+ms(?:, [a-zA-Z]+=\d+ms)*\)$/)
  })

  it('does not log when create completes under 2000ms', async () => {
    const { manager, repoDir, logs } = await createTimingHarness({
      worktreeMs: 900,
      newSessionMs: 400,
    })

    await manager.create({
      agentId: 'codex',
      projectPath: repoDir,
      worktree: { base: 'origin/dev' },
    })

    expect(logs.filter((entry) => entry.message.startsWith('Slow session create ('))).toHaveLength(
      0,
    )
  })

  it('still logs sanitized per-step timings when a slow create fails', async () => {
    const { manager, repoDir, logs } = await createTimingHarness({
      worktreeMs: 2300,
      failWorktree: true,
    })

    await expect(
      manager.create({
        agentId: 'codex',
        projectPath: repoDir,
        worktree: { base: 'origin/dev' },
      }),
    ).rejects.toThrow('synthetic worktree failure')

    const slowLogs = logs.filter((entry) => entry.message.startsWith('Slow session create ('))
    expect(slowLogs).toHaveLength(1)
    const line = slowLogs[0]!.message
    expect(line).toContain('total=2300ms')
    expect(line).toContain('worktree=2300ms')
    expect(line).toMatch(/^Slow session create \([a-zA-Z]+=\d+ms(?:, [a-zA-Z]+=\d+ms)*\)$/)
  })
})
