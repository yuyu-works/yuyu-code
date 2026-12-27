import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, SessionSummary } from '@shared/agent-host'
import type { WorktreeInspection } from '@shared/git'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { ConfigOption, PatchBatch, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentConnection, PromptBlock } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionTools } from '../session-tools'
import { canStop, canTarget } from '../session-tools/status'
import type { SessionToolsDeps } from '../session-tools/types'
import { SessionManager } from '../sessions'
import type { SessionEvents } from './deps'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import { sshCommand } from '../testing/ssh-command'
import type { WorktreeManager } from '../worktrees/manager'

const FULL_ACCESS = 'bypassPermissions'

const modes = (value: string): ConfigOption[] => [
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    value,
    choices: [
      { value: 'plan', name: 'Plan' },
      { value: 'default', name: 'Default' },
      { value: 'acceptEdits', name: 'Accept edits' },
      { value: FULL_ACCESS, name: 'Full access' },
    ],
  },
]

const text = (value: string) => [{ type: 'text' as const, text: value }]

interface SentPrompt {
  acpSessionId: string
  text: string
  end: (stopReason?: StopReason) => void
}

let dir = ''
let repo = ''
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-top-level-'))
  repo = path.join(dir, 'repo')
  await mkdir(repo, { recursive: true })
})

afterEach(async () => {
  const created = managers.splice(0)
  for (const manager of created) manager.shutdown()
  // Turns that end with the test still settle before the index is written.
  await new Promise<void>((resolve) => setImmediate(resolve))
  for (const manager of created) await manager.flush()
  await rm(dir, { recursive: true, force: true })
})

function record(id: string, overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    agentId: 'claude-code',
    acpSessionId: `acp-${id}`,
    projectPath: repo,
    title: id,
    createdAt: 1,
    updatedAt: 2,
    lastViewedAt: 2,
    parentId: null,
    origin: 'user',
    description: null,
    branch: null,
    ...overrides,
  }
}

/** A session manager over the test's folder, so a second one is the app after a restart. */
async function start(options: { records?: SessionRecord[]; topLevel?: boolean } = {}) {
  const prompts: SentPrompt[] = []
  const steers: { acpSessionId: string; text: string }[] = []
  const cancels: string[] = []
  const summaries: SessionSummary[] = []
  const patches: PatchBatch[] = []
  const mode = new Map<string, string>()
  let seq = 0
  const plain = (blocks: readonly PromptBlock[]) =>
    blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
  const opened = (sessionId: string) => ({
    sessionId,
    config: modes(mode.get(sessionId) ?? FULL_ACCESS),
  })
  const connection = {
    isClosed: false,
    register: () => {},
    unregister: () => {},
    newSession: async () => opened(`acp-new-${++seq}`),
    resumeSession: async (acpSessionId: string) => opened(acpSessionId),
    setConfigOption: async (acpSessionId: string, _id: string, value: string) => {
      mode.set(acpSessionId, value)
      return modes(value)
    },
    prompt: (acpSessionId: string, blocks: readonly PromptBlock[]) =>
      new Promise<{ stopReason: StopReason }>((resolve) => {
        prompts.push({
          acpSessionId,
          text: plain(blocks),
          end: (stopReason = 'end_turn') => resolve({ stopReason }),
        })
      }),
    steer: async (acpSessionId: string, blocks: readonly PromptBlock[]) => {
      steers.push({ acpSessionId, text: plain(blocks) })
      return 'injected' as const
    },
    cancel: async (acpSessionId: string) => {
      cancels.push(acpSessionId)
      prompts.findLast((sent) => sent.acpSessionId === acpSessionId)?.end('cancelled')
    },
    closeSession: async () => {},
  } as unknown as AgentConnection
  const runtime = {
    init: {
      capabilities: {
        steering: true,
        stepSteering: true,
        resumeSession: true,
        closeSession: true,
      },
    },
    connection,
  }
  const inspection: WorktreeInspection = {
    exists: true,
    branchExists: true,
    head: 'a'.repeat(40),
    uncommitted: 0,
    unpushed: 0,
    merged: false,
  }
  const file = sessionsFile(dir, () => {})
  if (options.records) {
    file.save({ version: 1, sessions: options.records })
    await file.flush()
  }
  const settings = {
    ...DEFAULT_SETTINGS,
    startedSessions: {
      ...DEFAULT_SETTINGS.startedSessions,
      ...(options.topLevel === undefined ? {} : { topLevel: options.topLevel }),
    },
  } as unknown as HostSettings
  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: () => true,
      name: () => 'Claude Code',
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      offersFullAccess: () => true,
      status: () => ({ capabilities: runtime.init.capabilities, limits: [] }),
      whileOpening: (_agentId: string, started: Promise<unknown>) => started,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      hasContext: () => false,
      refreshLimits: async () => {},
      authRequired: () => {},
      signedIn: () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      find: () => undefined,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    worktrees: {
      settings: () => ({ waitForSetup: false }),
      inspect: async () => inspection,
      stop: () => {},
    } as unknown as WorktreeManager,
    file,
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, {
      get: (_target, name) =>
        name === 'summary'
          ? (summary: SessionSummary) => summaries.push(summary)
          : name === 'patches'
            ? (batch: PatchBatch) => patches.push(batch)
            : () => {},
    }),
    settings: () => settings,
  })
  managers.push(sessions)
  await sessions.load()

  /** The prompt a session's agent got last. */
  const lastPrompt = (id: string): SentPrompt | undefined => {
    const acpSessionId = sessions.sessionInfo(id)?.acpSessionId
    return prompts.findLast((sent) => sent.acpSessionId === acpSessionId)
  }
  /** Sends the user's message and waits until its turn runs. */
  const ask = async (id: string, message: string): Promise<SentPrompt> => {
    await sessions.prompt(id, text(message), undefined, undefined, undefined, 'user')
    await vi.waitFor(() => expect(lastPrompt(id)?.text).toContain(message))
    return lastPrompt(id)!
  }
  /** Starts a session as an agent's start_session does and waits until its turn runs. */
  const startedBy = async (callerId: string, prompt = 'Do a part'): Promise<string> => {
    const id = await sessions.startFromTool(callerId, { prompt, options: {}, report: true })
    await vi.waitFor(() => expect(lastPrompt(id)?.text).toContain(prompt))
    return id
  }
  return {
    sessions,
    prompts,
    steers,
    cancels,
    summaries,
    patches,
    file,
    lastPrompt,
    ask,
    startedBy,
  }
}

type App = Awaited<ReturnType<typeof start>>

/** The app quits and opens again over the same files. */
async function restart(app: App): Promise<App> {
  app.sessions.shutdown()
  await app.sessions.flush()
  managers.splice(managers.indexOf(app.sessions), 1)
  return start()
}

const codeOf = (run: () => void): string | null => {
  try {
    run()
    return null
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

describe('a sub-session shown at the top level', () => {
  it('leaves its parent without a stop and stays there after a restart', async () => {
    const app = await start()
    const { id: caller } = await app.sessions.create({ agentId: 'claude-code', projectPath: repo })
    await app.ask(caller, 'Coordinate')
    const child = await app.startedBy(caller)
    app.sessions.watch(child, 'phone')
    app.summaries.length = 0
    app.patches.length = 0

    app.sessions.setTopLevel(child, true)

    expect(app.summaries.at(-1)).toMatchObject({ id: child, parentId: null, status: 'running' })
    // Phones place an open session by the thread's own parent, so that changes too.
    await vi.waitFor(() =>
      expect(app.patches.flatMap((batch) => batch.patches)).toContainEqual(
        expect.objectContaining({ op: 'session.update', changes: { parentId: null } }),
      ),
    )
    expect(app.sessions.summary(caller).status).toBe('running')
    expect(app.cancels).toEqual([])

    const again = await restart(app)
    expect(again.sessions.summary(child).parentId).toBeNull()
    expect(again.sessions.sessionInfo(child)?.startedBy).toBe(caller)
    // Pinning is for top-level sessions only.
    again.sessions.pin(child, true)
    expect(again.sessions.summary(child).pinnedAt).not.toBeNull()
  })

  it('still reports to the session that started it and takes its messages while both run', async () => {
    const app = await start()
    const { id: caller } = await app.sessions.create({ agentId: 'claude-code', projectPath: repo })
    const coordinating = await app.ask(caller, 'Coordinate')
    const child = await app.startedBy(caller)

    app.sessions.setTopLevel(child, true)

    expect(canTarget(app.sessions.sessionInfo(child)!, caller)).toBe(true)
    await expect(
      app.sessions.sendFromTool(
        child,
        'Check the edge case too',
        { sessionId: caller, title: 'Caller' },
        false,
      ),
    ).resolves.toEqual({ delivered: 'steered' })

    app.lastPrompt(child)!.end()
    await vi.waitFor(() =>
      expect(
        app.steers.filter((sent) => sent.acpSessionId === coordinating.acpSessionId),
      ).toHaveLength(1),
    )
    expect(app.steers.at(-1)!.text).toContain(child)
    coordinating.end()
  })

  it('is not archived, restored or deleted with the parent it left', async () => {
    const app = await start({
      records: [
        record('parent'),
        record('moved', { parentId: 'parent', startedBy: 'parent' }),
        record('kept', { parentId: 'parent', startedBy: 'parent' }),
      ],
    })
    app.sessions.setTopLevel('moved', true)

    await app.sessions.archive('parent')
    expect(app.sessions.sessionInfo('moved')?.archived).toBe(false)
    expect(app.sessions.sessionInfo('kept')?.archived).toBe(true)
    await app.sessions.unarchive('parent')
    expect(app.sessions.summary('moved').parentId).toBeNull()
    expect(app.sessions.summary('kept').parentId).toBe('parent')

    // Archived alone, the parent takes back what it left in the list, not what the user moved out.
    await app.sessions.archive('parent', false)
    expect(app.sessions.summary('kept').parentId).toBeNull()
    await app.sessions.unarchive('parent')
    expect(app.sessions.summary('kept').parentId).toBe('parent')
    expect(app.sessions.summary('moved').parentId).toBeNull()

    await app.sessions.delete('parent')
    expect(app.sessions.has('kept')).toBe(false)
    expect(app.sessions.has('moved')).toBe(true)
  })

  it('keeps the worktree it shares with its former parent in use', async () => {
    const worktree = {
      path: path.join(dir, 'wt'),
      branch: 'yuyu/shared',
      base: 'main',
      baseOid: 'a'.repeat(40),
    }
    await mkdir(worktree.path)
    const app = await start({
      records: [
        record('parent', { worktree: { ...worktree } }),
        record('moved', {
          parentId: 'parent',
          startedBy: 'parent',
          worktree: { ...worktree },
        }),
      ],
    })
    // Under its parent it goes when the parent goes, so it does not hold the worktree.
    expect((await app.sessions.inspectWorktree('parent')).others).toEqual([])

    app.sessions.setTopLevel('moved', true)
    expect((await app.sessions.inspectWorktree('parent')).others).toEqual(['moved'])
    await app.sessions.archive('parent')
    expect((await app.sessions.inspectWorktree('parent')).others).toEqual(['moved'])
    expect(app.sessions.summary('moved').worktree).toMatchObject({ state: 'ready' })
  })

  it('still stops with the session that started it', async () => {
    const app = await start()
    const { id: caller } = await app.sessions.create({ agentId: 'claude-code', projectPath: repo })
    await app.ask(caller, 'Coordinate')
    const child = await app.startedBy(caller)
    app.sessions.setTopLevel(child, true)

    const stopped = await app.sessions.stopFromTool(caller, true)
    expect(stopped.stoppedSessions.map((session) => session.id)).toEqual([child])
    await vi.waitFor(() => expect(app.sessions.summary(child).status).toBe('ready'))
  })
})

describe('what a session moved to the top level may do', () => {
  /** What each check that tells the user's own sessions apart says while the user talks to it. */
  const rights = (app: App, id: string, parent: string) => {
    const { sessions } = app
    const info = sessions.sessionInfo(id)!
    return {
      changesSettings: sessions.directConfigAccess(id),
      skipsConfirmation: sessions.isSessionFullAccess(id),
      ssh: sessions.sshSessionMode(id).mode,
      derived: sessions.isSubOrDerivedSession(id),
      stopsParent: canStop(sessions.sessionInfo(parent)!, id, (other) =>
        sessions.sessionInfo(other),
      ),
      starter: info.startedBy,
    }
  }

  async function family() {
    const app = await start()
    const { sessions } = app
    const { id: parent } = await sessions.create({ agentId: 'claude-code', projectPath: repo })
    await app.ask(parent, 'Coordinate')
    const { id: own } = await sessions.create({ agentId: 'claude-code', projectPath: repo })
    const byAgent = await app.startedBy(parent)
    const status = {
      id: 'claude-code',
      name: 'Claude Code',
      harnessId: 'claude-code',
      harnessName: 'Claude Code',
      state: 'ready',
      hidden: false,
      capabilities: {},
      limits: [],
      error: null,
    } as unknown as AgentStatus
    const { id: delegated } = await sessions.delegate(
      { sessionId: parent, agentId: 'claude-code', content: text('Do another part') },
      [status],
    )
    const { id: byUser } = await sessions.create({
      agentId: 'claude-code',
      projectPath: repo,
      parentId: parent,
    })
    return { app, parent, own, children: { byAgent, delegated, byUser } }
  }

  it('gains nothing by the move, whoever started it, also after a restart', async () => {
    const { app, parent, own, children } = await family()
    await app.ask(own, 'My own session')
    // The checks do tell a session the user started from a sub-session.
    expect(rights(app, own, parent)).toEqual({
      changesSettings: true,
      skipsConfirmation: true,
      ssh: 'full_access',
      derived: false,
      stopsParent: true,
      starter: null,
    })

    const before = new Map<string, ReturnType<typeof rights>>()
    for (const [kind, id] of Object.entries(children)) {
      if (kind === 'byAgent') {
        expect(app.sessions.workOrigin(id)).toBeUndefined()
        await sshCommand(app.sessions)(id, 'lease')
      }
      app.lastPrompt(id)?.end()
      await vi.waitFor(() => expect(app.sessions.summary(id).status).toBe('ready'))
      await app.ask(id, `A message of the user's to ${kind}`)
      before.set(kind, rights(app, id, parent))
      expect(before.get(kind), kind).toMatchObject({
        changesSettings: false,
        skipsConfirmation: false,
        ssh: 'full_access',
        derived: true,
        stopsParent: false,
      })
      const check = sshCommand(app.sessions)
      await check(id, 'run')
      app.sessions.setTopLevel(id, true)
      await check(id, 'run')
      expect(rights(app, id, parent), kind).toEqual(before.get(kind))
    }

    const again = await restart(app)
    await again.ask(parent, 'Go on')
    for (const [kind, id] of Object.entries(children)) {
      await again.ask(id, `Another message to ${kind}`)
      expect(again.sessions.summary(id).parentId, kind).toBeNull()
      expect(rights(again, id, parent), kind).toEqual(before.get(kind))
      await sshCommand(again.sessions)(id, 'run')
    }
  })

  it('rechecks the starter after moving a session', async () => {
    const app = await start()
    const { sessions } = app
    const { id: parent } = await sessions.create({ agentId: 'claude-code', projectPath: repo })
    await app.ask(parent, 'Coordinate')
    const byAgent = await sessions.startFromTool(parent, {
      prompt: 'Check',
      options: {},
      report: false,
      turnOrigin: sessions.workOrigin(parent),
    })
    await vi.waitFor(() => expect(app.lastPrompt(byAgent)).toBeDefined())
    expect(sessions.workOrigin(byAgent)).toBe('continued')
    const check = sshCommand(app.sessions)
    await check(byAgent, 'run')
    app.sessions.setTopLevel(byAgent, true)
    await app.sessions.setConfigOption(parent, 'mode', 'default')
    expect(sessions.sshSessionMode(byAgent)).toMatchObject({ mode: 'ask', tier: 'ask' })
    await check(byAgent, 'lease')
    const again = await restart(app)
    await again.ask(byAgent, 'Check again')
    expect(again.sessions.isSessionFullAccess(byAgent)).toBe(false)
    await sshCommand(again.sessions)(byAgent, 'lease')
  })

  it('needs a local grant at every hop after a restart', async () => {
    const full = { config: { mode: FULL_ACCESS }, workOrigin: 'owner' } as const
    const app = await start({
      records: [
        record('root', full),
        record('middle', { ...full, startedBy: 'root', config: { mode: 'default' } }),
        record('leaf', { ...full, startedBy: 'middle' }),
        record('remote', { ...full, remoteStartedBy: { hostId: 'other', sessionId: 'source' } }),
        record('orphan', { ...full, startedBy: 'missing' }),
        record('loop', { ...full, startedBy: 'loop' }),
      ],
    })
    for (const id of ['leaf', 'remote', 'orphan', 'loop']) {
      await app.ask(id, 'Check')
      expect(app.sessions.sshSessionMode(id).tier, id).toBe('ask')
      await sshCommand(app.sessions)(id, 'lease')
    }
  })

  it('still cannot start sessions under it through its tools', async () => {
    const { app, children } = await family()
    const started = vi.fn(async () => 'never')
    const tools = new SessionTools({
      info: (id: string) => app.sessions.sessionInfo(id),
      isDirectUserTurn: () => true,
      start: started,
    } as unknown as SessionToolsDeps)
    for (const [kind, id] of Object.entries(children)) {
      app.sessions.setTopLevel(id, true)
      const refused = await tools.call({ sessionId: id, project: repo }, 'start_session', {
        prompt: 'Nest one more',
      })
      expect(refused.structuredContent, kind).toMatchObject({ code: 'not_allowed' })
    }
    expect(started).not.toHaveBeenCalled()
  })
})

describe('moving a sub-session to the top level', () => {
  it('only takes sub-sessions of the user, not what belongs to an agent, a workflow or a Bot', async () => {
    const task = { taskId: 't1', stepId: 's1', roundId: 'r1' }
    const app = await start({
      records: [
        record('parent'),
        record('subagent', { parentId: 'parent', origin: 'subagent' }),
        record('step', { parentId: 'parent', origin: 'task', task }),
        record('work', { parentId: 'parent', origin: 'bot_work' }),
        record('bot', { origin: 'bot_work' }),
        record('bot-child', { parentId: 'bot', startedBy: 'bot' }),
        record('orphan', { parentId: 'gone' }),
        record('archived', { parentId: 'parent', archivedAt: 5 }),
      ],
    })
    for (const id of ['subagent', 'step', 'work', 'bot-child', 'orphan', 'archived']) {
      const parentId = app.sessions.summary(id).parentId
      expect(
        codeOf(() => app.sessions.setTopLevel(id, true)),
        id,
      ).toBe('restricted')
      expect(app.sessions.summary(id).parentId, id).toBe(parentId)
    }
    // One at the top level already stays as it is.
    expect(codeOf(() => app.sessions.setTopLevel('parent', true))).toBeNull()
    expect(codeOf(() => app.sessions.setTopLevel('missing', true))).toBe('not_found')
  })

  it('can be undone, which puts the session back under its parent', async () => {
    const app = await start({
      records: [record('parent'), record('child', { parentId: 'parent', startedBy: 'parent' })],
    })
    app.sessions.setTopLevel('child', true)
    app.sessions.pin('child', true)

    app.sessions.setTopLevel('child', false)
    expect(app.sessions.summary('child')).toMatchObject({ parentId: 'parent', pinnedAt: null })
    // It is an ordinary sub-session again: it goes with its parent.
    await app.sessions.archive('parent')
    expect(app.sessions.sessionInfo('child')?.archived).toBe(true)
    // Undoing what never moved changes nothing.
    app.sessions.setTopLevel('parent', false)
    expect(app.sessions.summary('parent').parentId).toBeNull()
  })

  it('stays moved when its parent is archived or gone, or it has sub-sessions by then', async () => {
    const app = await start({
      records: [
        record('parent'),
        record('child', { parentId: 'parent', startedBy: 'parent' }),
        record('other', { parentId: 'parent', startedBy: 'parent' }),
      ],
    })
    app.sessions.setTopLevel('child', true)
    app.sessions.setTopLevel('other', true)

    const { id: nested } = await app.sessions.create({
      agentId: 'claude-code',
      projectPath: repo,
      parentId: 'other',
    })
    expect(app.sessions.summary(nested).parentId).toBe('other')
    expect(codeOf(() => app.sessions.setTopLevel('other', false))).toBe('conflict')

    await app.sessions.archive('parent')
    expect(codeOf(() => app.sessions.setTopLevel('child', false))).toBe('restricted')
    await app.sessions.delete('parent')
    expect(codeOf(() => app.sessions.setTopLevel('child', false))).toBe('not_found')
    expect(app.sessions.summary('child')).toMatchObject({ parentId: null, archivedAt: null })
  })
})

describe('sessions agents start with "Show at top level" on', () => {
  it('start at the top level with the same link to their starter, its worktree and limits', async () => {
    const worktree = {
      path: path.join(dir, 'wt'),
      branch: 'yuyu/shared',
      base: 'main',
      baseOid: 'a'.repeat(40),
    }
    await mkdir(worktree.path)
    const app = await start({ records: [record('caller', { worktree })], topLevel: true })
    const coordinating = await app.ask('caller', 'Coordinate')
    const child = await app.startedBy('caller')
    expect(app.sessions.sessionInfo(child)).toMatchObject({
      parentId: null,
      startedBy: 'caller',
      worktreePath: worktree.path,
    })
    // What the user starts under a session is nested whatever the setting says.
    const { id: byUser } = await app.sessions.create({
      agentId: 'claude-code',
      projectPath: repo,
      parentId: 'caller',
    })
    expect(app.sessions.summary(byUser).parentId).toBe('caller')

    app.lastPrompt(child)!.end()
    await vi.waitFor(() => expect(app.steers.at(-1)?.text).toContain(child))
    coordinating.end()
    await app.ask(child, 'A message of the user')
    expect(app.sessions.directConfigAccess(child)).toBe(false)
    expect(app.sessions.isSessionFullAccess(child)).toBe(false)
  })

  it('stay under a Bot, and under any session while it is off', async () => {
    const on = await start({
      records: [record('bot', { origin: 'bot_work' })],
      topLevel: true,
    })
    const underBot = await on.startedBy('bot')
    expect(on.sessions.summary(underBot).parentId).toBe('bot')
    await restart(on)

    const off = await start()
    const { id: caller } = await off.sessions.create({ agentId: 'claude-code', projectPath: repo })
    const child = await off.startedBy(caller)
    expect(off.sessions.summary(child).parentId).toBe(caller)
  })
})

describe('archiving the finished sub-sessions of a session', () => {
  it('leaves the ones shown at the top level', async () => {
    const lastTurn = { reason: 'completed', endedAt: 3 } as unknown as NonNullable<
      SessionRecord['lastTurn']
    >
    const app = await start({
      records: [
        record('parent'),
        record('moved', { parentId: 'parent', startedBy: 'parent', lastTurn }),
        record('kept', { parentId: 'parent', startedBy: 'parent', lastTurn }),
      ],
    })
    app.sessions.setTopLevel('moved', true)
    const result = await app.sessions.archiveCompletedSubsessions('parent')
    expect(result.archived.map((session) => session.id)).toEqual(['kept'])
    expect(app.sessions.summary('moved').archivedAt).toBeNull()
  })
})
