// Verifies the split between holding an agent process (holdReason / idle compact) and keeping Bot
// work open (workOpen / workPending) across plain ACP, daemon/persistent tasks, Pi, Claude Code,
// Antigravity, OpenCode, ACP v2, and subagents.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { AgentId, BackgroundTaskView, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentConnection, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import type { SessionEvents } from './deps'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function createConnection(reportsBack?: boolean) {
  let seq = 0
  const targets = new Map<string, SessionTarget>()
  const prompts: Array<{ acpSessionId: string; done: Deferred<{ stopReason: StopReason }> }> = []

  const connection = {
    ...(reportsBack !== undefined ? { reportsBack } : {}),
    register(acpSessionId: string, target: SessionTarget) {
      targets.set(acpSessionId, target)
    },
    unregister(acpSessionId: string) {
      targets.delete(acpSessionId)
    },
    async newSession() {
      seq += 1
      return {
        sessionId: `acp-${seq}`,
        config: [
          {
            id: 'mode',
            name: 'Mode',
            category: 'mode',
            type: 'select',
            value: 'default',
            choices: [{ value: 'default', name: 'Default' }],
          },
        ],
      }
    },
    async resumeSession(acpSessionId: string) {
      return {
        sessionId: acpSessionId,
        config: [
          {
            id: 'mode',
            name: 'Mode',
            category: 'mode',
            type: 'select',
            value: 'default',
            choices: [{ value: 'default', name: 'Default' }],
          },
        ],
      }
    },
    prompt(acpSessionId: string) {
      const done = deferred<{ stopReason: StopReason }>()
      prompts.push({ acpSessionId, done })
      return done.promise
    },
    async cancel() {},
    async setConfigOption() {
      return []
    },
  } as unknown as AgentConnection

  return {
    connection,
    targets,
    prompts,
    capabilities: {
      steering: false,
      stepSteering: false,
      listSessions: false,
      loadSession: false,
      resumeSession: true,
    },
  }
}

let dir = ''
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-bg-work-open-'))
})

afterEach(async () => {
  for (const mgr of managers.splice(0)) {
    mgr.shutdown()
    await mgr.flush()
  }
  await rm(dir, { recursive: true, force: true })
})

async function startBotWork(options: { agentId: AgentId; reportsBack?: boolean }) {
  const fake = createConnection(options.reportsBack)
  const runtime = {
    agentId: options.agentId,
    kettu: false,
    init: { capabilities: fake.capabilities },
    connection: fake.connection,
  }
  const agents = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => options.agentId,
    runningConfig: () => null,
    sessionsChanged: () => {},
    sessionActivityChanged: () => {},
    restoreConfig: (_agentId: string, config: unknown[]) => config,
    status: () => ({
      id: options.agentId,
      name: options.agentId,
      capabilities: fake.capabilities,
      limits: [],
    }),
    whileOpening: (_agentId: string, start: Promise<unknown>) => start,
    runtime: () => runtime,
    ensureReady: async () => runtime,
    signedIn: () => {},
    authRequired: () => {},
    offersFullAccess: () => true,
    hasContext: () => false,
    refreshLimits: async () => {},
  } as unknown as AgentManager

  const summaries: SessionSummary[] = []
  const events = new Proxy(
    {
      summary(summary: SessionSummary) {
        summaries.push(summary)
      },
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop as keyof typeof target]
        return () => {}
      },
    },
  ) as unknown as SessionEvents

  const sessions = new SessionManager({
    platform: 'darwin',
    agents,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events,
    settings: () =>
      ({
        startModes: {},
        startedSessions: { working: null, reports: null, unarchived: null },
      }) as never,
  })
  managers.push(sessions)
  await sessions.load()

  const work = await sessions.createBotWorkSession({
    projectPath: '/repo',
    agentId: options.agentId,
    model: null,
    prompt: 'Do the work',
    title: 'Work',
    level: 'full',
    worktree: false,
    bot: {
      botId: 'bot-1',
      botName: 'Ops',
      botHandle: 'ops',
      role: 'work',
      requestId: 'req-1',
    },
  })
  await vi.waitFor(() => expect(fake.prompts.length).toBe(1))
  const prompt = fake.prompts[0]!
  const target = fake.targets.get(prompt.acpSessionId)!

  const finishTurn = async () => {
    target.apply({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'agent',
            id: 'a-1',
            markdown: 'Finished the task.',
            attachments: [],
            streaming: false,
          },
        },
      ],
      effects: [],
    })
    prompt.done.resolve({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(sessions.summary(work.sessionId).status).toBe('ready'))
  }

  const canStartIdleCompact = () => {
    const internal = sessions as unknown as {
      live: Map<string, unknown>
      canStartIdleCompact(live: unknown): boolean
    }
    const live = internal.live.get(work.sessionId)
    expect(live).toBeDefined()
    return internal.canStartIdleCompact(live)
  }

  return { sessions, work, target, finishTurn, canStartIdleCompact }
}

function runningTask(overrides: Partial<BackgroundTaskView>): BackgroundTaskView {
  return {
    id: 'task-1',
    kind: 'shell',
    title: 'npm run dev',
    command: 'npm run dev',
    status: 'running',
    startedAt: 1_000,
    endedAt: null,
    summary: null,
    ...overrides,
  }
}

describe('workOpen vs process hold for background work', () => {
  it('delivers Bot work for non-reporting plain ACP background commands while keeping holdReason and idle-compact guard', async () => {
    const { sessions, work, target, finishTurn, canStartIdleCompact } = await startBotWork({
      agentId: 'qoder',
      reportsBack: false,
    })

    target.apply({
      patches: [],
      effects: [{ kind: 'background', reportsBack: false }],
    })
    await finishTurn()

    expect(sessions.summary(work.sessionId).workPending).toBeFalsy()
    expect(sessions.sessionHoldReason(work.sessionId)).toBe('background')
    expect(canStartIdleCompact()).toBe(false)
  })

  it('delivers Bot work when only daemon/persistent tasks remain (Antigravity IsDaemon / OpenCode persistent) while keeping holdReason and idle-compact guard', async () => {
    for (const agentId of ['antigravity', 'opencode'] as const) {
      const { sessions, work, target, finishTurn, canStartIdleCompact } = await startBotWork({
        agentId,
        reportsBack: true,
      })

      target.apply({
        patches: [],
        effects: [
          {
            kind: 'tasks',
            tasks: [runningTask({ id: 'daemon-1', title: 'preview server', daemon: true })],
          },
          { kind: 'backgroundRunning', running: true, listed: false },
        ],
      })
      await finishTurn()

      expect(sessions.summary(work.sessionId).workPending).toBeFalsy()
      expect(sessions.sessionHoldReason(work.sessionId)).toBe('background')
      expect(canStartIdleCompact()).toBe(false)

      // Adding a regular non-daemon command alongside the daemon keeps workPending true.
      target.apply({
        patches: [],
        effects: [
          {
            kind: 'tasks',
            tasks: [
              runningTask({ id: 'daemon-1', title: 'preview server', daemon: true }),
              runningTask({ id: 'build-1', title: 'pnpm build' }),
            ],
          },
          { kind: 'backgroundRunning', running: true, listed: false },
        ],
      })
      expect(sessions.summary(work.sessionId).workPending).toBe(true)

      // Or if unnamed background work exists alongside a daemon, workPending stays true.
      target.apply({
        patches: [],
        effects: [
          {
            kind: 'tasks',
            tasks: [runningTask({ id: 'daemon-1', title: 'preview server', daemon: true })],
          },
          { kind: 'backgroundRunning', running: true, listed: true, unnamed: true },
        ],
      })
      expect(sessions.summary(work.sessionId).workPending).toBe(true)
    }
  })

  it('keeps Bot work open for Claude Code reporting background commands and Monitor', async () => {
    const { sessions, work, target, finishTurn } = await startBotWork({
      agentId: 'claude-code',
      reportsBack: true,
    })

    target.apply({ patches: [], effects: [{ kind: 'background' }] })
    await finishTurn()
    expect(sessions.summary(work.sessionId).workPending).toBe(true)

    // A non-daemon scheduled cron alongside an unlisted background command still keeps work open.
    target.apply({
      patches: [],
      effects: [
        {
          kind: 'tasks',
          tasks: [
            runningTask({
              id: 'cron-1',
              title: 'hourly check',
              schedule: { mode: 'cron', cron: '0 * * * *', nextRunAt: 5_000 },
            }),
          ],
        },
      ],
    })
    expect(sessions.summary(work.sessionId).workPending).toBe(true)

    target.apply({
      patches: [],
      effects: [
        { kind: 'tasks', tasks: [runningTask({ id: 'mon-1', kind: 'monitor', title: 'Monitor' })] },
        { kind: 'backgroundRunning', running: true, listed: true },
      ],
    })
    expect(sessions.summary(work.sessionId).workPending).toBe(true)
  })

  it('keeps Bot work open for Pi subagent-notify handoff window even though Pi does not declare reportsBack', async () => {
    const { sessions, work, target, finishTurn } = await startBotWork({
      agentId: 'pi',
      reportsBack: undefined,
    })

    target.apply({
      patches: [],
      effects: [{ kind: 'backgroundRunning', running: true, listed: false }],
    })
    await finishTurn()
    expect(sessions.summary(work.sessionId).workPending).toBe(true)

    target.apply({
      patches: [],
      effects: [{ kind: 'backgroundRunning', running: false, listed: false }],
    })
    expect(sessions.summary(work.sessionId).workPending).toBeFalsy()
  })

  it('keeps Bot work open for OpenCode post-command handoff window, Antigravity regular commands, ACP v2 unnamed work, and subagents', async () => {
    // OpenCode: command finished (completed), handoff window keeps backgroundRunning: true.
    {
      const { sessions, work, target, finishTurn } = await startBotWork({
        agentId: 'opencode',
        reportsBack: true,
      })
      target.apply({
        patches: [],
        effects: [
          {
            kind: 'tasks',
            tasks: [runningTask({ id: 'cmd-1', status: 'completed', endedAt: 2_000 })],
          },
          { kind: 'backgroundRunning', running: true, listed: false },
        ],
      })
      await finishTurn()
      expect(sessions.summary(work.sessionId).workPending).toBe(true)
    }

    // Antigravity regular non-daemon command.
    {
      const { sessions, work, target, finishTurn } = await startBotWork({
        agentId: 'antigravity',
        reportsBack: true,
      })
      target.apply({
        patches: [],
        effects: [
          { kind: 'tasks', tasks: [runningTask({ id: 'agy-1', title: 'pnpm test' })] },
          { kind: 'backgroundRunning', running: true, listed: false },
        ],
      })
      await finishTurn()
      expect(sessions.summary(work.sessionId).workPending).toBe(true)
    }

    // Running subagent keeps workPending true even when no commands are running.
    {
      const { sessions, work, target, finishTurn } = await startBotWork({
        agentId: 'qoder',
        reportsBack: false,
      })
      target.apply({
        patches: [],
        effects: [
          { kind: 'subagent', sessionId: 'sub-1', title: 'Explore', state: { kind: 'running' } },
        ],
      })
      await finishTurn()
      expect(sessions.summary(work.sessionId).workPending).toBe(true)
    }
  })

  it('reports idleBackgroundOnly with command names and last turn end time only when background commands alone hold workPending', async () => {
    let clock = 50_000
    const fake = createConnection(true)
    const runtime = {
      agentId: 'claude-code' as const,
      kettu: false,
      init: { capabilities: fake.capabilities },
      connection: fake.connection,
    }
    const agents = {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      name: () => 'Claude Code',
      runningConfig: () => null,
      sessionsChanged: () => {},
      sessionActivityChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({
        id: 'claude-code',
        name: 'Claude Code',
        capabilities: fake.capabilities,
        limits: [],
      }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      signedIn: () => {},
      authRequired: () => {},
      offersFullAccess: () => true,
      hasContext: () => false,
      refreshLimits: async () => {},
    } as unknown as AgentManager
    const events = new Proxy({}, { get: () => () => {} }) as unknown as SessionEvents
    const sessions = new SessionManager({
      platform: 'darwin',
      agents,
      projects: {
        list: () => [],
        resolveDirectory: async (folder: string) => folder,
        add: async () => {},
      } as unknown as Projects,
      scratch: { contains: () => false } as unknown as ScratchFolders,
      file: sessionsFile(dir, () => {}),
      returned: returnedFile(dir, () => {}),
      portOpen: () => false,
      threads: null,
      reportsDir: path.join(dir, 'reports'),
      diagnostics: new Diagnostics(),
      git: () => null,
      events,
      settings: () =>
        ({
          startModes: {},
          startedSessions: { working: null, reports: null, unarchived: null },
        }) as never,
      now: () => clock,
    })
    managers.push(sessions)
    await sessions.load()

    const work = await sessions.createBotWorkSession({
      projectPath: '/repo',
      agentId: 'claude-code',
      model: null,
      prompt: 'Start dev server',
      title: 'Dev server work',
      level: 'full',
      worktree: false,
      bot: {
        botId: 'bot-1',
        botName: 'Ops',
        botHandle: 'ops',
        role: 'work',
        requestId: 'req-bg-only',
      },
    })
    await vi.waitFor(() => expect(fake.prompts.length).toBe(1))
    const prompt = fake.prompts[0]!
    const target = fake.targets.get(prompt.acpSessionId)!

    target.apply({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'agent',
            id: 'a-bg',
            markdown: 'Started npm run dev.',
            attachments: [],
            streaming: false,
          },
        },
      ],
      effects: [
        {
          kind: 'tasks',
          tasks: [
            runningTask({ id: 'bg-dev', title: 'npm run dev', command: 'npm run dev' }),
            runningTask({ id: 'bg-daemon', title: 'daemon helper', daemon: true }),
          ],
        },
        { kind: 'backgroundRunning', running: true, listed: true },
      ],
    })
    clock = 77_000
    prompt.done.resolve({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(sessions.summary(work.sessionId).status).toBe('ready'))

    // Advance updatedAt via a later touch to prove lastActivityAt uses lastTurn.endedAt (77_000).
    clock = 95_000
    const snap = sessions.workActivity(work.sessionId)
    expect(snap).toMatchObject({
      running: false,
      idleBackgroundOnly: true,
      lastActivityAt: 77_000,
      hasFinalReply: true,
      hasActiveForegroundTool: false,
      hasBlockingWait: false,
      lingeringBackgroundTasks: ['npm run dev'],
    })
    expect(snap?.segmentEntryId).not.toBeNull()

    // With a running subagent alongside the command, workActivity reverts to normal idle snapshot.
    target.apply({
      patches: [],
      effects: [
        { kind: 'subagent', sessionId: 'sub-bg', title: 'Child', state: { kind: 'running' } },
      ],
    })
    expect(sessions.workActivity(work.sessionId)?.idleBackgroundOnly).toBeFalsy()
    expect(sessions.workActivity(work.sessionId)?.lingeringBackgroundTasks).toEqual([])

    // Once the subagent ends, idleBackgroundOnly is reported again.
    target.apply({
      patches: [],
      effects: [
        {
          kind: 'subagent',
          sessionId: 'sub-bg',
          state: { kind: 'idle', stopReason: 'end_turn', error: null, tokens: null },
        },
      ],
    })
    expect(sessions.workActivity(work.sessionId)).toMatchObject({
      running: false,
      idleBackgroundOnly: true,
      lingeringBackgroundTasks: ['npm run dev'],
    })

    // With a queued prompt, it is no longer background-only.
    await sessions.queue(work.sessionId, [{ type: 'text', text: 'follow-up' }])
    expect(sessions.workActivity(work.sessionId)?.idleBackgroundOnly).toBeFalsy()
  })
})
