// Verifies the split between holding an agent process (holdReason / idle compact) and keeping Bot
// work open (workOpen / workPending) across plain ACP, daemon/persistent tasks, Pi, Claude Code,
// Antigravity, OpenCode, ACP v2, and subagents.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, SessionSummary } from '@shared/agent-host'
import type { BotRemoteAnswer, BotRemoteCall } from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { AgentId, BackgroundTaskView, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import { BotManager } from '../bots/manager'
import type { BotSessionBridge } from '../bots/manager-deps'
import { signWebhookBody } from '../bots/webhooks'
import { AgentRequestError, type AgentConnection, type SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import type { SessionEvents } from './deps'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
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
    async cancel(acpSessionId: string) {
      for (const p of prompts) {
        if (p.acpSessionId === acpSessionId) p.done.resolve({ stopReason: 'cancelled' })
      }
    },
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
const botManagers: BotManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-bg-work-open-'))
})

afterEach(async () => {
  for (const bm of botManagers.splice(0)) {
    await bm.dispose()
  }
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
      canStartBackgroundCompact(live: unknown): boolean
    }
    const live = internal.live.get(work.sessionId)
    expect(live).toBeDefined()
    return internal.canStartBackgroundCompact(live)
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
              schedule: { mode: 'cron', cron: '0 * * * *', fireAt: 5_000 },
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

function makeHostSettings(): HostSettings {
  return {
    locale: 'en',
    initialSetupDone: true,
    agents: {},
    addedAgents: [],
    disabledAgents: [],
    proxy: { mode: 'environment' },
    git: { ...DEFAULT_SETTINGS.git },
    mcp: { kettu: { off: [] } },
    marketplace: { mcp: [], skills: [] },
    startModes: {},
    idleSessions: DEFAULT_SETTINGS.idleSessions,
    workflow: DEFAULT_SETTINGS.workflow,
    startedSessions: DEFAULT_SETTINGS.startedSessions,
    bots: { maxConcurrent: 8, allowAgentHandoff: true },
    usage: { fromComputer: false },
    sessionTitles: true,
    promptSuggestions: true,
    continueAfterLimit: true,
    agentPasswords: false,
    lightModel: { mode: 'small' },
    defaultAgent: 'opencode',
    computerUse: DEFAULT_SETTINGS.computerUse,
    downloadService: false,
  }
}

function makeAgentStatus(id: AgentId): AgentStatus {
  return {
    id,
    name: id,
    harnessId: id,
    harnessName: id,
    isDefault: true,
    hidden: false,
    disabled: false,
    apiKey: null,
    state: 'ready',
    version: '1.0.0',
    package: null,
    signIn: 'signed-in',
    authMethods: [],
    canLogout: false,
    account: null,
    limits: [],
    detail: null,
    installUrl: null,
    progress: [],
    launchCommand: id,
    kettuServer: { runs: true, kind: 'http', detail: null },
    capabilities: { mcpHttp: true },
  } as unknown as AgentStatus
}

async function createBotAndSessionStack(options?: {
  onRemote?: (call: BotRemoteCall) => Promise<BotRemoteAnswer>
}) {
  const fake = createConnection(true)
  const runtime = {
    agentId: 'opencode' as const,
    kettu: false,
    init: { capabilities: fake.capabilities },
    connection: fake.connection,
  }
  const agents = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'OpenCode',
    runningConfig: () => null,
    sessionsChanged: () => {},
    sessionActivityChanged: () => {},
    restoreConfig: (_agentId: string, config: unknown[]) => config,
    status: () => ({
      id: 'opencode',
      name: 'OpenCode',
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

  let botsRef: BotManager | null = null
  const events = new Proxy(
    {
      summary(summary: SessionSummary) {
        if (summary.origin === 'bot_work') {
          void botsRef?.onLocalSessionUpdate({
            sessionId: summary.id,
            status: summary.status,
            workPending: summary.workPending === true,
            permissionCount: summary.permissionCount,
            error: summary.error,
            lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
            lastTurnReason: summary.lastTurn?.reason ?? null,
          })
        }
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
      list: () => [{ name: 'Repo', path: '/repo', folders: [], missing: false, lastOpenedAt: 0 }],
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
    settings: () => makeHostSettings(),
  })
  managers.push(sessions)
  await sessions.load()

  const bridge: BotSessionBridge = {
    createMainSession: async () => {
      throw new Error('createMainSession unused in test')
    },
    createWorkSession: async (params) => {
      const created = await sessions.createBotWorkSession({
        projectPath: params.projectPath,
        agentId: params.agentId,
        model: params.model,
        prompt: params.prompt,
        title: params.title,
        level: params.level,
        worktree: false,
        bot: params.bot,
      })
      return { sessionId: created.sessionId, branch: null }
    },
    sendMessage: async () => {},
    deliverReport: async () => true,
    isSessionRunning: (sessionId) =>
      sessions.has(sessionId) && sessions.summary(sessionId).status === 'running',
    isWorkSessionActive: (sessionId) => sessions.isWorkSessionActive(sessionId),
    hasRunningWork: (sessionId) => sessions.runningWork([sessionId]).length > 0,
    sessionHoldReason: (sessionId) => sessions.sessionHoldReason(sessionId),
    archiveSession: (sessionId) => sessions.archive(sessionId, true),
    deleteBotWorkSession: (sessionId) => sessions.deleteBotWorkSession(sessionId),
    deleteSession: async () => {},
    countBotWorkSessions: () => 0,
    upsertReceiptJob: () => {},
    addHandoffEntry: () => null,
    updateHandoffEntry: () => {},
    readLatestReply: async (sessionId) => sessions.lastReply(sessionId),
    workState: (sessionId) => {
      if (!sessions.has(sessionId)) return null
      const summary = sessions.summary(sessionId)
      return {
        status: summary.status,
        workPending: summary.workPending === true,
        permissionCount: summary.permissionCount,
        error: summary.error ?? null,
        lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
        lastTurnReason: summary.lastTurn?.reason ?? null,
        agentId: summary.agentId,
        ...(summary.botOutsideOnly ? { outsideOnly: true as const } : {}),
        ...(summary.archivedAt !== null ? { archivedAt: summary.archivedAt } : {}),
        ...(summary.pinnedAt !== null ? { pinnedAt: summary.pinnedAt } : {}),
        restoredAt: sessions.restoredAt(sessionId),
      }
    },
  }

  const webhookSecrets = new Map<string, string>()
  const bots = new BotManager({
    userDataPath: path.join(dir, 'bots'),
    platform: 'darwin',
    hostName: () => 'Mac',
    settings: () => makeHostSettings(),
    projects: () => [{ name: 'Repo', path: '/repo', folders: [], missing: false, lastOpenedAt: 0 }],
    agents: () => [makeAgentStatus('opencode')],
    sessions: bridge,
    remote: async (call) => {
      if (call.kind === 'list_targets') {
        return {
          ok: true,
          data: [
            {
              hostId: 'host-far',
              name: 'Far',
              platform: 'linux',
              online: true,
              self: false,
              projects: [{ name: 'Repo', path: '/repo' }],
              agents: [{ id: 'opencode', name: 'OpenCode', ready: true, mcp: true }],
              load: null,
            },
          ],
        }
      }
      if (options?.onRemote) return options.onRemote(call)
      return { ok: true, data: null }
    },
    emit: () => {},
    log: () => {},
    now: () => Date.now(),
    reportDebounceMs: 10,
    webhooks: {
      secret: (id) => webhookSecrets.get(id) ?? null,
      setSecret: async (id, secret) => {
        if (secret === null) webhookSecrets.delete(id)
        else webhookSecrets.set(id, secret)
      },
      baseUrl: () => 'https://connectors.example.test/hooks/',
      changed: () => {},
      fetch: (async () => new Response(null, { status: 204 })) as typeof fetch,
      retryMs: [0],
    },
  })
  botsRef = bots
  botManagers.push(bots)
  await bots.load()
  return { fake, sessions, bots }
}

describe('archive, delete, and cleanup stay blocked while daemon services run', () => {
  it('blocks assertUserArchivable, assertUserDeletable, deleteRequests, and archiveDone while a daemon runs, and unblocks once it exits', async () => {
    const remoteCalls: BotRemoteCall[] = []
    let remoteSeq = 0
    const remoteResponses = new Map<string, BotRemoteAnswer>([
      [
        'remote-sess-1',
        {
          ok: false,
          code: 'conflict',
          message:
            'Cannot auto-archive Bot work session "Remote conflict" because auto-archiving finished Bot work sessions is turned off.',
        },
      ],
      ['remote-sess-2', { ok: false, code: 'offline', message: 'Remote host offline' }],
      ['remote-sess-3', { ok: false, code: 'not_found', message: 'Session not found' }],
      ['remote-sess-4', { ok: true, data: null }],
    ])
    const { fake, sessions, bots } = await createBotAndSessionStack({
      onRemote: async (call) => {
        remoteCalls.push(call)
        if (call.kind === 'dispatch_session') {
          return { ok: true, data: { sessionId: `remote-sess-${++remoteSeq}`, branch: 'main' } }
        }
        if (call.kind === 'archive_session') {
          return remoteResponses.get(call.sessionId) ?? { ok: true, data: null }
        }
        return { ok: true, data: null }
      },
    })

    const bot = await bots.create({
      name: 'Ops',
      handle: 'ops',
      agentId: 'opencode',
      grants: [
        { kind: 'computer', hostId: null, level: 'full' },
        { kind: 'computer', hostId: 'host-far', level: 'full' },
      ],
      limits: {
        maxConcurrent: 8,
        maxDaily: null,
        timeLimitMinutes: null,
        maxUnattendedRounds: null,
      },
    })

    // 1. Local delivered work with a running daemon service.
    const reqDaemon = await bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: '/repo',
      title: 'Keep preview running',
      prompt: 'Start preview',
      source: { kind: 'main' },
    })
    expect(reqDaemon.status).toBe('running')
    await vi.waitFor(() => expect(fake.prompts.length).toBe(1))
    const pDaemon = fake.prompts[0]!
    const tDaemon = fake.targets.get(pDaemon.acpSessionId)!
    tDaemon.apply({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'agent',
            id: 'a-d',
            markdown: 'Preview is up.',
            attachments: [],
            streaming: false,
          },
        },
      ],
      effects: [
        {
          kind: 'tasks',
          tasks: [runningTask({ id: 'svc-1', title: 'preview', daemon: true })],
        },
        { kind: 'backgroundRunning', running: true, listed: false },
      ],
    })
    pDaemon.done.resolve({ stopReason: 'end_turn' })
    await vi.waitFor(async () => {
      const list = await bots.workOf(bot.id)
      expect(list.find((r) => r.id === reqDaemon.id)?.status).toBe('delivered')
    })

    // 2. Local finished work without any daemon.
    const reqPlain = await bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: '/repo',
      title: 'Plain finished work',
      prompt: 'Finish quickly',
      source: { kind: 'main' },
    })
    expect(reqPlain.status).toBe('running')
    await vi.waitFor(() => expect(fake.prompts.length).toBe(2))
    const pPlain = fake.prompts[1]!
    const tPlain = fake.targets.get(pPlain.acpSessionId)!
    tPlain.apply({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'agent',
            id: 'a-p',
            markdown: 'All done.',
            attachments: [],
            streaming: false,
          },
        },
      ],
      effects: [],
    })
    pPlain.done.resolve({ stopReason: 'end_turn' })
    await vi.waitFor(async () => {
      const list = await bots.workOf(bot.id)
      expect(list.find((r) => r.id === reqPlain.id)?.status).toBe('delivered')
    })

    // 3. Local failed work sitting in auth_required with no active work: must still be archivable.
    const reqAuth = await bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: '/repo',
      title: 'Auth required work',
      prompt: 'Needs sign in',
      source: { kind: 'main' },
    })
    expect(reqAuth.status).toBe('running')
    await vi.waitFor(() => expect(fake.prompts.length).toBe(3))
    fake.prompts[2]!.done.reject(new AgentRequestError('auth_required', 'Sign in required'))
    await vi.waitFor(async () => {
      expect(sessions.summary(reqAuth.sessionId!).status).toBe('auth_required')
      const list = await bots.workOf(bot.id)
      expect(list.find((r) => r.id === reqAuth.id)?.status).toBe('failed')
    })
    expect(sessions.isWorkSessionActive(reqAuth.sessionId!)).toBe(false)

    // 4. Four remote finished requests exercising conflict (auto-archive off), offline, not_found, ok.
    const remoteReqs = []
    for (const [idx, title] of [
      'Remote conflict',
      'Remote offline',
      'Remote not found',
      'Remote ok',
    ].entries()) {
      const r = await bots.dispatch({
        botId: bot.id,
        targetHostId: 'host-far',
        projectPath: '/repo',
        title,
        prompt: `Run ${title}`,
        source: { kind: 'main' },
      })
      expect(r.status).toBe('running')
      remoteReqs.push(r)
      await bots.onRemoteEvent({
        kind: 'session_update',
        hostId: 'host-far',
        sessionId: `remote-sess-${idx + 1}`,
        status: 'ready',
        workPending: false,
        permissionCount: 0,
        lastTurnEndedAt: Date.now(),
        lastTurnReason: 'end_turn',
      })
      await vi.waitFor(async () => {
        const list = await bots.workOf(bot.id)
        expect(list.find((item) => item.id === r.id)?.status).toBe('delivered')
      })
    }

    const daemonSid = reqDaemon.sessionId!
    expect(sessions.summary(daemonSid).workPending).toBeFalsy()
    expect(sessions.isWorkSessionActive(daemonSid)).toBe(true)

    expect(() => sessions.assertUserArchivable(daemonSid)).toThrowError(HostError)
    let deleteErr: unknown = null
    try {
      sessions.assertUserDeletable(daemonSid)
    } catch (error) {
      deleteErr = error
    }
    expect(deleteErr).toBeInstanceOf(HostError)
    expect((deleteErr as HostError).message).toBe(t('session.botWork.deleteRunning'))

    await expect(bots.deleteRequests([reqDaemon.id])).rejects.toThrowError(HostError)

    // archiveDone skips only reqDaemon (active local daemon), archives reqPlain, reqAuth (auth_required),
    // and marks all 4 remote requests archived while passing ifUnused: true on every remote call.
    const firstArchive = await bots.archiveDone(bot.id)
    expect(firstArchive.archived).toBe(6)
    const afterFirst = await bots.workOf(bot.id)
    expect(afterFirst.find((r) => r.id === reqPlain.id)?.archivedAt).not.toBeNull()
    expect(afterFirst.find((r) => r.id === reqAuth.id)?.archivedAt).not.toBeNull()
    expect(sessions.isSessionArchived(reqAuth.sessionId!)).toBe(true)
    expect(afterFirst.find((r) => r.id === reqDaemon.id)?.archivedAt).toBeNull()
    expect(sessions.isSessionArchived(daemonSid)).toBe(false)
    for (const r of remoteReqs) {
      expect(afterFirst.find((item) => item.id === r.id)?.archivedAt).not.toBeNull()
    }
    for (const sid of ['remote-sess-1', 'remote-sess-2', 'remote-sess-3', 'remote-sess-4']) {
      expect(remoteCalls).toContainEqual({
        kind: 'archive_session',
        hostId: 'host-far',
        sessionId: sid,
        ifUnused: true,
      })
    }

    // Once the daemon exits, everything unblocks.
    tDaemon.apply({
      patches: [],
      effects: [
        {
          kind: 'tasks',
          tasks: [
            runningTask({
              id: 'svc-1',
              title: 'preview',
              daemon: true,
              status: 'completed',
              endedAt: 2_000,
            }),
          ],
        },
        { kind: 'backgroundRunning', running: false, listed: false },
      ],
    })
    expect(sessions.isWorkSessionActive(daemonSid)).toBe(false)
    expect(() => sessions.assertUserArchivable(daemonSid)).not.toThrow()

    const secondArchive = await bots.archiveDone(bot.id)
    expect(secondArchive.archived).toBe(1)
    expect(sessions.isSessionArchived(daemonSid)).toBe(true)
    expect(() => sessions.assertUserDeletable(daemonSid)).not.toThrow()
    await expect(bots.deleteRequests([reqDaemon.id])).resolves.toMatchObject({
      deletedRequestIds: [reqDaemon.id],
    })
  })

  it('blocks archiving or deleting a parent work session when a descendant session runs a daemon service', async () => {
    const { fake, sessions } = await createBotAndSessionStack()
    const parent = await sessions.createBotWorkSession({
      projectPath: '/repo',
      agentId: 'opencode',
      model: null,
      prompt: 'Start child preview',
      title: 'Parent work',
      level: 'full',
      worktree: false,
      bot: {
        botId: 'bot-1',
        botName: 'Ops',
        botHandle: 'ops',
        role: 'work',
        requestId: 'req-p',
      },
    })
    await vi.waitFor(() => expect(fake.prompts.length).toBe(1))
    fake.prompts[0]!.done.resolve({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(sessions.summary(parent.sessionId).status).toBe('ready'))

    const child = await sessions.create({
      agentId: 'opencode',
      projectPath: '/repo',
      startedBy: parent.sessionId,
      prompt: [{ type: 'text', text: 'Run preview server' }],
    })
    await vi.waitFor(() => expect(fake.prompts.length).toBe(2))
    const pChild = fake.prompts[1]!
    const tChild = fake.targets.get(pChild.acpSessionId)!
    tChild.apply({
      patches: [],
      effects: [
        {
          kind: 'tasks',
          tasks: [runningTask({ id: 'child-svc', title: 'preview', daemon: true })],
        },
        { kind: 'backgroundRunning', running: true, listed: false },
      ],
    })
    pChild.done.resolve({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(sessions.summary(child.id).status).toBe('ready'))

    expect(sessions.summary(parent.sessionId).workPending).toBeFalsy()
    expect(sessions.isWorkSessionActive(parent.sessionId)).toBe(true)
    expect(() => sessions.assertUserArchivable(parent.sessionId)).toThrowError(HostError)

    tChild.apply({
      patches: [],
      effects: [
        {
          kind: 'tasks',
          tasks: [
            runningTask({
              id: 'child-svc',
              title: 'preview',
              daemon: true,
              status: 'completed',
              endedAt: 3_000,
            }),
          ],
        },
        { kind: 'backgroundRunning', running: false, listed: false },
      ],
    })
    expect(sessions.isWorkSessionActive(parent.sessionId)).toBe(false)
    expect(() => sessions.assertUserArchivable(parent.sessionId)).not.toThrow()
  })

  it('skips archiving active daemon sessions during webhook retire', async () => {
    const { fake, sessions, bots } = await createBotAndSessionStack()
    const bot = await bots.create({
      name: 'Hook Bot',
      handle: 'hook-bot',
      agentId: 'opencode',
      grants: [{ kind: 'computer', hostId: null, level: 'full' }],
    })
    const added = await bots.createWebhook(bot.id, {
      name: 'Deploy hook',
      instruction: 'Handle incoming deploy payload.',
      authMode: 'signature',
      enabled: true,
      project: { hostId: null, path: '/repo', name: 'Repo' },
      maxLevel: 'full',
    })
    const hookId = added.webhookId
    const secret = added.secret

    let deliverySeq = 0
    const sendHook = (payload: Record<string, unknown>) => {
      const raw = Buffer.from(JSON.stringify(payload))
      const nowMs = Date.now()
      const ts = Math.floor(nowMs / 1000)
      const sig = signWebhookBody(secret, ts, raw)
      return bots.handleWebhookCall({
        entryId: hookId,
        deliveryId: 'wh-' + String(++deliverySeq),
        method: 'POST',
        body: raw,
        receivedAt: nowMs,
        headers: {
          'content-type': 'application/json',
          'x-kettu-timestamp': String(ts),
          'x-kettu-signature': sig,
        },
      })
    }

    await sendHook({ sessionKey: 'k1', step: 1 })
    await vi.waitFor(() => expect(fake.prompts.length).toBe(1))
    const p1 = fake.prompts[0]!
    const t1 = fake.targets.get(p1.acpSessionId)!
    t1.apply({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'agent',
            id: 'a-w1',
            markdown: 'Started preview.',
            attachments: [],
            streaming: false,
          },
        },
      ],
      effects: [
        {
          kind: 'tasks',
          tasks: [runningTask({ id: 'wh-svc', title: 'preview', daemon: true })],
        },
        { kind: 'backgroundRunning', running: true, listed: false },
      ],
    })
    p1.done.resolve({ stopReason: 'end_turn' })
    await vi.waitFor(async () => {
      const list = await bots.workOf(bot.id)
      expect(list[0]?.status).toBe('delivered')
    })
    const firstReq = (await bots.workOf(bot.id))[0]!

    // Replacing the keyed webhook session triggers putAway -> retire; must NOT archive while daemon runs.
    await sendHook({ sessionKey: 'k1', sessionReset: true, step: 2 })
    await vi.waitFor(() => expect(fake.prompts.length).toBe(2))
    const latestFirst = (await bots.workOf(bot.id)).find((r) => r.id === firstReq.id)!
    expect(latestFirst.archivedAt).toBeNull()
    expect(sessions.isSessionArchived(firstReq.sessionId!)).toBe(false)
  })
})

describe('stopped/cancelled turns, real hasFinalReply, and workflow tasks in workActivity', () => {
  it('suppresses idleBackgroundOnly when the session was stopped or its last turn was cancelled', async () => {
    const { sessions, work, target } = await startBotWork({
      agentId: 'claude-code',
      reportsBack: true,
    })
    target.apply({
      patches: [
        {
          op: 'entry.add',
          entry: {
            kind: 'agent',
            id: 'a-c',
            markdown: 'Partial reply',
            attachments: [],
            streaming: false,
          },
        },
      ],
      effects: [
        { kind: 'tasks', tasks: [runningTask({ id: 'bg-1', title: 'pnpm build' })] },
        { kind: 'backgroundRunning', running: true, listed: true },
      ],
    })
    await sessions.cancel(work.sessionId)
    await vi.waitFor(() => expect(sessions.summary(work.sessionId).status).toBe('ready'))
    expect(sessions.summary(work.sessionId).workPending).toBe(true)
    const snap = sessions.workActivity(work.sessionId)
    expect(snap?.idleBackgroundOnly).toBeFalsy()
    expect(snap?.hasFinalReply).toBe(false)
  })

  it('reports hasFinalReply: false when a turn ends with no assistant text after a tool call', async () => {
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
    })
    managers.push(sessions)
    await sessions.load()

    const work = await sessions.createBotWorkSession({
      projectPath: '/repo',
      agentId: 'claude-code',
      model: null,
      prompt: 'Start dev server',
      title: 'No text reply',
      level: 'full',
      worktree: false,
      bot: {
        botId: 'bot-1',
        botName: 'Ops',
        botHandle: 'ops',
        role: 'work',
        requestId: 'req-no-reply',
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
            kind: 'tool',
            id: 't-only',
            title: 'Bash',
            toolKind: 'execute',
            status: 'completed',
            content: [],
            locations: [],
            permission: null,
            permissionResult: null,
          },
        },
      ],
      effects: [
        {
          kind: 'tasks',
          tasks: [runningTask({ id: 'bg-only', entryId: 't-only', title: 'npm run dev' })],
        },
        { kind: 'backgroundRunning', running: true, listed: true },
      ],
    })
    prompt.done.resolve({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(sessions.summary(work.sessionId).status).toBe('ready'))

    expect(sessions.workActivity(work.sessionId)?.hasFinalReply).toBe(false)
  })

  it('blocks delivery for running workflow tasks without reporting idleBackgroundOnly', async () => {
    const { sessions, work, target, finishTurn } = await startBotWork({
      agentId: 'claude-code',
      reportsBack: true,
    })

    // 1. Only a workflow task running: blocks delivery, but must NOT trigger idleBackgroundOnly.
    target.apply({
      patches: [],
      effects: [
        {
          kind: 'tasks',
          tasks: [runningTask({ id: 'wf-1', kind: 'workflow', title: 'Release pipeline' })],
        },
        { kind: 'backgroundRunning', running: true, listed: true },
      ],
    })
    await finishTurn()
    expect(sessions.summary(work.sessionId).workPending).toBe(true)
    expect(sessions.workActivity(work.sessionId)?.idleBackgroundOnly).toBeFalsy()

    // 2. Workflow + shell command running: still blocks delivery, still must NOT trigger idleBackgroundOnly.
    target.apply({
      patches: [],
      effects: [
        {
          kind: 'tasks',
          tasks: [
            runningTask({ id: 'wf-1', kind: 'workflow', title: 'Release pipeline' }),
            runningTask({ id: 'sh-1', kind: 'shell', title: 'npm run dev' }),
          ],
        },
        { kind: 'backgroundRunning', running: true, listed: true },
      ],
    })
    expect(sessions.summary(work.sessionId).workPending).toBe(true)
    expect(sessions.workActivity(work.sessionId)?.idleBackgroundOnly).toBeFalsy()

    // 3. Once the workflow finishes and only the shell command remains, idleBackgroundOnly turns true.
    target.apply({
      patches: [],
      effects: [
        {
          kind: 'tasks',
          tasks: [
            runningTask({
              id: 'wf-1',
              kind: 'workflow',
              title: 'Release pipeline',
              status: 'completed',
              endedAt: 5_000,
            }),
            runningTask({ id: 'sh-1', kind: 'shell', title: 'npm run dev' }),
          ],
        },
        { kind: 'backgroundRunning', running: true, listed: true },
      ],
    })
    expect(sessions.workActivity(work.sessionId)).toMatchObject({
      idleBackgroundOnly: true,
      lingeringBackgroundTasks: ['npm run dev'],
    })
  })
})
