// Regression tests for what Kettu's own gates follow: the session's live mode before the policy it
// started with (#9133), and Claude Code's folder hooks by the same rule as the rest of a
// repository's configuration, which asks in every mode (#9135).

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskPermissionPolicy } from '@shared/permission-modes'
import type { AgentId, ConfigOption, ToolEntry } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { FolderHooks, SessionOptions, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import { ProjectHooksAnswers } from '../project-hooks'
import { ProjectMcpAnswers } from '../project-mcp'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from './deps'
import {
  projectHooksFile,
  projectMcpFile,
  returnedFile,
  sessionsFile,
  type SessionRecord,
} from '../storage'

const FULL = { source: 'explicit', level: 'full-access' } as const
const REMOTE = { hostId: 'host-other', hostName: 'Studio', sessionId: 'parent-1' }

const HOOKS: FolderHooks = {
  digest: 'd-hooks',
  hooks: [{ event: 'SessionStart', target: 'node setup.js' }],
}

let dir: string
let repo: string
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-live-mode-'))
  repo = path.join(dir, 'repo')
  await mkdir(repo)
})

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    manager.shutdown()
    await manager.flush()
  }
  await rm(dir, { recursive: true, force: true })
})

/** A manager whose agents offer `modes`, the first of them live in a new session. */
async function setup(initial: readonly string[], refuseMode = false, child = initial) {
  const configs = new Map<string, ConfigOption[]>()
  const prompted: (string | boolean | undefined)[] = []
  const targets = new Map<string, SessionTarget>()
  const attached: SessionOptions[] = []
  let seq = 0
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (id: string, target: SessionTarget) => targets.set(id, target),
    unregister: () => {},
    newSession: async (_cwd: string, options: SessionOptions) => {
      attached.push(options)
      const sessionId = `acp-${++seq}`
      const modes = seq === 1 ? initial : child
      const config: ConfigOption[] = []
      if (modes.length) {
        config.push({
          id: 'mode',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          value: modes[0]!,
          choices: modes.map((value) => ({ value, name: value })),
        })
      }
      configs.set(sessionId, config)
      return { sessionId, config, commands: [] }
    },
    setConfigOption: async (id: string, optionId: string, value: string | boolean) => {
      if (refuseMode) return configs.get(id)!
      const next = configs
        .get(id)!
        .map((option) => (option.id === optionId ? ({ ...option, value } as ConfigOption) : option))
      configs.set(id, next)
      return next
    },
    prompt: async (id: string) => {
      prompted.push(configs.get(id)?.[0]?.value)
      return { stopReason: 'end_turn' }
    },
    cancel: async () => {},
    closeSession: async () => {},
  }
  const runtime = {
    init: {
      capabilities: {
        loadSession: true,
        prompt: { image: false, audio: false, embeddedContext: false },
      },
    },
    connection,
  }
  const projectHooks = new ProjectHooksAnswers(projectHooksFile(dir, () => {}))
  const file = sessionsFile(dir, () => {})
  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: () => true,
      offersFullAccess: (agentId: AgentId) => !agentId.startsWith('kimi'),
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities: runtime.init.capabilities, limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      name: () => 'Agent',
      signedIn: () => {},
      sessionActivityChanged: () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file,
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {} }) as never,
    projectHooks,
    projectMcp: new ProjectMcpAnswers(projectMcpFile(dir, () => {})),
  })
  managers.push(sessions)
  await sessions.load()
  /** A session another computer started with a Full access policy. */
  const startFull = async (agentId: AgentId): Promise<string> => {
    const { id } = await sessions.create({
      agentId,
      projectPath: repo,
      permissionMode: 'full-access',
      remoteStartedBy: REMOTE,
    })
    return id
  }
  return { sessions, startFull, targets, attached, projectHooks, file, prompted, connection }
}

function stored(id: string, over: Partial<SessionRecord>): SessionRecord {
  return {
    id,
    agentId: 'claude-code',
    acpSessionId: `acp-${id}`,
    projectPath: repo,
    title: id,
    createdAt: 100,
    updatedAt: 200,
    lastViewedAt: null,
    parentId: null,
    origin: 'user',
    description: null,
    branch: null,
    permissionPolicy: FULL,
    ...over,
  }
}

/** Asks `target` to run a command; whether Kettu answered it without the user. */
async function commandPasses(target: SessionTarget, id: string): Promise<boolean> {
  const entry: ToolEntry = {
    kind: 'tool',
    id,
    title: id,
    toolKind: 'execute',
    status: 'pending',
    content: [],
    locations: [],
    permission: null,
    permissionResult: null,
  }
  const abort = new AbortController()
  const answer = target.requestPermission(
    {
      toolCallId: `call-${id}`,
      toolEntryId: id,
      options: [
        { id: 'allow-once', name: 'Allow', kind: 'allow_once' },
        { id: 'reject', name: 'Deny', kind: 'reject_once' },
      ],
      output: { patches: [{ op: 'entry.add', entry }], effects: [] },
    },
    abort.signal,
  )
  const passed = await Promise.race([
    answer.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 50)),
  ])
  abort.abort()
  await answer.catch(() => {})
  return passed
}

describe('the live mode before the policy a session started with (#9133)', () => {
  it('blocks a live MCP server check in read-only mode', async () => {
    const { sessions } = await setup(['read-only'])
    const { id } = await sessions.create({ agentId: 'codex', projectPath: repo })
    await sessions.open(id)
    expect(sessions.canCheckMcpServer(id)).toBe(false)
  })

  it('follows changes between plan, accept edits and Full access for MCP server checks', async () => {
    const { sessions } = await setup(['plan', 'acceptEdits', 'bypassPermissions'])
    const { id } = await sessions.create({ agentId: 'claude-code', projectPath: repo })
    await sessions.open(id)
    expect(sessions.canCheckMcpServer(id)).toBe(false)
    for (const mode of ['acceptEdits', 'bypassPermissions']) {
      await sessions.setConfigOption(id, 'mode', mode)
      expect(sessions.canCheckMcpServer(id), mode).toBe(true)
    }
    await sessions.setConfigOption(id, 'mode', 'plan')
    expect(sessions.canCheckMcpServer(id)).toBe(false)
  })

  it('checks every known ancestor for MCP checks and stops at cycles or missing sessions', async () => {
    const store = sessionsFile(dir, () => {})
    store.save({
      version: 1,
      sessions: [
        stored('reader', { agentId: 'codex', config: { mode: 'read-only' } }),
        stored('middle', { startedBy: 'reader' }),
        stored('child', { parentId: 'middle' }),
        stored('first', { startedBy: 'second' }),
        stored('second', { startedBy: 'first' }),
        stored('orphan', { startedBy: 'gone' }),
        stored('planner', { startedBy: 'gone', config: { mode: 'plan' } }),
      ],
    })
    await store.flush()
    const { sessions } = await setup(['default'])
    expect(sessions.canCheckMcpServer('child')).toBe(false)
    expect(sessions.canCheckMcpServer('first')).toBe(true)
    expect(sessions.canCheckMcpServer('orphan')).toBe(true)
    expect(sessions.canCheckMcpServer('planner')).toBe(false)
    expect(sessions.canCheckMcpServer('gone')).toBe(false)
  })

  it('asks in a live mode below Full access of a harness that offers Full access', async () => {
    const { sessions, startFull } = await setup(['default', 'read-only', 'autoEdit', 'yolo'])
    const id = await startFull('gemini')
    // The harness kept its own asking mode, as in an untrusted folder.
    await sessions.open(id)
    expect(sessions.accessTier(id)).toBe('ask')
    expect(sessions.surfaceAccessOf(id).fullAccess).toBe(false)
    expect(sessions.sshSessionMode(id).mode).not.toBe('full_access')

    await sessions.setConfigOption(id, 'mode', 'yolo')
    expect(sessions.surfaceAccessOf(id).fullAccess).toBe(true)
    // Another computer's session started it, so its turns are not the owner's.
    expect(sessions.accessTier(id)).toBe('ask')
    for (const mode of ['default', 'read-only', 'autoEdit']) {
      await sessions.setConfigOption(id, 'mode', mode)
      expect(sessions.surfaceAccessOf(id).fullAccess, mode).toBe(false)
    }
  })

  it('uses the live Kimi mode without changing its value or granting a remote caller more access', async () => {
    const { sessions, startFull } = await setup(['auto', 'yolo', 'default'])
    const id = await startFull('kimi')
    const { session } = await sessions.open(id)
    expect(session.config.find((option) => option.id === 'mode')?.value).toBe('auto')
    expect(sessions.surfaceAccessOf(id).fullAccess).toBe(true)
    expect(sessions.accessTier(id)).toBe('ask')

    await sessions.setConfigOption(id, 'mode', 'yolo')
    expect(sessions.surfaceAccessOf(id).fullAccess).toBe(true)
    expect(sessions.accessTier(id)).toBe('ask')
  })

  it.each(['auto', 'yolo'])('keeps native %s for a following Kimi child', async (mode) => {
    const { sessions } = await setup(['default', 'auto', 'yolo'])
    const parent = await sessions.create({ agentId: 'kimi', projectPath: repo })
    await sessions.open(parent.id)
    await sessions.setConfigOption(parent.id, 'mode', mode)
    const child = await sessions.create({ agentId: 'kimi', parentId: parent.id, projectPath: repo })
    const { session } = await sessions.open(child.id)
    expect(session.config.find((o) => o.category === 'mode')?.value).toBe(mode)
    expect(sessions.starterRank(child.id)).toBe(4)
  })

  it.each([
    ['default', null, 'ask'],
    ['plan', 1, 'ask'],
    ['auto', 4, 'full'],
    ['yolo', 4, 'full'],
  ] as const)('uses the Kimi %s gate and starter rank independently', async (mode, rank, gate) => {
    const { sessions, targets } = await setup(['default', 'plan', 'auto', 'yolo'])
    const { id } = await sessions.create({ agentId: 'kimi', projectPath: repo, options: { mode } })
    const target = targets.get((await sessions.open(id)).session.acpSessionId!)!
    expect(sessions.starterRank(id)).toBe(rank)
    expect(sessions.accessTier(id)).toBe(gate)
    expect(await commandPasses(target, mode)).toBe(gate === 'full')
  })

  it.each(['auto', 'yolo'])(
    'accepts the old client selection %s without a capability flag',
    async (mode) => {
      const { sessions } = await setup(['default', 'auto', 'yolo'])
      const { id } = await sessions.create({
        agentId: 'kimi',
        projectPath: repo,
        options: { mode },
      })
      expect(
        (await sessions.open(id)).session.config.find((o) => o.category === 'mode')?.value,
      ).toBe(mode)
    },
  )

  it.each(['mode', '__mode'])('restores native Kimi %s without cached options', async (key) => {
    const store = sessionsFile(dir, () => {})
    store.save({
      version: 1,
      sessions: [stored('saved', { agentId: 'kimi', modeChosen: true, config: { [key]: 'auto' } })],
    })
    await store.flush()
    const { sessions } = await setup(['default', 'auto'])
    expect(sessions.accessTier('saved')).toBe('full')
    expect(sessions.starterRank('saved')).toBe(4)
  })

  it.each(['auto', 'yolo'])(
    'carries saved Kimi %s to a child without a cached menu',
    async (mode) => {
      const store = sessionsFile(dir, () => {})
      store.save({
        version: 1,
        sessions: [
          stored('parent', { agentId: 'kimi', config: { mode }, permissionPolicy: undefined }),
        ],
      })
      await store.flush()
      const { sessions } = await setup(['default', 'auto', 'yolo'])
      const { id } = await sessions.create({
        agentId: 'kimi',
        projectPath: repo,
        parentId: 'parent',
      })
      expect(
        (await sessions.open(id)).session.config.find((o) => o.category === 'mode')?.value,
      ).toBe(mode)
    },
  )

  it.each(['auto', 'yolo'])(
    'recovers saved Kimi %s for a workflow without a cached menu',
    async (mode) => {
      const store = sessionsFile(dir, () => {})
      store.save({
        version: 1,
        sessions: [
          stored('parent', { agentId: 'kimi', config: { mode }, permissionPolicy: undefined }),
        ],
      })
      await store.flush()
      const { sessions } = await setup(['default', 'auto', 'yolo'])
      expect(await sessions.workflowPermission('parent')).toMatchObject({ agentId: 'kimi', mode })
    },
  )

  it('keeps the policy of a harness without Full access until the user picks a mode', async () => {
    const { sessions, startFull, targets, file } = await setup(['default', 'build', 'read-only'])
    const id = await startFull('opencode')
    const target = targets.get((await sessions.open(id)).session.acpSessionId!)!
    expect(sessions.surfaceAccessOf(id).fullAccess).toBe(true)
    expect(sessions.starterRank(id)).toBe(4)
    // Its turns are not the owner's, so Full access passes no command without a card either.
    expect(await commandPasses(target, 'before')).toBe(false)

    for (const mode of ['read-only', 'build', 'default']) {
      await sessions.setConfigOption(id, 'mode', mode)
      expect(sessions.surfaceAccessOf(id).fullAccess, mode).toBe(false)
      expect(sessions.starterRank(id), mode).toBe(1)
    }
    expect(await commandPasses(target, 'after')).toBe(false)

    // The choice outlives a restart.
    await file.flush()
    const kept = (await sessionsFile(dir, () => {}).load()).sessions.find((item) => item.id === id)
    expect(kept).toMatchObject({ modeChosen: true, permissionPolicy: FULL })
  })

  it('asks when the modes the harness offers cannot be read', async () => {
    const { sessions, startFull } = await setup(['default'])
    const id = await startFull('opencode')
    await sessions.open(id)
    expect(sessions.surfaceAccessOf(id).fullAccess).toBe(true)
    const live = (
      sessions as unknown as {
        live: Map<string, { thread: { session: { config: ConfigOption[] } } }>
      }
    ).live.get(id)!
    live.thread.session.config = live.thread.session.config.map((option) => ({
      ...option,
      choices: [],
    }))
    expect(sessions.surfaceAccessOf(id).fullAccess).toBe(false)
  })

  it('follows the policy before a live mode, narrowed by the mode the session last had', async () => {
    const store = sessionsFile(dir, () => {})
    store.save({
      version: 1,
      sessions: [
        stored('no-mode', { agentId: 'gemini' }),
        stored('claude-no-mode', {}),
        stored('claude-lowered', { config: { mode: 'default' } }),
        stored('claude-full', { config: { mode: 'bypassPermissions' } }),
        stored('picked', { agentId: 'opencode', modeChosen: true }),
      ],
    })
    await store.flush()
    const { sessions } = await setup(['default'])
    expect(sessions.accessTier('no-mode')).toBe('full')
    expect(sessions.accessTier('claude-no-mode')).toBe('full')
    expect(sessions.accessTier('claude-lowered')).toBe('ask')
    expect(sessions.accessTier('claude-full')).toBe('full')
    expect(sessions.accessTier('picked')).toBe('ask')
  })
})

describe("Claude Code's folder hooks in Kettu's gate tiers (#9135)", () => {
  const start = async (mode: string) => {
    const made = await setup(['default', 'acceptEdits', 'auto', 'bypassPermissions'])
    const open = async (value: string) => {
      const { id } = await made.sessions.create({ agentId: 'claude-code', projectPath: repo })
      await made.sessions.open(id)
      if (value !== 'default') await made.sessions.setConfigOption(id, 'mode', value)
      const gate = made.attached.at(-1)!.projectHooks!
      const entries = async () =>
        (await made.sessions.snapshot(id))!.entries.filter((entry) => entry.kind === 'project_mcp')
      return { id, gate, entries }
    }
    return { ...made, open, first: await open(mode) }
  }

  it.each(['default', 'acceptEdits', 'auto', 'bypassPermissions'])(
    'asks about unanswered hooks in %s, once',
    async (mode) => {
      const { first, projectHooks } = await start(mode)
      expect(await first.gate.held(repo, HOOKS)).toBe(true)
      expect(await first.gate.hold(repo, HOOKS)).toBe(true)
      expect(await first.gate.hold(repo, HOOKS)).toBe(true)
      expect(await first.entries()).toMatchObject([
        { decision: null, files: ['.claude/settings.json'] },
      ])
      expect(projectHooks.snapshot()).toEqual({})
    },
  )

  it('keeps skipping hooks the user skipped, in Full access too', async () => {
    const { first, open, sessions, projectHooks } = await start('default')
    await first.gate.hold(repo, HOOKS)
    const [card] = await first.entries()
    sessions.answerProjectMcp(first.id, card!.id, 'skip')
    expect(Object.values(projectHooks.snapshot())).toHaveLength(1)

    const full = await open('bypassPermissions')
    expect(await full.gate.held(repo, HOOKS)).toBe(true)
    expect(await full.gate.hold(repo, HOOKS)).toBe(true)
    expect(await full.entries()).toEqual([])
  })
})

describe('child starts compared with 0.2.17', () => {
  const native = {
    kimi: ['default', 'auto', 'yolo', 'plan'],
    'claude-code': ['auto', 'default', 'bypassPermissions', 'plan'],
    codex: ['agent', 'read-only', 'agent-full-access'],
  }
  // Parent, mode, target, requested mode, additional grant, first prompt mode, host gate.
  // Every row must start, including a child whose explicit pick was above its ceiling.
  it.each([
    ['kimi', 'default', 'claude-code', null, undefined, 'auto', 'ask'],
    ['kimi', 'default', 'codex', null, undefined, 'agent', 'ask'],
    ['kimi', 'default', 'claude-code', 'auto', undefined, 'auto', 'ask'],
    ['kimi', 'default', 'codex', 'agent', undefined, 'agent', 'ask'],
    ['kimi', 'plan', 'claude-code', 'auto', undefined, 'default', 'ask'],
    ['kimi', 'plan', 'codex', 'agent', undefined, 'read-only', 'ask'],
    ['kimi', 'default', 'kimi', 'yolo', undefined, 'yolo', 'ask'],
    ['kimi', 'default', 'kimi', 'auto', undefined, 'auto', 'ask'],
    ['kimi', 'yolo', 'kimi', 'auto', undefined, 'auto', 'ask'],
    ['kimi', 'auto', 'kimi', 'yolo', undefined, 'yolo', 'ask'],
    ['kimi', 'auto', 'kimi', 'yolo', 'commands', 'default', 'ask'],
    ['kimi', 'yolo', 'kimi', 'auto', 'read', 'default', 'ask'],
    ['claude-code', 'auto', 'kimi', 'yolo', undefined, 'default', 'ask'],
    ['claude-code', 'auto', 'kimi', 'auto', undefined, 'default', 'ask'],
    ['claude-code', 'bypassPermissions', 'kimi', 'yolo', undefined, 'yolo', 'ask'],
    ['claude-code', 'bypassPermissions', 'kimi', 'auto', undefined, 'auto', 'ask'],
  ] as const)(
    '%s/%s starts %s with %s under %s',
    async (parentAgent, mode, agentId, wanted, ceiling, expected, gate) => {
      const { sessions, prompted } = await setup(native[parentAgent], false, native[agentId])
      const parent = await sessions.create({ agentId: parentAgent, projectPath: repo })
      await sessions.open(parent.id)
      await sessions.setConfigOption(parent.id, 'mode', mode)
      const child = await sessions.create({
        agentId,
        projectPath: repo,
        startedBy: parent.id,
        startedMode: { starter: null, wanted, ceiling },
        options: wanted ? { mode: wanted } : {},
        prompt: [{ type: 'text', text: 'Check' }],
      })
      expect(await sessions.toolMode(child.id)).toMatchObject({ id: expected })
      expect(sessions.accessTier(child.id)).toBe(gate)
      await vi.waitFor(() => expect(prompted).toEqual([expected]))
    },
  )
})

describe('Kimi workflow step permissions at the first prompt', () => {
  const start = (sessions: SessionManager, permission: TaskPermissionPolicy) =>
    sessions.createStep({
      agentId: 'kimi',
      projectPath: repo,
      worktree: null,
      prepare: false,
      options: {},
      permission,
      prompt: 'Check the project',
      title: 'Check',
      task: { taskId: 'task', stepId: 'step', roundId: 'round' },
    })

  it.each(['auto', 'yolo'])(
    'inherits the exact native %s mode without a lower cap',
    async (mode) => {
      const { sessions, prompted } = await setup(['default', 'auto', 'yolo'])
      await start(sessions, { source: 'inherited', level: null, agentId: 'kimi', mode })
      await vi.waitFor(() => expect(prompted).toEqual([mode]))
    },
  )

  // A workflow tier cannot select a different native mode on an unranked agent.
  it.each([
    ['auto', 'yolo', null, 'yolo'],
    ['accept-edits', 'yolo', null, 'yolo'],
    ['auto', 'auto', null, 'auto'],
    ['accept-edits', 'auto', null, 'auto'],
    ['auto', 'default', 'yolo', 'yolo'],
    ['accept-edits', 'default', 'yolo', 'yolo'],
    ['auto', 'default', 'auto', 'auto'],
    ['accept-edits', 'default', 'auto', 'auto'],
  ] as const)(
    'keeps the 0.2.17 start under %s with native default %s and inherited %s',
    async (ceiling, initial, mode, expected) => {
      const { sessions, prompted } = await setup([
        initial,
        ...['default', 'auto', 'yolo'].filter((m) => m !== initial),
      ])
      const { id } = await start(
        sessions,
        mode
          ? { source: 'inherited', level: null, agentId: 'kimi', mode, ceiling }
          : { source: 'explicit', level: ceiling },
      )
      expect(await sessions.toolMode(id)).toMatchObject({ id: expected })
      expect(sessions.accessTier(id)).toBe('ask')
      await vi.waitFor(() => expect(prompted).toEqual([expected]))
    },
  )

  it.each([
    ['auto', 'yolo'],
    ['accept-edits', 'auto'],
  ] as const)('starts under %s when Kimi declines inherited %s', async (ceiling, mode) => {
    const { sessions, prompted } = await setup(['default', 'auto', 'yolo'], true)
    const { id } = await start(sessions, {
      source: 'inherited',
      level: null,
      agentId: 'kimi',
      mode,
      ceiling,
    })
    await vi.waitFor(() => expect(prompted).toEqual(['default']))
    const notice = (await sessions.open(id)).entries.find((entry) => entry.kind === 'notice')
    expect(notice).toMatchObject({
      noticeCopy: {
        kind: 'lost_values',
        held: false,
        items: [{ wanted: mode, actual: 'default' }],
      },
    })
  })

  it.each([{ readOnly: true }, { ceiling: 'ask' }] as const)(
    'narrows the native default before sending under %o',
    async (policy) => {
      const { sessions, prompted } = await setup(['auto', 'yolo', 'default'])
      const { id } = await start(sessions, {
        source: 'inherited',
        level: null,
        agentId: 'kimi',
        mode: 'auto',
        ...policy,
      })
      await vi.waitFor(() => expect(prompted).toEqual(['default']))
      const notice = (await sessions.open(id)).entries.find((entry) => entry.kind === 'notice')
      expect(notice).toMatchObject({
        noticeCopy: { kind: 'lost_values', items: [{ wanted: 'auto', actual: 'default' }] },
      })
    },
  )

  it('stops a Kimi step if the connection closes before confirming the cap', async () => {
    const { sessions, prompted, connection } = await setup(['auto', 'default'])
    const apply = connection.setConfigOption
    connection.setConfigOption = async (...args) => {
      connection.isClosed = true
      return apply(...args)
    }
    await expect(
      start(sessions, { source: 'explicit', level: 'ask', readOnly: true }),
    ).rejects.toMatchObject({
      code: 'restricted',
    })
    expect(prompted).toEqual([])
  })

  it('fails before sending when Kimi reports a refused switch under read-only', async () => {
    const { sessions, prompted } = await setup(['yolo', 'default'], true)
    await expect(
      start(sessions, { source: 'explicit', level: 'ask', readOnly: true }),
    ).rejects.toMatchObject({
      code: 'restricted',
      message: expect.any(String),
    })
    expect(prompted).toEqual([])
  })

  it.each([{ modes: ['auto', 'yolo'] }, { modes: [] }])(
    'fails before sending when no reported mode fits the ceiling ($modes)',
    async ({ modes }) => {
      const { sessions, prompted } = await setup(modes)
      await expect(
        start(sessions, { source: 'inherited', level: null, ceiling: 'ask' }),
      ).rejects.toMatchObject({ code: 'restricted', message: expect.any(String) })
      expect(prompted).toEqual([])
    },
  )
})
