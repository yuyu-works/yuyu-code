// The app's gates follow the origin of the work. Full access may carry over to a delegated
// turn, but changing Bots and Routines requires the user's own request.

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, PlanLimit } from '@shared/agent-host'
import { ANTIGRAVITY_FULL_ACCESS } from '@shared/agents'
import type { BotGrantLevel } from '@shared/bots'
import type { RoutineRun } from '@shared/routines'
import type { SwarmMemberState, SwarmSnapshot } from '@shared/swarm'
import type {
  BackgroundTaskView,
  ConfigOption,
  FromChannel,
  FromDevice,
  FromSession,
  Patch,
} from '@shared/thread'
import { TURN_SOURCES } from '@shared/turn-origin'
import type { AgentManager } from '../agents'
import { AgentRequestError, type PromptBlock, type SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import { routineSessions } from '../host/routine-sessions'
import type { GateAction } from '../permission-gates'
import type { Projects } from '../projects'
import type { RoutineSessionHooksRef } from '../routines/hooks'
import { RoutinesManager } from '../routines/manager'
import { CREATE_ROUTINE, DELETE_ROUTINE, RoutineTools, UPDATE_ROUTINE } from '../routines/tools'
import type { ScratchFolders } from '../scratch'
import type { MapperEffect } from '../session-updates'
import { SessionManager } from '../sessions'
import type { SessionEvents, SessionManagerDeps } from './deps'
import type { Live } from './live'
import { runningSessionsFile } from './running-file'
import { returnedFile, routinesFile, sessionsFile, type SessionRecord } from '../storage'
import type { TurnOrigin, TurnSource } from '../turn-origin'

const MODES = [
  'default',
  'plan',
  'acceptEdits',
  'auto',
  'bypassPermissions',
  ANTIGRAVITY_FULL_ACCESS,
]
const FULL = 'bypassPermissions'
const AUTO = 'auto'

const GROUP: FromChannel = {
  channelKey: 'plugin:chat:main',
  title: 'Chat',
  chatTitle: 'Team',
  access: 'act',
}
const OWN_CHAT: FromChannel = { channelKey: 'plugin:chat:main', title: 'Chat', direct: true }

/** What waits for the user in every mode, in the owner's own Full access turns too. */
const ALWAYS_ASKED: GateAction[] = [
  'marketplace.publish',
  'marketplace.publish.public',
  'marketplace.unlist',
  'marketplace.delete',
  'repo.config',
  'workflow.approve',
  'ssh.exec.risky',
  'device.erase',
]
/** What Full access passes without requiring a direct user request. */
const FOR_THE_OWNER: GateAction[] = [
  'settings.change',
  'extension.install',
  'mcp.add',
  'mcp.switch',
  'project.register',
  'memory.global',
  'browser.upload',
  'device.physical',
  'ssh.access',
  'ssh.access.production',
  'ssh.exec',
]
/** What it passes only while nothing else can call tools in that turn. */
const FOR_THE_OWNER_ALONE: GateAction[] = ['routine.change', 'bot.change']
/** What `access` in `setup` gives in the owner's own Full access turn. */
const OWNER = {
  origin: 'owner',
  tier: 'full',
  full: true,
  always: ['ask'],
  rest: ['allow'],
  alone: ['allow'],
  direct: true,
}
/** The same while something else may call tools in it. */
const NOT_ALONE = { ...OWNER, alone: ['default'], direct: false }
/** What it gives in every other turn, which `origin` set off. */
const others = (origin: TurnOrigin) => ({
  origin,
  tier: 'ask',
  full: false,
  always: ['ask'],
  rest: ['default'],
  alone: ['default'],
  direct: false,
})

let dir: string
let repo: string
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-turn-origin-'))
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

function record(id: string, mode: string, over: Partial<SessionRecord> = {}): SessionRecord {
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
    config: { mode },
    ...over,
  }
}

function botRef(sourceKind?: 'channel' | 'webhook' | 'main' | 'routine') {
  return { botId: 'bot-1', role: 'work' as const, ...(sourceKind ? { sourceKind } : {}) }
}

/**
 * A manager over `records`, whose agent answers each prompt once `finish` is called. Without
 * `steers`, what comes while it works waits for the end of the turn, as it does after a try when
 * that says `late`; with `nextMode`, each session the agent opens is about to change to that mode.
 */
async function setup(
  records: readonly SessionRecord[],
  settings: object = {},
  {
    steers = true,
    nextMode,
    ...deps
  }: Partial<SessionManagerDeps> & { steers?: boolean | 'late'; nextMode?: string } = {},
) {
  const toolsChanged: string[] = []
  const store = sessionsFile(dir, () => {})
  if (records.length > 0) {
    store.save({ version: 1, sessions: [...records] })
    await store.flush()
  }
  const saved = (await sessionsFile(dir, () => {}).load()).sessions
  const modeOf = new Map(saved.map((item) => [item.acpSessionId, String(item.config?.mode)]))
  const modelOf = new Map<string, string>()
  type End = 'end_turn' | 'cancelled' | Error
  const running = new Map<string, (how: End) => void>()
  const targets = new Map<string, SessionTarget>()
  /** The text of each prompt the agent got. */
  const given: string[] = []
  /** Whether the agent may have left a subagent running that it does not tell of. */
  const untold = { may: false }
  const configOf = (acpId: string): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: modeOf.get(acpId) ?? 'default',
      choices: MODES.map((value) => ({ value, name: value })),
      ...(nextMode ? { pending: { value: nextMode, wait: 'restarting' as const } } : {}),
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: modelOf.get(acpId) ?? 'small',
      choices: ['small', 'large'].map((value) => ({ value, name: value })),
    },
  ]
  const reopened = async (acpId: string) => ({ config: configOf(acpId), commands: [] })
  let opened = 0
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    mayRunUntoldSubagents: () => untold.may,
    register: (acpId: string, target: SessionTarget) => void targets.set(acpId, target),
    unregister: () => {},
    reopen: () => {},
    rootOf: (id: string) => id,
    newSession: async () => {
      const sessionId = opened++ === 0 ? 'acp-run' : `new-${opened}`
      return { sessionId, ...(await reopened(sessionId)) }
    },
    resumeSession: reopened,
    loadSession: reopened,
    setConfigOption: async (acpId: string, optionId: string, value: string) => {
      const chosen = optionId === 'model' ? modelOf : modeOf
      chosen.set(acpId, value)
      return configOf(acpId)
    },
    prompt: (acpId: string, blocks: readonly PromptBlock[]) => {
      given.push(blocks.map((block) => (block.type === 'text' ? block.text : '')).join(''))
      return new Promise((resolve, reject) => {
        running.set(acpId, (how) =>
          how instanceof Error
            ? reject(how)
            : resolve({ stopReason: how, tokens: null, models: [] }),
        )
      })
    },
    steer: async () => (steers === 'late' ? ('promptRequired' as const) : ('injected' as const)),
    cancel: async () => {},
    closeSession: async () => {},
  }
  const capabilities = {
    loadSession: true,
    resumeSession: true,
    steering: steers !== false,
    stepSteering: true,
    prompt: { image: false, audio: false, embeddedContext: false },
  }
  const runtime = { init: { capabilities }, connection }
  const file = sessionsFile(dir, () => {})
  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      offersFullAccess: () => true,
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities, limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      name: () => 'Agent',
      signedIn: () => {},
      sessionActivityChanged: () => {},
      refreshLimits: async () => {},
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
    settings: () => ({ startModes: {}, startedSessions: { reports: null }, ...settings }) as never,
    timings: { cancelFallbackMs: 20 },
    botChatCeiling: () => 'full',
    botChatLevel: () => 'full',
    mcp: {
      servers: () => [],
      library: async () => [],
      guide: () => '',
      detached: () => {},
      turnEnded: () => {},
      toolsChanged: (id: string) => toolsChanged.push(id),
    } as never,
    ...deps,
  })
  managers.push(sessions)
  await sessions.load()

  const started = (id: string) =>
    vi.waitFor(() => expect(running.has(`acp-${id}`)).toBe(true), { timeout: 10_000 })
  const end = (id: string, how: End = 'end_turn') => {
    running.get(`acp-${id}`)!(how)
    running.delete(`acp-${id}`)
  }
  const finish = async (id: string) => {
    end(id)
    await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
  }
  /** Runs a turn a message starts, and gives what `look` sees while it runs. */
  const during = async <T>(id: string, send: () => Promise<unknown>, look: () => T): Promise<T> => {
    await send()
    await started(id)
    const seen = look()
    await finish(id)
    return seen
  }
  const text = [{ type: 'text' as const, text: 'Go on' }]
  /** A message of the user's own, unless `options` say otherwise. */
  const say = (
    id: string,
    options: {
      from?: FromSession
      channel?: FromChannel
      kettu?: true
      source?: TurnSource
    } = { source: 'user' },
  ) => sessions.queue(id, text, undefined, undefined, undefined, options)
  const tell = (id: string, from: FromSession) => sessions.sendFromTool(id, 'Go on', from, false)
  const decisions = (id: string, actions: readonly GateAction[]) => [
    ...new Set(actions.map((action) => sessions.gate(id, action))),
  ]
  const access = (id: string) => () => ({
    origin: sessions.turnOrigin(id),
    tier: sessions.accessTier(id),
    full: sessions.isSessionFullAccess(id),
    always: decisions(id, ALWAYS_ASKED),
    rest: decisions(id, FOR_THE_OWNER),
    alone: decisions(id, FOR_THE_OWNER_ALONE),
    direct: sessions.directConfigAccess(id),
  })
  const effect = (id: string, ...effects: MapperEffect[]) =>
    targets.get(`acp-${id}`)!.apply({ patches: [], effects })
  /** Stops the running turn, which the agent answers only once what this gives is called. */
  const stop = async (id: string) => {
    const answer = running.get(`acp-${id}`)!
    running.delete(`acp-${id}`)
    await sessions.cancel(id)
    await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
    return () => answer('end_turn')
  }
  /** The agent tells of its team, one member of which is in `state`. */
  const team = (id: string, state: SwarmMemberState) => {
    const members = [{ role: 'worker', state }]
    const swarm = { members, posts: [] } as unknown as SwarmSnapshot
    const patches: Patch[] = [{ op: 'session.update', changes: { swarm } }]
    targets.get(`acp-${id}`)!.apply({ patches, effects: [] })
  }
  /** The agent asks before a tool call in the session's turn; gives the request's id. */
  const asks = async (id: string) => {
    const tool = {
      kind: 'tool' as const,
      id: 'tool-1',
      title: 'Look around',
      toolKind: 'other' as const,
      status: 'pending' as const,
      content: [],
      locations: [],
      permission: null,
      permissionResult: null,
    }
    const request = {
      toolCallId: 'call-1',
      toolEntryId: 'tool-1',
      output: { patches: [{ op: 'entry.add' as const, entry: tool }], effects: [] },
      options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' as const }],
    }
    void targets
      .get(`acp-${id}`)!
      .requestPermission(request, new AbortController().signal)
      .then((answer) => {
        if (answer === 'cancelled') return
        targets.get(`acp-${id}`)?.apply({
          patches: [{ op: 'entry.update', id: 'tool-1', changes: { status: 'completed' } }],
          effects: [],
        })
      })
    return vi.waitFor(() => {
      const [asked] = sessions.pendingRequests(id)
      expect(asked).toBeDefined()
      return asked!.id
    })
  }
  /** What the agent's connection writes to in the session. */
  const target = (id: string) => targets.get(`acp-${id}`)!
  return {
    sessions,
    file,
    during,
    started,
    end,
    finish,
    stop,
    say,
    tell,
    decisions,
    access,
    effect,
    team,
    untold,
    asks,
    target,
    given,
    connection,
    toolsChanged,
  }
}

const from = (sessionId: string): FromSession => ({ sessionId, title: sessionId, report: false })

describe('one-time Routine creation while the owner is receiving Bot work reports', () => {
  const full = 'agent-full-access'
  const once = { kind: 'once', at: '2030-01-01T09:00' }
  const bot = {
    id: 'bot-1',
    name: 'Ops',
    handle: 'ops',
    agentId: 'codex',
    model: null,
    effort: null,
  } as const
  const other = { ...bot, id: 'bot-2', handle: 'second' }
  const now = () => 1_700_000_000_000
  let file: ReturnType<typeof routinesFile>

  afterEach(async () => {
    await file?.flush()
  })

  async function chat(
    mode = full,
    source: TurnSource = 'user',
    workOver: Partial<SessionRecord> = {},
  ) {
    const main = record('chat', mode, {
      origin: 'bot_main',
      agentId: 'codex',
      botModeChosen: true,
      bot: { botId: bot.id, role: 'main' },
    })
    const work = record('job', full, {
      origin: 'bot_work',
      bot: { ...botRef('main'), requestId: 'req' },
      received: 'owner',
      ...workOver,
    })
    const second = record('job-2', full, {
      origin: 'bot_work',
      bot: { ...botRef('main'), requestId: 'req-2' },
      received: 'owner',
    })
    const access = { paused: false }
    const grant = vi.fn(
      (id, session, request) =>
        id === bot.id &&
        ((session === 'job' && request === 'req') || (session === 'job-2' && request === 'req-2')),
    )
    const h = await setup(
      [main, work, second],
      { strictPermissions: true },
      {
        botChatName: () => ({ main: true }),
        // The configured default can be lower than the mode the owner picked in this chat.
        botChatLevel: () => 'commands',
        botPaused: () => access.paused,
        botWorkHasFullAccess: grant,
      },
    )
    const { sessions } = h
    const ask = vi.fn(() => null)
    file = routinesFile(dir, () => {})
    const save = vi.spyOn(file, 'save')
    const schedule = vi.fn(() => 1)
    const changed = vi.fn()
    const otherEvent = vi.fn()
    const resolveProject = vi.fn(async (folder: string) => folder)
    const manager = new RoutinesManager({
      userDataPath: dir,
      file,
      threads: null,
      sessions: {
        createRun: vi.fn(),
        cancel: vi.fn(),
        delete: vi.fn(),
        has: () => false,
        summary: () => null,
      },
      agents: {
        limits: () => [],
        modelOption: () => undefined,
        readLimits: vi.fn(),
        name: () => 'Codex',
      },
      events: {
        changed,
        run: otherEvent,
        removed: otherEvent,
        working: otherEvent,
        attention: otherEvent,
        paused: otherEvent,
      },
      log: () => {},
      resolveProject,
      clock: { now, setTimeout: schedule, clearTimeout: vi.fn() },
    })
    await manager.load()
    manager.start()
    schedule.mockClear()
    const create = vi.fn(manager.create.bind(manager))
    const update = vi.fn()
    const remove = vi.fn()
    const receipt = vi.fn(() => 'receipt')
    const lookup = vi.fn(async () => [bot, other])
    const sessionBot = vi.fn((): string => bot.id)
    const tools = new RoutineTools({
      agents: () => [{ id: 'codex', name: 'Codex' } as AgentStatus],
      sessionAgent: () => 'codex',
      sessionProject: () => null,
      sessionBot,
      agentOptions: () => null,
      readOptions: vi.fn(),
      project: async (p) => p,
      listBots: lookup,
      holdOf: (id) => sessions.routineHold(id),
      list: () => manager.list(),
      create,
      update,
      runNow: vi.fn(),
      delete: remove,
      ask,
      settle: vi.fn(),
      recordApplied: receipt,
      gate: (id, action) => sessions.gate(id, action),
      directApply: (id) => sessions.directConfigAccess(id),
      routineCreateTurn: (id) => sessions.routineCreateTurn(id),
      now,
    })
    const call = (over: object = {}) =>
      tools.call({ sessionId: 'chat', project: '' }, CREATE_ROUTINE, {
        prompt: 'Check progress',
        schedule: once,
        ...over,
      })
    const report = async (source: TurnSource, mark: Partial<FromSession> = {}) => {
      const sender: FromSession = {
        sessionId: 'job',
        title: 'Job',
        turnOrigin: 'owner',
        ceiling: null,
        ended: { agent: 'Codex', completedAt: 300, stopReason: 'end_turn' },
        ...mark,
      }
      const count = async () =>
        (await sessions.snapshot('chat')).entries.filter((e) => e.kind === 'user' && e.from?.ended)
          .length
      const before = await count()
      await h.say('chat', { kettu: true, source, from: sender })
      await vi.waitFor(async () => expect(await count()).toBe(before + 1), { timeout: 5000 })
    }
    await h.say('chat', { source, ...(source !== 'user' ? { kettu: true } : {}) })
    await h.started('chat')
    const checkWrites = async (count: number) => {
      await file.flush()
      expect(save).toHaveBeenCalledTimes(count)
      expect(schedule).toHaveBeenCalledTimes(count)
      expect(changed).toHaveBeenCalledTimes(count)
      expect(otherEvent).not.toHaveBeenCalled()
      expect((await manager.list()).routines).toHaveLength(count)
      expect((await routinesFile(dir, () => {}).load()).routines).toHaveLength(count)
    }
    const duringResolution = async (folder: string, change: () => void | Promise<void>) => {
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      resolveProject.mockImplementation(async (path) => {
        if (path === folder) await held
        return path
      })
      const result = call({ project: repo, readRoots: [dir] })
      try {
        await vi.waitFor(() => expect(resolveProject).toHaveBeenCalledWith(folder))
        expect(save).not.toHaveBeenCalled()
        await change()
      } finally {
        release()
      }
      return result
    }
    return {
      ...h,
      grant,
      report,
      call,
      create,
      receipt,
      ask,
      lookup,
      checkWrites,
      duringResolution,
      sessionBot,
      access,
      tools,
      manager,
      update,
      remove,
    }
  }

  it('saves and schedules exactly once after the last directory resolves', async () => {
    const h = await chat()
    await h.report('own_report')
    const result = await h.duringResolution(dir, () => {})
    expect(result.isError).toBeUndefined()
    await h.checkWrites(1)
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.receipt).toHaveBeenCalledOnce()
    await h.finish('chat')
  })

  it.each(['revoked', 'paused', 'mode', 'turn', 'bot', 'external', 'earlier grant'] as const)(
    'does not store or schedule when authority changes during directory resolution (%s)',
    async (reason) => {
      const h = await chat()
      await h.report('own_report')
      const result = await h.duringResolution(reason === 'revoked' ? repo : dir, async () => {
        if (reason === 'revoked') h.grant.mockReturnValue(false)
        if (reason === 'earlier grant') {
          await h.report('own_report', { sessionId: 'job-2' })
          h.grant.mockImplementation((_id, _session, request) => request === 'req-2')
        }
        if (reason === 'paused') h.access.paused = true
        if (reason === 'mode') await h.sessions.setConfigOption('chat', 'mode', 'plan')
        if (reason === 'turn') {
          await h.finish('chat')
          await h.say('chat')
          await h.started('chat')
          await h.report('own_report')
        }
        if (reason === 'bot') h.sessionBot.mockReturnValue(other.id)
        if (reason === 'external')
          await h.report('report', { turnOrigin: 'outside', outside: true, ceiling: 'read' })
      })
      await h.checkWrites(0)
      expect(result.isError).toBe(true)
      expect(h.ask).not.toHaveBeenCalled()
      expect(h.receipt).not.toHaveBeenCalled()
      await h.finish('chat')
    },
  )

  it('keeps the same owner turn when the first trusted report arrives during preparation', async () => {
    const h = await chat()
    h.lookup.mockImplementationOnce(async () => {
      await h.report('own_report')
      return [bot]
    })
    await h.call()
    expect(h.ask).not.toHaveBeenCalled()
    await h.checkWrites(1)
    await h.finish('chat')
  })

  it('rejects a reporting session that received outside text before its grant caught up', async () => {
    const h = await chat()
    await h.report('own_report')
    await h.duringResolution(dir, async () => {
      await h.say('job', {
        kettu: true,
        source: 'report',
        from: {
          ...from('other'),
          turnOrigin: 'outside',
          outside: true,
          ceiling: 'read',
          ended: { agent: 'Codex', stopReason: 'end_turn' },
        },
      })
      await h.started('job')
      expect(h.sessions.workReceived('job')).toBe('outside')
      await h.finish('job')
    })
    await h.checkWrites(0)
    expect(h.ask).not.toHaveBeenCalled()
    await h.finish('chat')
  })

  it.each(['trusted', 'external'] as const)(
    'checks a first %s report arriving inside creation',
    async (source) => {
      const h = await chat()
      await h.duringResolution(dir, () =>
        source === 'trusted'
          ? h.report('own_report')
          : h.report('report', { turnOrigin: 'outside', outside: true, ceiling: 'read' }),
      )
      await h.checkWrites(source === 'trusted' ? 1 : 0)
      expect(h.ask).not.toHaveBeenCalled()
      await h.finish('chat')
    },
  )

  it('asks if an external message follows a trusted report during preparation', async () => {
    const h = await chat()
    await h.report('own_report')
    h.lookup.mockImplementationOnce(async () => {
      await h.report('report', { turnOrigin: 'outside', outside: true, ceiling: 'read' })
      return [bot]
    })
    await h.call()
    expect(h.ask).toHaveBeenCalledOnce()
    await h.checkWrites(0)
    await h.finish('chat')
  })

  it('does not extend the exception to another Bot, updates or deletion', async () => {
    const h = await chat()
    await h.report('own_report')
    await h.call()
    const routine = (await h.manager.list()).routines[0]!.id
    const caller = { sessionId: 'chat', project: '' }
    await h.call({ bot: other.id })
    await h.tools.call(caller, UPDATE_ROUTINE, { routine, name: 'Changed' })
    await h.tools.call(caller, DELETE_ROUTINE, { routine })
    expect(h.ask).toHaveBeenCalledTimes(3)
    expect(h.update).not.toHaveBeenCalled()
    expect(h.remove).not.toHaveBeenCalled()
    await h.checkWrites(1)
    await h.finish('chat')
  })

  it('keeps creation alone through verified reports in the same owner turn', async () => {
    const h = await chat()
    expect(h.sessions.gate('chat', 'routine.change')).toBe('allow')
    await h.report('own_report')
    expect(h.sessions.turnOrigin('chat')).toBe('owner')
    expect(h.sessions.workOrigin('chat')).toBe('report')
    expect(h.sessions.actsForUser('chat')).toBe(false)
    expect(h.sessions.directConfigAccess('chat')).toBe(false)
    expect(h.decisions('chat', FOR_THE_OWNER_ALONE)).toEqual(['default'])
    for (let i = 0; i < 3; i++) await h.call({ name: 'Check ' + i })
    expect(h.create).toHaveBeenCalledTimes(3)
    expect(h.receipt).toHaveBeenCalledTimes(3)
    expect(h.ask).not.toHaveBeenCalled()
    await h.call({ bot: null })
    await h.call({ schedule: { kind: 'every', minutes: 60 } })
    expect(h.ask).toHaveBeenCalledTimes(2)
    expect(h.create).toHaveBeenCalledTimes(3)
    await h.finish('chat')
    expect(h.sessions.routineCreateTurn('chat')).toBeUndefined()
  })

  it('requires the grant for a verified continuation through the last lookup', async () => {
    const h = await chat(full, 'user', { received: 'continued' })
    await h.report('report', { turnOrigin: 'continued' })
    expect(h.sessions.workOrigin('chat')).toBe('continued')
    await h.call()
    expect(h.create).toHaveBeenCalledOnce()
    h.lookup.mockImplementationOnce(async () => {
      h.grant.mockReturnValue(false)
      return [bot]
    })
    await h.call()
    expect(h.create).toHaveBeenCalledOnce()
    expect(h.ask).toHaveBeenCalledOnce()
    await h.finish('chat')
  })

  it('does not borrow a grant that was missing when the report arrived', async () => {
    const h = await chat()
    h.grant.mockReturnValue(false)
    await h.report('own_report')
    h.grant.mockReturnValue(true)
    await h.report('own_report')
    await h.call()
    expect(h.ask).toHaveBeenCalledOnce()
    expect(h.create).not.toHaveBeenCalled()
    await h.finish('chat')
  })

  it('asks when another caller can use the tools alongside the owner', async () => {
    const h = await chat()
    await h.report('own_report')
    h.untold.may = true
    await h.call()
    expect(h.ask).toHaveBeenCalledOnce()
    expect(h.create).not.toHaveBeenCalled()
    await h.finish('chat')
  })

  it.each([
    ['unknown', 'report', { turnOrigin: undefined }],
    ['unattended', 'report', { turnOrigin: 'unattended' }],
    ['external', 'report', { turnOrigin: 'outside', outside: true, ceiling: 'read' }],
    ['a channel', 'own_report', { turnOrigin: 'owner_channel' }],
    ['no sender', 'own_report', { sessionId: '' }],
    ['a remote sender', 'own_report', { hostId: 'elsewhere' }],
    ['an ordinary session', 'session', {}],
    ['a plugin', 'plugin', {}],
    ['a notice', 'notice', {}],
  ] as const)('does not regain permission after %s joins', async (_what, source, mark) => {
    const h = await chat()
    await h.report(source, mark)
    await h.report('own_report')
    await h.call()
    expect(h.create).not.toHaveBeenCalled()
    expect(h.ask).toHaveBeenCalledOnce()
    await h.finish('chat')
  })

  it.each([
    ['a different Bot', { bot: { ...botRef('main'), botId: 'other', requestId: 'req' } }],
    ['external text', { received: 'outside' }],
    ['unknown history', { received: undefined }],
  ] as const)('checks the reporting work itself for %s', async (_what, work) => {
    const h = await chat(full, 'user', work)
    await h.report('own_report')
    await h.call()
    expect(h.ask).toHaveBeenCalledOnce()
    expect(h.create).not.toHaveBeenCalled()
    await h.finish('chat')
  })

  it.each([
    [full, 'own_report'],
    [full, 'agent'],
    [full, 'resume'],
    ['agent', 'user'],
    ['read-only', 'user'],
  ] as const)('keeps the boundary for a %s turn started by %s', async (mode, source) => {
    const h = await chat(mode, source)
    await h.report('own_report')
    await h.call()
    expect(h.ask).toHaveBeenCalledOnce()
    expect(h.create).not.toHaveBeenCalled()
    await h.finish('chat')
  })

  it('does not carry permission into a new turn or across a pending mode change', async () => {
    const h = await chat()
    await h.report('own_report')
    h.lookup.mockImplementationOnce(async () => {
      await h.finish('chat')
      await h.say('chat')
      await h.started('chat')
      await h.report('own_report')
      return [bot]
    })
    await h.call()
    expect(h.ask).toHaveBeenCalledOnce()
    await h.sessions.setConfigOption('chat', 'mode', 'plan')
    await h.call()
    expect(h.ask).toHaveBeenCalledTimes(2)
    expect(h.create).not.toHaveBeenCalled()
    await h.finish('chat')
  })
})

describe('the Full access tier of delegated work', () => {
  it('keeps the owner path for an old session without a work origin', async () => {
    const { sessions } = await setup([record('mine', FULL)])
    expect(sessions.workOrigin('mine')).toBeUndefined()
    expect(sessions.accessTier('mine')).toBe('full')
    const lookup = vi.spyOn(sessions, 'workOrigin')
    expect(sessions.accessTier('missing')).toBe('ask')
    expect(lookup).not.toHaveBeenCalled()
  })

  it('checks the mode, channel, origin and session lifetime independently', async () => {
    const child = { startedBy: 'mine', workOrigin: 'routine' } as const
    const h = await setup([
      record('mine', FULL, { workOrigin: 'owner' }),
      record('part', FULL, child),
      record('lower', AUTO, child),
      record('unverified', FULL, { ...child, workOrigin: 'continued' }),
      record('step', FULL, { origin: 'task', workOrigin: 'owner' }),
      record('agent', FULL, { origin: 'subagent', parentId: 'mine' }),
    ])
    const tier = (id: string) => h.sessions.accessTier(id)
    expect(tier('part')).toBe('full')
    for (const id of ['lower', 'step', 'agent', 'unverified']) expect(tier(id), id).toBe('ask')
    await h.say('part', { source: 'routine' })
    await h.started('part')
    const { live } = h.sessions as unknown as { live: Map<string, Live> }
    const part = live.get('part')!
    const { record: current } = part
    expect(tier('part')).toBe('full')
    for (const key of ['closing', 'removing', 'channelTurn'] as const) {
      part[key] = true
      expect(tier('part'), key).toBe('ask')
      part[key] = false
    }
    part.routineScope = { level: 'read', web: false }
    expect(tier('part')).toBe('ask')
    part.routineScope = null
    for (const origin of ['outside', 'owner_channel', 'unattended'] as const) {
      current.workOrigin = origin
      expect(tier('part'), origin).toBe('ask')
    }
    delete current.workOrigin
    expect(tier('part')).toBe('ask')
    await h.finish('part')
  })

  it('asks as soon as a switch away from Full access is pending', async () => {
    const part = record('part', FULL, { startedBy: 'mine' })
    const h = await setup([part], {}, { nextMode: AUTO })
    await h.say('part', { source: 'routine' })
    await h.started('part')
    expect(h.sessions.surfaceAccessOf('part').fullAccess).toBe(true)
    expect(h.sessions.workOrigin('part')).toBe('routine')
    expect(h.sessions.accessTier('part')).toBe('ask')
    await h.finish('part')
  })

  it('keeps the original check deadline across a disconnect until the next turn', async () => {
    const bot = { ...botRef('main'), homeHostId: 'home', requestId: 'job' }
    const work = record('work', FULL, { origin: 'bot_work', bot, received: 'owner' })
    let connected = true
    const h = await setup([work], {}, { botHomeConnected: () => connected })
    const { sessions } = h
    const check = () => sessions.summary('work').botGrantCheck
    const use = () => sessions.withHomeGrant('work', true, async () => sessions.accessTier('work'))
    await h.say('work')
    await h.started('work')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const first = use()
      const id = check()
      expect(id).toBeTruthy()
      vi.advanceTimersByTime(2_000)
      connected = false
      sessions.portClosed('home')
      const manager = sessions as unknown as { touch(id: string): void }
      manager.touch('work')
      vi.advanceTimersByTime(2_999)
      expect(check()).toBe(id)
      vi.advanceTimersByTime(1)
      expect(check()).toBeUndefined()
      expect(await first).toBe('ask')
      connected = true
      const retry = use()
      expect(check()).toBeUndefined()
      expect(await retry).toBe('ask')
    } finally {
      vi.useRealTimers()
    }
    await h.finish('work')
    await h.say('work')
    await h.started('work')
    const next = use()
    expect(check()).toBeTruthy()
    sessions.botWorkFullAccess('work', check()!, true, 'home')
    expect(await next).toBe('full')
    connected = false
    sessions.portClosed('home')
    connected = true
    const again = use()
    expect(check()).toBeTruthy()
    sessions.botWorkFullAccess('work', check()!, false, 'home')
    expect(await again).toBe('ask')
    await h.finish('work')
  })

  it.each(['outside message', 'pending mode', 'turn change'])(
    'discards a remote reply on %s',
    async (change) => {
      const bot = { ...botRef('main'), homeHostId: 'home', requestId: 'job' }
      const work = record('work', FULL, { origin: 'bot_work', bot, received: 'owner' })
      const h = await setup([work], {}, { botHomeConnected: () => true })
      await h.say('work')
      await h.started('work')
      const { sessions } = h
      const waiting = sessions.withHomeGrant('work', true, async () => sessions.accessTier('work'))
      const id = sessions.summary('work').botGrantCheck
      expect(id).toBeTruthy()
      if (change === 'outside message') {
        const sender: FromSession = { ...from('chat'), outside: true, ceiling: 'full' }
        expect(await h.tell('work', sender)).toEqual({ delivered: 'steered' })
        expect(sessions.workReceived('work')).toBe('outside')
      } else if (change === 'pending mode') {
        const { live } = sessions as unknown as { live: Map<string, Live> }
        const mode = live.get('work')!.thread.session.config.find((o) => o.category === 'mode')!
        mode.pending = { value: AUTO, wait: 'restarting' }
      } else {
        await h.finish('work')
        await h.say('work')
        await h.started('work')
      }
      sessions.botWorkFullAccess('work', id!, true, 'home')
      expect(await waiting).toBe('ask')
      expect(sessions.summary('work').botGrantCheck).toBeUndefined()
      await h.finish('work')
    },
  )

  it('requires a local Bot grant, a full turn and trusted history on every call', async () => {
    const bot = botRef('main')
    const work = record('work', FULL, { origin: 'bot_work', bot, received: 'owner' })
    const h = await setup([work], {}, { botWorkHasFullAccess: () => true })
    await h.say('work')
    await h.started('work')
    const { live } = h.sessions as unknown as { live: Map<string, Live> }
    const run = live.get('work')!
    const { record: current } = run
    const tier = () => h.sessions.accessTier('work')
    expect(tier()).toBe('full')
    run.botTurn = true
    expect(tier()).toBe('ask')
    run.botTurn = false
    current.botTurnRestore = { optionId: 'mode', value: FULL, applied: AUTO }
    expect(tier()).toBe('ask')
    delete current.botTurnRestore
    current.bot = { ...bot, homeHostId: 'other' }
    expect(tier()).toBe('ask')
    delete current.bot
    expect(tier()).toBe('ask')
    current.bot = bot
    delete current.botFullAccessTurn
    expect(tier()).toBe('ask')
    current.botFullAccessTurn = true
    expect(tier()).toBe('full')
    for (const origin of ['outside', 'owner_channel', 'unattended'] as const) {
      current.received = origin
      expect(tier(), origin).toBe('ask')
    }
    delete current.received
    expect(tier()).toBe('ask')
    await h.finish('work')
  })
})

describe('who a Full access session works for (#9132)', () => {
  it('follows each turn of one group chat, whoever wrote the one before', async () => {
    const group = record('group', FULL, {
      origin: 'bot_main',
      botModeChosen: true,
      bot: { ...botRef('main'), role: 'main' },
    })
    const h = await setup([group])
    const look = h.access('group')
    const channel = () => h.say('group', { channel: GROUP })

    expect(await h.during('group', channel, look)).toEqual(others('outside'))
    expect(await h.during('group', () => h.say('group'), look)).toEqual(OWNER)
    expect(await h.during('group', channel, look)).toEqual(others('outside'))
    expect(look()).toEqual(others('outside'))
  })

  it('is never for a chat a channel opened, whoever writes there', async () => {
    const chat = record('chat', FULL, {
      origin: 'bot_main',
      botModeChosen: true,
      bot: { ...botRef('channel'), role: 'main' },
    })
    const h = await setup([chat])
    const look = h.access('chat')
    expect(look()).toEqual(others('outside'))
    expect(await h.during('chat', () => h.say('chat'), look)).toEqual(others('owner'))
  })

  it.each([
    ['webhook', 'outside'],
    ['channel', 'outside'],
    ['routine', 'unattended'],
    ['main', 'unattended'],
  ] as const)(
    'is never for work of a Bot that a %s set off, whoever writes there',
    async (sourceKind, origin) => {
      const h = await setup([record('work', FULL, { origin: 'bot_work', bot: botRef(sourceKind) })])
      const look = h.access('work')
      expect(look()).toEqual(others(origin))
      const followUp = () => h.say('work', { from: from('') })
      expect(await h.during('work', followUp, look)).toEqual(others(origin))
      expect(await h.during('work', () => h.say('work'), look)).toEqual(others('owner'))
    },
  )

  it('is for the owner in the app and on their paired phone, and in no chat app', async () => {
    const h = await setup([
      record('own', FULL),
      record('bot', FULL, { origin: 'bot_main', botModeChosen: true, bot: botRef('main') }),
    ])
    expect(await h.during('own', () => h.say('own'), h.access('own'))).toEqual(OWNER)
    const text = [{ type: 'text' as const, text: 'Go on' }]
    const phone = { id: 'device-1', name: 'Phone' } as FromDevice
    const paired = () =>
      h.sessions.queue('own', text, undefined, phone, undefined, { source: 'user' })
    expect(await h.during('own', paired, h.access('own'))).toEqual(OWNER)
    expect(await h.during('bot', () => h.say('bot'), h.access('bot'))).toEqual(OWNER)

    const chat = (channel: FromChannel) => () => h.say('bot', { channel })
    expect(await h.during('bot', chat(OWN_CHAT), h.access('bot'))).toEqual(others('owner_channel'))
    // A message its plugin does not call private counts as someone else's.
    const unknown = { ...OWN_CHAT, direct: undefined }
    expect(await h.during('bot', chat(unknown), h.access('bot'))).toEqual(others('outside'))
  })

  it('uses only the current local user message for direct settings changes', async () => {
    const h = await setup([
      record('own', FULL),
      record('bot', FULL, { origin: 'bot_main', botModeChosen: true, bot: botRef('main') }),
      record('child', FULL, { startedBy: 'own' }),
    ])
    const phone = { id: 'device-1', name: 'Phone' }
    for (const id of ['own', 'bot']) {
      const local = () => h.sessions.localSettingsTurn(id)
      const paired = () =>
        h.sessions.queue(id, [{ type: 'text', text: 'Go' }], undefined, phone, undefined, {
          source: 'user',
        })
      expect(local()).toBe(false)
      expect(await h.during(id, paired, local)).toBe(false)
      expect(await h.during(id, () => h.say(id), local)).toBe(true)
      expect(await h.during(id, paired, local)).toBe(false)
      expect(await h.during(id, () => h.say(id, {}), local)).toBe(false)
      expect(await h.during(id, () => h.say(id, { source: 'routine' }), local)).toBe(false)
    }
    expect(
      await h.during(
        'own',
        () => h.tell('own', from('child')),
        () => h.sessions.localSettingsTurn('own'),
      ),
    ).toBe(false)
  })

  it('keeps a paired steer remote until the next local turn', async () => {
    const h = await setup([record('own', FULL)])
    const local = () => h.sessions.localSettingsTurn('own')
    await h.say('own')
    await h.started('own')
    expect(local()).toBe(true)
    const phone = { id: 'device-1', name: 'Phone' }
    const { itemId } = await h.sessions.queue(
      'own',
      [{ type: 'text', text: 'On the phone' }],
      undefined,
      phone,
      undefined,
      { source: 'user' },
    )
    await h.sessions.steer('own', itemId!)
    expect(local()).toBe(false)
    const next = await h.say('own')
    await h.sessions.steer('own', next.itemId!)
    expect(local()).toBe(false)
    await h.finish('own')
    expect(await h.during('own', () => h.say('own'), local)).toBe(true)
  })

  it('is not for unattended turns, though no one outside set them off', async () => {
    const h = await setup([
      record('routine', FULL, {
        origin: 'routine',
        routine: { routineId: 'r-1', runId: 'run-1', trigger: 'schedule', scheduledFor: 1 },
      }),
      record('child', FULL, { startedBy: 'own' }),
      record('remote', FULL, {
        remoteStartedBy: { hostId: 'host-2', hostName: 'Studio', sessionId: 's-9' },
      }),
      record('own', FULL),
    ])
    for (const id of ['routine', 'child', 'remote']) {
      expect(h.access(id)(), id).toEqual(others('unattended'))
    }
    // A report another session sends is not the owner's word either.
    const report = () => h.tell('own', from('child'))
    expect(await h.during('own', report, h.access('own'))).toEqual(others('unattended'))
    expect(await h.during('own', () => h.say('own'), h.access('own'))).toEqual(OWNER)
  })

  it('stays off in the sessions such a turn writes to', async () => {
    const h = await setup([
      record('work', FULL, { origin: 'bot_work', bot: botRef('webhook') }),
      record('next', FULL),
      record('far', FULL),
    ])
    const relay = () => h.tell('next', from('work'))
    expect(await h.during('next', relay, h.access('next'))).toEqual(others('outside'))
    expect(h.access('next')()).toEqual(others('outside'))
    // From another computer the message itself says so.
    const far = { ...from('elsewhere'), hostId: 'host-2', outside: true as const }
    const told = () => h.tell('far', far)
    expect(await h.during('far', told, h.access('far'))).toEqual(others('outside'))
    expect(await h.during('far', () => h.say('far'), h.access('far'))).toEqual(OWNER)
  })

  it('keeps the origin when Kettu carries the turn on, across a restart too', async () => {
    const h = await setup([
      record('bot', FULL, { origin: 'bot_main', botModeChosen: true, bot: botRef('main') }),
    ])
    const look = h.access('bot')
    const group = () => h.say('bot', { channel: GROUP })
    expect(await h.during('bot', group, look)).toEqual(others('outside'))
    const resumed: FromSession = {
      ...from(''),
      event: { kind: 'retried' },
    }
    const retry = () => h.say('bot', { kettu: true, from: resumed })
    expect(await h.during('bot', retry, look)).toEqual(others('outside'))
    await h.sessions.flush()

    const again = await setup([])
    const after = again.access('bot')
    expect(after()).toEqual(others('outside'))
    const carryOn = () => again.say('bot', { kettu: true, from: resumed })
    expect(await again.during('bot', carryOn, after)).toEqual(others('outside'))
    expect(await again.during('bot', () => again.say('bot'), after)).toEqual(OWNER)
  })

  it('stays with the steps of a workflow such a turn started, and the sessions they start', async () => {
    const step = { taskId: 't-1', stepId: 'build', roundId: 'r-1', outside: true as const }
    const h = await setup([
      record('step', FULL, { origin: 'task', task: step }),
      record('child', FULL),
    ])
    const look = h.access('step')
    const kettu = () => h.say('step', { kettu: true })
    expect(look()).toEqual(others('outside'))
    expect(await h.during('step', kettu, look)).toEqual(others('outside'))
    const child = () => h.tell('child', from('step'))
    expect(await h.during('child', child, h.access('child'))).toEqual(others('outside'))
    // The owner's own message there is theirs; what the workflow sends after it is not.
    expect(await h.during('step', () => h.say('step'), look)).toEqual(others('owner'))
    expect(await h.during('step', kettu, look)).toEqual(others('outside'))
    await h.sessions.flush()

    const again = await setup([])
    const after = again.access('step')
    expect(after()).toEqual(others('outside'))
    const carryOn = () => again.say('step', { kettu: true })
    expect(await again.during('step', carryOn, after)).toEqual(others('outside'))
  })

  it('is not for the steps of a workflow the owner started either', async () => {
    const step = { taskId: 't-1', stepId: 'build', roundId: 'r-1' }
    const h = await setup([record('step', FULL, { origin: 'task', task: step })])
    const look = h.access('step')
    const kettu = () => h.say('step', { kettu: true })
    expect(look()).toEqual(others('unattended'))
    expect(await h.during('step', kettu, look)).toEqual(others('unattended'))
    expect(await h.during('step', () => h.say('step'), look)).toEqual(others('owner'))
  })

  it('narrows a running turn that such a message joins, and never widens one', async () => {
    const h = await setup([record('own', FULL)])
    await h.say('own')
    await h.started('own')
    expect(h.sessions.accessTier('own')).toBe('full')
    await h.sessions.sendFromTool('own', 'More', { ...from('x'), outside: true }, false)
    await vi.waitFor(() => expect(h.sessions.accessTier('own')).toBe('ask'))
    await h.sessions.sendFromTool('own', 'More', from('x'), false)
    await vi.waitFor(async () => {
      const { entries } = (await h.sessions.snapshot('own'))!
      expect(entries.filter((entry) => entry.kind === 'user')).toHaveLength(3)
    })
    expect(h.sessions.accessTier('own')).toBe('ask')
    await h.finish('own')
  })

  it('applies no change directly with Strict permissions on', async () => {
    const h = await setup([record('own', FULL)], { strictPermissions: true })
    const own = await h.during('own', () => h.say('own'), h.access('own'))
    expect(own).toEqual({ ...OWNER, direct: false })
  })
})

describe('how high what a turn sends out may go', () => {
  /** Who set off the session's last turn, and the highest level what it sends out may get. */
  const turnOf = (h: Awaited<ReturnType<typeof setup>>, id: string) => () => [
    h.sessions.turnOrigin(id),
    h.sessions.turnCeiling(id),
  ]
  const outside = { ...from('x'), outside: true as const }

  it('is what the message that set it off says, and what the turn it writes on from had', async () => {
    const h = await setup([record('chat', FULL), record('next', FULL)])
    const [chat, next] = [turnOf(h, 'chat'), turnOf(h, 'next')]
    const relay = () => h.tell('next', from('chat'))

    const told = () => h.tell('chat', { ...outside, ceiling: 'write' })
    expect(await h.during('chat', told, chat)).toEqual(['outside', 'write'])
    expect(await h.during('next', relay, next)).toEqual(['outside', 'write'])
    // One that does not say gives none, which counts as the lowest.
    expect(await h.during('chat', () => h.tell('chat', outside), chat)).toEqual([
      'outside',
      undefined,
    ])
    expect(await h.during('next', relay, next)).toEqual(['outside', undefined])
    // The owner's own turns have none, nor do those of what they send on.
    expect(await h.during('chat', () => h.say('chat'), chat)).toEqual(['owner', undefined])
    expect(await h.during('next', relay, next)).toEqual(['unattended', undefined])
  })

  it('is null for a message sent before its session came to be in such a turn', async () => {
    const h = await setup([
      record('chat', FULL),
      record('next', FULL),
      record('hook', FULL, { origin: 'bot_work', bot: botRef('webhook') }),
    ])
    const told = () => h.tell('chat', { ...outside, ceiling: 'write' })
    await h.during('chat', told, () => null)
    const earlier: FromSession = { ...from('chat'), ceiling: null }
    const next = turnOf(h, 'next')
    expect(await h.during('next', () => h.tell('next', earlier), next)).toEqual(['outside', null])
    // Work that someone else opened stays theirs, whoever writes to it.
    const hook = turnOf(h, 'hook')
    expect(await h.during('hook', () => h.tell('hook', earlier), hook)).toEqual([
      'outside',
      undefined,
    ])
  })

  it('goes down with each message that joins the turn, and never up', async () => {
    const h = await setup([record('own', FULL)])
    const own = turnOf(h, 'own')
    await h.say('own')
    await h.started('own')
    const joins = async (message: FromSession, expected: unknown[]) => {
      const { entries } = (await h.sessions.snapshot('own'))!
      await h.sessions.sendFromTool('own', 'More', message, false)
      await vi.waitFor(async () => {
        const now = (await h.sessions.snapshot('own'))!
        expect(now.entries.length).toBeGreaterThan(entries.length)
      })
      expect(own()).toEqual(expected)
    }
    await joins({ ...outside, ceiling: null }, ['outside', null])
    await joins({ ...outside, ceiling: 'commands' }, ['outside', 'commands'])
    await joins({ ...outside, ceiling: 'write' }, ['outside', 'write'])
    await joins({ ...outside, ceiling: 'commands' }, ['outside', 'write'])
    await joins({ ...from('x'), ceiling: null }, ['outside', 'write'])
    await joins(outside, ['outside', undefined])
    await joins({ ...outside, ceiling: 'write' }, ['outside', undefined])
    await h.finish('own')
  })

  it('goes with a message that waits, whatever turn its session is in by then', async () => {
    const h = await setup([record('chat', FULL), record('next', FULL)])
    const told = () => h.tell('chat', { ...outside, ceiling: 'write' })
    await h.during('chat', told, () => null)
    await h.say('next')
    await h.started('next')
    await h.say('next', { from: from('chat') })
    await h.during(
      'chat',
      () => h.say('chat'),
      () => null,
    )
    expect(turnOf(h, 'chat')()).toEqual(['owner', undefined])
    h.end('next')
    await h.started('next')
    expect(turnOf(h, 'next')()).toEqual(['outside', 'write'])
    await h.finish('next')
  })

  it('stays with the turn when Kettu carries it on, across a restart too', async () => {
    const h = await setup([
      record('chat', FULL),
      record('next', FULL),
      record('damaged', FULL, { turnOrigin: 'outside', turnCeiling: 'everything' as never }),
    ])
    expect(turnOf(h, 'damaged')()).toEqual(['outside', undefined])
    const told = (ceiling: FromSession['ceiling']) => ({ ...outside, ceiling })
    await h.during(
      'chat',
      () => h.tell('chat', told('write')),
      () => null,
    )
    await h.during(
      'next',
      () => h.tell('next', told(null)),
      () => null,
    )
    await h.sessions.flush()

    const again = await setup([])
    const chat = turnOf(again, 'chat')
    expect(chat()).toEqual(['outside', 'write'])
    expect(turnOf(again, 'next')()).toEqual(['outside', null])
    const resumed: FromSession = { ...from(''), event: { kind: 'retried' } }
    const carryOn = () => again.say('chat', { kettu: true, from: resumed })
    expect(await again.during('chat', carryOn, chat)).toEqual(['outside', 'write'])
    expect(await again.during('chat', () => again.say('chat'), chat)).toEqual(['owner', undefined])
  })
})

describe('work of a Bot that can do more than the turn that writes to it', () => {
  type Harness = Awaited<ReturnType<typeof setup>>
  const theirs = (ceiling?: BotGrantLevel): FromSession => ({
    ...from('x'),
    outside: true,
    ...(ceiling ? { ceiling } : {}),
  })
  const mine: FromSession = { ...from('x'), ceiling: null }
  /** Work that was given `level`, if anything still says so, in the mode `mode`. */
  const work = (
    id: string,
    mode: string,
    level: BotGrantLevel | null,
    over: Partial<SessionRecord> = {},
  ) =>
    record(id, mode, {
      origin: 'bot_work',
      bot: botRef('main'),
      ...(level ? { botWorkPermission: { level } } : {}),
      ...over,
    })
  const inProject = { bot: { ...botRef('main'), visibility: 'project' as const } }
  /** What was said in the session so far. */
  const heard = async (h: Harness, id: string) =>
    ((await h.sessions.snapshot(id))?.entries ?? []).flatMap((entry) =>
      entry.kind === 'user' ? entry.content.map((part) => (part as { text: string }).text) : [],
    )

  it('keeps full access when reopening Bot work elevated to Kimi auto', async () => {
    const { sessions } = await setup([
      work('job', 'default', 'read', {
        agentId: 'kimi',
        botWorkScope: { level: 'read', web: true },
      }),
    ])
    const switched = await sessions.switchAgentFromTool('job', { agentId: 'kimi', mode: AUTO })
    expect(switched.mode?.id).toBe(AUTO)
    expect(sessions.toolPermission('job')?.level).toBe('read')
    expect(await sessions.lowerBotWork('job', 'full')).toBe(true)
    expect(sessions.toolPermission('job')?.level).toBe('full')
    sessions.shutdown()
    await sessions.flush()

    const reopened = await setup([])
    await reopened.sessions.open('job')
    expect(reopened.target('job')).toBeDefined()
    expect(reopened.sessions.toolPermission('job')?.level).toBe('full')
  })

  it('goes by what the work was given and the mode it is in, whichever is higher', async () => {
    const lowered = { optionId: 'mode', value: FULL, applied: 'default' }
    const records: [SessionRecord, BotGrantLevel][] = [
      [work('given', 'default', 'write'), 'write'],
      [work('planning', 'plan', 'commands'), 'commands'],
      [work('raised', FULL, 'write'), 'full'],
      [work('edits', 'acceptEdits', 'read'), 'write'],
      [work('full', 'default', 'full'), 'full'],
      [work('scoped', 'default', null, { botWorkScope: { level: 'edit', web: false } }), 'write'],
      [
        work('policy', 'default', null, {
          permissionPolicy: { source: 'explicit', level: 'auto' },
        }),
        'commands',
      ],
      [work('lowered', 'default', 'write', { botTurnRestore: lowered }), 'full'],
      [work('unknown', 'default', null), 'full'],
      [work('unread', 'default', 'write', { config: {} }), 'full'],
      [record('part', 'acceptEdits', { startedBy: 'given', parentId: 'given' }), 'write'],
      [record('full-part', FULL, { startedBy: 'given', parentId: 'given' }), 'full'],
    ]
    const h = await setup(records.map(([item]) => item))
    for (const [item, level] of records) {
      expect(await h.sessions.workLevel(item.id), item.id).toBe(level)
      // What its Bot hears on another computer.
      expect((await h.sessions.toolInspectSession(item.id)).workLevel, item.id).toBe(level)
    }
    // The ledger of its Bot may know of more, and the user may pick another mode.
    const again = await setup(
      [work('given', 'default', 'write'), work('own', 'default', 'write', inProject)],
      {},
      {
        botWorkPermission: (id) =>
          id === 'given' ? { level: 'full', scopeLevel: 'commands' } : null,
      },
    )
    expect(await again.sessions.workLevel('given')).toBe('full')
    expect(await again.sessions.workLevel('own')).toBe('write')
    await again.sessions.setConfigOption('own', 'mode', AUTO)
    expect(await again.sessions.workLevel('own')).toBe('commands')

    // Its stored thread knows the mode of one that is not open when its record does not.
    const stored = (mode: string) => {
      const config = [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: mode }]
      const head = { agentId: 'claude-code', acpSessionId: 'acp-unsaid', session: { config } }
      return { head: async () => head } as unknown as NonNullable<SessionManagerDeps['threads']>
    }
    for (const [mode, level] of [
      ['default', 'write'],
      [AUTO, 'commands'],
    ] as const) {
      const unsaid = work('unsaid', mode, 'write', { config: {} })
      const kept = await setup([unsaid], {}, { threads: stored(mode) })
      expect(await kept.sessions.workLevel('unsaid')).toBe(level)
    }
  })

  const bot = { id: 'bot-1', name: 'Dev', level: 'full' as const }
  const go = 'Go on'
  it.each<[string, string, (h: Harness, sender: FromSession) => Promise<unknown>]>([
    ['work', 'a message', (h, sender) => h.sessions.sendFromTool('work', go, sender, false)],
    ['work', 'an urgent one', (h, sender) => h.sessions.sendFromTool('work', go, sender, true)],
    [
      'shared',
      'one from its Bot, in the project',
      (h, sender) => h.sessions.sendFromBot('shared', go, { ...sender, bot }),
    ],
    [
      'part',
      'one to a part of it',
      (h, sender) => h.sessions.sendFromTool('part', go, sender, false),
    ],
    [
      'work',
      'a call or comment that its entry hands on',
      (h, sender) => h.say('work', { from: sender }),
    ],
    [
      'work',
      'another agent’s settings and a message',
      (h, sender) =>
        h.sessions.switchAgentFromTool('work', {
          agentId: 'claude-code',
          mode: 'default',
          text: go,
          from: sender,
        }),
    ],
  ])('takes nothing into %s from such a turn: %s', async (id, _what, send) => {
    const h = await setup([
      work('work', FULL, 'write'),
      work('shared', FULL, 'write', inProject),
      record('part', FULL, { startedBy: 'work', parentId: 'work' }),
      record('x', 'default', { origin: 'bot_main', bot: { ...botRef('channel'), role: 'main' } }),
    ])
    for (const sender of [theirs('commands'), theirs()]) {
      await expect(send(h, sender)).rejects.toMatchObject({ code: 'forbidden' })
    }
    expect(await heard(h, id)).toEqual([])
    expect(await h.sessions.workLevel(id)).toBe('full')
    // What the user set off goes in as ever, though the chat it came from is in another turn by now.
    await h.during(
      id,
      () => send(h, mine),
      () => null,
    )
    expect(await heard(h, id)).toEqual([go])
  })

  it('leaves work it refuses archived, and goes by the mode work comes back in', async () => {
    const h = await setup([work('work', FULL, 'write', { archivedAt: 50 })])
    await expect(h.tell('work', theirs('commands'))).rejects.toMatchObject({ code: 'forbidden' })
    expect(h.sessions.summary('work').archivedAt).toBe(50)

    const changes = await setup([work('back', 'default', 'write')], {}, { nextMode: AUTO })
    expect(await changes.sessions.workLevel('back')).toBe('write')
    const late = changes.tell('back', theirs('write'))
    await expect(late).rejects.toMatchObject({ code: 'forbidden' })
    expect(await changes.sessions.workLevel('back')).toBe('commands')
  })

  it('takes what can do no more than that turn, as part of it', async () => {
    const h = await setup([work('work', 'default', 'write')])
    const seen = () => [h.sessions.turnOrigin('work'), h.sessions.turnCeiling('work')]
    const tell = () => h.tell('work', theirs('write'))
    expect(await h.during('work', tell, seen)).toEqual(['outside', 'write'])
    await expect(h.tell('work', theirs('read'))).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('lowers a running owner turn to outside on steer and refuses once widened', async () => {
    const h = await setup([work('work', 'default', 'write'), record('peer', 'default')])
    await write(h, 'work', 'First')
    await h.started('work')
    expect(h.sessions.turnOrigin('work')).toBe('owner')
    expect(await h.tell('work', theirs('write'))).toEqual({ delivered: 'steered' })
    expect(h.sessions.turnOrigin('work')).toBe('outside')
    expect(h.sessions.turnCeiling('work')).toBe('write')
    expect(h.access('work')()).toEqual(others('outside'))
    // Anything the turn starts or sends out after steering carries the outside origin and ceiling.
    const part = await h.sessions.startFromTool('work', {
      prompt: go,
      options: {},
      report: false,
    })
    expect([
      h.sessions.turnOrigin(part),
      h.sessions.turnCeiling(part),
      h.sessions.accessTier(part),
    ]).toEqual(['outside', 'write', 'ask'])
    await h.finish('work')

    // Once the user widens the work above the ceiling, steering is refused up front.
    await h.sessions.setConfigOption('work', 'mode', FULL)
    await write(h, 'work', 'Second')
    await h.started('work')
    await expect(h.tell('work', theirs('write'))).rejects.toMatchObject({ code: 'forbidden' })
    await expect(h.sessions.sendFromTool('work', go, theirs('write'), true)).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(h.sessions.turnOrigin('work')).toBe('owner')
    expect(h.sessions.pendingInterSessionOf('work')).toEqual([])
    await h.finish('work')
  })

  it('holds a part that work starts for such a turn to that turn', async () => {
    const h = await setup([
      work('full', FULL, 'full', {
        permissionPolicy: { source: 'explicit', level: 'full-access' },
      }),
      work('scoped', 'default', 'commands', { botWorkScope: { level: 'commands', web: false } }),
    ])
    for (const [id, own] of [
      ['full', 'full'],
      ['scoped', 'commands'],
    ] as const) {
      await h.tell(id, mine)
      await h.started(id)
      const start = async (ceiling?: BotGrantLevel) => {
        const options = { ...(ceiling ? { ceiling } : {}), options: {}, report: false }
        const part = await h.sessions.startFromTool(id, { prompt: go, ...options })
        const { sessions } = h
        return [
          await sessions.workLevel(part),
          sessions.turnOrigin(part),
          sessions.turnCeiling(part),
        ]
      }
      expect(await start('write')).toEqual(['write', 'outside', 'write'])
      expect(await start()).toEqual([own, 'unattended', undefined])
      await h.finish(id)
    }
  })

  /** Writes in the session, as the user unless `sender` does. */
  const write = (h: Harness, id: string, words: string, sender?: FromSession) =>
    h.sessions.queue(id, [{ type: 'text', text: words }], undefined, undefined, undefined, {
      ...(sender ? { from: sender } : {}),
    })
  /** What waits in the session's queue, and whether that is paused. */
  const queued = async (h: Harness, id: string) => {
    const { queue, queuePaused } = (await h.sessions.snapshot(id))!.session
    return [queue.map((item) => (item.content[0] as { text: string }).text), queuePaused]
  }

  it('leaves what waited there to the user once they let it do more', async () => {
    const h = await setup(
      [work('work', 'default', 'write'), record('part', 'default', { startedBy: 'work' })],
      {},
      { steers: false },
    )
    await write(h, 'part', 'First')
    await h.started('part')
    const wait = (words: string, sender: FromSession) =>
      h.sessions.sendFromTool('part', words, sender, false)
    expect(await wait('Theirs', theirs('write'))).toEqual({ delivered: 'queued' })
    expect(await wait('Mine', mine)).toEqual({ delivered: 'queued' })
    await h.sessions.setConfigOption('part', 'mode', FULL)
    h.end('part')
    await h.started('part')
    expect(await heard(h, 'part')).toEqual(['First', 'Mine'])
    expect(h.sessions.pendingInterSessionOf('part')).toEqual([])
    await h.finish('part')
    expect(await queued(h, 'part')).toEqual([['Theirs'], true])

    // They send it on, and it is still theirs.
    await h.sessions.resumeQueue('part')
    await h.started('part')
    expect(await heard(h, 'part')).toEqual(['First', 'Mine', 'Theirs'])
    const { sessions } = h
    expect([sessions.turnOrigin('part'), sessions.turnCeiling('part')]).toEqual([
      'outside',
      'write',
    ])
    await h.finish('part')
    expect(await queued(h, 'part')).toEqual([[], false])
  })

  it('holds nothing else up with what it leaves to them', async () => {
    const h = await setup([work('work', 'default', 'write')], {}, { steers: false })
    const goesOnWith = async (words: string) => {
      h.end('work')
      await h.started('work')
      expect((await heard(h, 'work')).at(-1)).toBe(words)
    }
    await write(h, 'work', 'First')
    await h.started('work')
    await write(h, 'work', 'Theirs', theirs('write'))
    await write(h, 'work', 'Second')
    const { itemId } = await write(h, 'work', 'Theirs too', theirs('write'))
    await h.sessions.setConfigOption('work', 'mode', FULL)
    await goesOnWith('Second')
    await h.finish('work')
    expect(await queued(h, 'work')).toEqual([['Theirs', 'Theirs too'], true])

    // What comes later goes in as ever, also while it works.
    await write(h, 'work', 'Third')
    await h.started('work')
    await write(h, 'work', 'Fourth', mine)
    expect(await queued(h, 'work')).toEqual([['Fourth', 'Theirs', 'Theirs too'], false])
    await goesOnWith('Fourth')
    await h.sessions.sendNow('work', itemId!)
    await goesOnWith('Theirs too')
    await h.finish('work')
    expect(await queued(h, 'work')).toEqual([['Theirs'], true])
  })

  it('takes what they send now, also when the turn was about to end', async () => {
    const h = await setup([work('work', 'default', 'write')], {}, { steers: 'late' })
    await write(h, 'work', 'First')
    await h.started('work')
    for (const [words, send] of [
      ['Theirs', 'sendNow'],
      ['Theirs too', 'steer'],
    ] as const) {
      await h.sessions.setConfigOption('work', 'mode', 'default')
      const { itemId } = await write(h, 'work', words, theirs('write'))
      await h.sessions.setConfigOption('work', 'mode', FULL)
      await h.sessions[send]('work', itemId!)
      h.end('work')
      await h.started('work')
      expect((await heard(h, 'work')).at(-1)).toBe(words)
    }
    await h.finish('work')
  })

  it('leaves to them what waited since a stop too', async () => {
    const h = await setup([work('work', 'default', 'write')], {}, { steers: false })
    await write(h, 'work', 'First')
    await h.started('work')
    await h.sessions.sendFromTool('work', 'Theirs', theirs('write'), false)
    await h.sessions.cancel('work')
    h.end('work', 'cancelled')
    await vi.waitFor(() => expect(h.sessions.summary('work').status).toBe('ready'))
    await h.sessions.setConfigOption('work', 'mode', FULL)
    await h.sessions.sendFromTool('work', 'Mine', mine, false)
    await h.started('work')
    expect(await heard(h, 'work')).toEqual(['First', 'Mine'])
    await h.finish('work')
    expect(await queued(h, 'work')).toEqual([['Theirs'], true])
  })

  it('sends none of that when it goes on by itself after a limit', async () => {
    const [content, from] = [[{ type: 'text' as const, text: 'Theirs' }], theirs('write')]
    const limited = work('work', FULL, 'write', {
      queue: [{ id: 'theirs', content, at: 1, from }],
      lastTurn: {
        reason: 'limit',
        endedAt: 1,
        limit: { window: '5h', label: '5-hour', account: 'Agent', resetsAt: 1 },
        continuesAt: 1,
      },
    })
    // Its clock runs ahead, past the time it would wait.
    let clock = Date.now()
    const now = () => (clock += 20_000)
    // Each clock read advances 20s. Keep the idle timer out of the simulated reset window.
    const h = await setup(
      [limited],
      { continueAfterLimit: true },
      { now, timings: { releaseHiddenMs: 3600000 } },
    )
    await h.started('work')
    expect(await heard(h, 'work')).toEqual([expect.stringMatching(/^The plan limit .* has reset/)])
    await h.finish('work')
    expect(await queued(h, 'work')).toEqual([['Theirs'], true])
  })

  it('goes on after a limit as part of the same turn, though the user let it do more', async () => {
    const minute = 60_000
    let clock = 1_800_000_000_000
    const settings = { continueAfterLimit: true }
    const h = await setup([work('work', 'default', 'write')], settings, { now: () => clock })
    const turn = () => [h.sessions.turnOrigin('work'), h.sessions.turnCeiling('work')]
    await h.tell('work', theirs('write'))
    await h.started('work')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      h.end('work', new AgentRequestError('agent_error', 'You have hit your session limit'))
      await vi.waitFor(() => expect(h.sessions.summary('work').lastTurn?.reason).toBe('failed'))
      const limit = { window: '5h', label: '5-hour', resetsAt: clock + minute } as PlanLimit
      h.sessions.turnLimited('work', { name: 'Agent' } as AgentStatus, limit)
      const stopped = { reason: 'limit', continuesAt: limit.resetsAt }
      expect(h.sessions.summary('work').lastTurn).toMatchObject(stopped)
      await h.sessions.setConfigOption('work', 'mode', FULL)
      clock += 2 * minute
      await vi.advanceTimersByTimeAsync(2 * minute)
      await h.started('work')
    } finally {
      vi.useRealTimers()
    }
    expect((await heard(h, 'work')).at(-1)).toMatch(/^The plan limit .* has reset/)
    expect(await h.sessions.workLevel('work')).toBe('full')
    expect(turn()).toEqual(['outside', 'write'])
    await h.finish('work')
  })

  /** The session's turn does nothing but wait for a task that runs in the background. */
  const waits = (h: Harness, id: string) =>
    h.target(id).apply({ patches: [], effects: [{ kind: 'waitingBackground', waiting: true }] })

  it('goes past that while it waits on a background task too', async () => {
    const h = await setup([work('work', 'default', 'write')])
    await write(h, 'work', 'First')
    await h.started('work')
    await write(h, 'work', 'Theirs', theirs('write'))
    await h.sessions.setConfigOption('work', 'mode', FULL)
    waits(h, 'work')
    expect(await heard(h, 'work')).toEqual(['First'])

    await write(h, 'work', 'Second')
    expect(await heard(h, 'work')).toEqual(['First', 'Second'])
    waits(h, 'work')
    h.target('work').send('Third')
    await vi.waitFor(async () =>
      expect(await heard(h, 'work')).toEqual(['First', 'Second', 'Third']),
    )
    waits(h, 'work')
    expect(await h.sessions.sendFromKettu('work', 'Fourth')).toBe('steered')
    expect(await queued(h, 'work')).toEqual([['Theirs'], false])
    await h.finish('work')
    expect(await queued(h, 'work')).toEqual([['Theirs'], true])
  })

  it.each<[string, (h: Harness) => Promise<unknown>]>([
    ['its queue', (h) => write(h, 'work', 'Theirs', theirs('write'))],
    ['line', (h) => h.sessions.sendFromTool('work', 'Theirs', theirs('write'), false)],
  ])('tells the user of its reply though that waits in %s', async (_where, leave) => {
    const attention = vi.fn()
    const events = new Proxy({} as SessionEvents, {
      get: (_events, name) => (name === 'attention' ? attention : () => {}),
    })
    const h = await setup([work('work', 'default', 'write')], {}, { events, steers: 'late' })
    await write(h, 'work', 'First')
    await h.started('work')
    await leave(h)
    await h.sessions.setConfigOption('work', 'mode', FULL)
    const reply = {
      kind: 'agent' as const,
      id: 'reply',
      markdown: 'So far',
      attachments: [],
      streaming: false,
    }
    h.target('work').apply({ patches: [{ op: 'entry.add', entry: reply }], effects: [] })
    waits(h, 'work')
    expect(attention).toHaveBeenCalledTimes(1)
    expect(await queued(h, 'work')).toEqual([['Theirs'], false])
    await h.finish('work')
  })

  it('makes no room in a full context for what does not go in', async () => {
    const h = await setup([work('work', 'default', 'write')], {}, { steers: false })
    await write(h, 'work', 'First')
    await h.started('work')
    await write(h, 'work', 'Theirs', theirs('write'))
    await h.sessions.sendFromTool('work', 'Theirs too', theirs('write'), false)
    await h.sessions.setConfigOption('work', 'mode', FULL)
    const changes = {
      commands: [{ name: 'compact', description: '' }],
      usage: { used: 200, size: 200, cost: null, tokens: null },
    }
    h.target('work').apply({ patches: [{ op: 'session.update', changes }], effects: [] })
    await h.finish('work')
    expect(await queued(h, 'work')).toEqual([['Theirs', 'Theirs too'], true])
  })

  it('hears how what it started is doing, whoever set that off', async () => {
    const h = await setup([work('work', FULL, 'full')], {}, { steers: false })
    const ended = { agent: 'claude-code', stopReason: 'end_turn' as const }
    const report = () => h.say('work', { kettu: true, from: { ...theirs('read'), ended } })
    const event = { kind: 'work_stall' as const, minutes: 5 }
    const tell = (text: string) =>
      h.sessions.deliverBotReport('work', text, { ...theirs('read'), event })
    await h.say('work')
    await h.started('work')
    await tell('It has gone quiet')
    h.end('work')
    await h.started('work')
    expect(await heard(h, 'work')).toEqual([go, 'It has gone quiet'])
    await report()
    h.end('work')
    await h.started('work')
    expect(await heard(h, 'work')).toHaveLength(3)
    await h.finish('work')
    // It hears of that at once while it does nothing.
    await report()
    await h.started('work')
    expect(await heard(h, 'work')).toHaveLength(4)
    await h.finish('work')
  })

  it('leaves the chats of a Bot to take what they take', async () => {
    const chat = record('chat', FULL, {
      origin: 'bot_main',
      bot: { ...botRef('main'), role: 'main' },
    })
    const h = await setup([chat])
    await h.during(
      'chat',
      () => h.say('chat', { from: theirs('read') }),
      () => null,
    )
    expect(await heard(h, 'chat')).toEqual([go])
  })

  /** A chat of a Bot, its main one or one beside that. */
  const chatOf = (id: string, over: Partial<SessionRecord> = {}) =>
    record(id, FULL, { origin: 'bot_main', bot: { ...botRef(), role: 'main' }, ...over })

  it.each<[string, FromSession]>([
    ['does not say how high it may go', theirs()],
    ['may only read', theirs('read')],
    ['may do all', theirs('full')],
  ])('takes no message into a chat of a Bot from such a turn that %s', async (_what, sender) => {
    const h = await setup([chatOf('chat'), chatOf('archived', { archivedAt: 50 })])
    const refuses = async (id: string) => {
      for (const now of [false, true]) {
        await expect(h.sessions.sendFromTool(id, 'Theirs', sender, now)).rejects.toMatchObject({
          code: 'forbidden',
          message: expect.stringContaining('handoff_to_bot'),
        })
      }
      expect(h.sessions.pendingInterSessionOf(id)).toEqual([])
      expect(await queued(h, id)).toEqual([[], false])
    }
    // The turn the user has there goes on as theirs, and none follows it.
    await h.say('chat')
    await h.started('chat')
    await refuses('chat')
    await h.finish('chat')
    await refuses('chat')
    expect(await heard(h, 'chat')).toEqual([go])
    expect(h.sessions.turnOrigin('chat')).toBe('owner')
    expect(h.sessions.summary('chat').status).toBe('ready')

    // One in the archive stays there, as a chat of the Bot.
    await refuses('archived')
    expect(await heard(h, 'archived')).toEqual([])
    expect(h.sessions.summary('archived')).toMatchObject({ archivedAt: 50, origin: 'bot_main' })
  })

  it('takes into a chat of a Bot what the user set off, and how its work is doing', async () => {
    // The chat it came from is in someone else's turn by now.
    const group = { bot: { ...botRef('channel'), role: 'main' as const } }
    const h = await setup([chatOf('chat'), chatOf('x', group)])
    await expect(h.tell('chat', from('x'))).rejects.toMatchObject({ code: 'forbidden' })
    const unmarked = from('elsewhere')
    for (const sender of [unmarked, mine, { ...theirs(), ceiling: null }]) {
      await h.during(
        'chat',
        () => h.tell('chat', sender),
        () => null,
      )
    }
    expect(await heard(h, 'chat')).toEqual([go, go, go])

    const ended = { agent: 'claude-code', stopReason: 'end_turn' as const }
    const done = () => h.sessions.deliverBotReport('chat', 'Done', { ...theirs('read'), ended })
    await h.during('chat', done, () => null)
    expect(await heard(h, 'chat')).toEqual([go, go, go, 'Done'])
  })

  it('takes an answer for such a turn on the same terms, and joins that turn', async () => {
    const h = await setup([work('work', 'default', 'write', { received: 'owner' })])
    await h.tell('work', { ...mine, turnOrigin: 'owner' })
    await h.started('work')
    const requestId = await h.asks('work')
    const answer = (sender?: FromSession) =>
      h.sessions.respondFromBot('work', requestId, { optionId: 'allow' }, undefined, sender)
    await expect(answer(theirs('read'))).rejects.toMatchObject({ code: 'forbidden' })
    expect(h.sessions.pendingRequests('work')).toHaveLength(1)
    expect(h.sessions.turnOrigin('work')).toBe('unattended')
    expect(h.sessions.workReceived('work')).toBe('owner')

    expect(await answer(theirs('write'))).toMatchObject({ optionId: 'allow' })
    expect(h.sessions.turnOrigin('work')).toBe('outside')
    expect(h.sessions.turnCeiling('work')).toBe('write')
    expect(h.sessions.workOrigin('work')).toBe('outside')
    expect(h.sessions.workReceived('work')).toBe('outside')
    await h.finish('work')
  })

  it('takes no answer for it once the user lets the work do more meanwhile', async () => {
    const h = await setup([work('work', 'default', 'write', { received: 'owner' })])
    await h.tell('work', mine)
    await h.started('work')
    const requestId = await h.asks('work')
    vi.spyOn(h.file, 'flushWritten').mockImplementationOnce(async () => {
      await h.sessions.setConfigOption('work', 'mode', FULL)
      return true
    })
    const answer = { optionId: 'allow' }
    const late = h.sessions.respondFromBot('work', requestId, answer, undefined, theirs('write'))
    await expect(late).rejects.toMatchObject({ code: 'forbidden' })
    expect(await h.sessions.workLevel('work')).toBe('full')
    expect(h.sessions.pendingRequests('work')).toHaveLength(1)
    expect(h.sessions.turnOrigin('work')).toBe('unattended')
    await h.finish('work')
  })

  /** The user lets the work do all, then does `more`, while what its next message brings is written. */
  const raisesMeanwhile = (h: Harness, more?: () => Promise<unknown>) => {
    let raised = false
    vi.spyOn(h.file, 'flushWritten').mockImplementationOnce(async () => {
      // An agent that just took the work over offers its modes once it has started.
      await vi.waitFor(() => h.sessions.setConfigOption('work', 'mode', FULL))
      await more?.()
      raised = true
      return true
    })
    return () => vi.waitFor(() => expect(raised).toBe(true))
  }

  it.each<[string, (h: Harness) => Promise<unknown>]>([
    ['message', (h) => h.tell('work', theirs('write'))],
    ['urgent message', (h) => h.sessions.sendFromTool('work', go, theirs('write'), true)],
    [
      'message from its Bot',
      (h) => h.sessions.sendFromBot('work', go, { ...theirs('write'), bot }, { now: true }),
    ],
  ])('takes no %s into its turn once the user lets it do more meanwhile', async (_what, send) => {
    const h = await setup([work('work', 'default', 'write')])
    await write(h, 'work', 'First')
    await h.started('work')
    raisesMeanwhile(h)
    await expect(send(h)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await h.sessions.workLevel('work')).toBe('full')
    expect(h.sessions.pendingInterSessionOf('work')).toEqual([])
    // The turn there goes on as the user's, and nothing follows it.
    expect(h.sessions.summary('work').status).toBe('running')
    expect(h.sessions.turnOrigin('work')).toBe('owner')
    await h.finish('work')
    expect(await heard(h, 'work')).toEqual(['First'])
    expect(await queued(h, 'work')).toEqual([[], false])
  })

  it.each<[string, (h: Harness) => Promise<unknown>]>([
    [
      'for an answer',
      async (h) => {
        const requestId = await h.asks('work')
        await h.tell('work', theirs('write'))
        const raised = raisesMeanwhile(h)
        await h.sessions.respond('work', requestId, { optionId: 'allow' })
        await raised()
      },
    ],
    [
      'for its turn',
      async (h) => {
        await write(h, 'work', go, theirs('write'))
        const raised = raisesMeanwhile(h)
        waits(h, 'work')
        await raised()
      },
    ],
    [
      'for nothing',
      async (h) => {
        waits(h, 'work')
        const raised = raisesMeanwhile(h)
        await write(h, 'work', go, theirs('write'))
        await raised()
      },
    ],
  ])('leaves to them what waited %s when they do so as it goes in', async (_what, send) => {
    const h = await setup([work('work', 'default', 'write')])
    await write(h, 'work', 'First')
    await h.started('work')
    await send(h)
    await h.finish('work')
    expect(await heard(h, 'work')).toEqual(['First'])
    expect(await queued(h, 'work')).toEqual([[go], true])
  })

  const own = { workOrigin: 'owner', received: 'owner', turnOrigin: 'owner' } as const

  it.each<[string, (h: Harness) => Promise<unknown>]>([
    ['a message', (h) => h.tell('work', theirs('write'))],
    ['a call or comment that its entry hands on', (h) => write(h, 'work', go, theirs('write'))],
    ['one from its Bot', (h) => h.sessions.sendFromBot('work', go, { ...theirs('write'), bot })],
    [
      'one from its Bot that may do less there',
      (h) => {
        const less = { ...bot, level: 'read' as const }
        return h.sessions.sendFromBot('work', go, { ...theirs('write'), bot: less })
      },
    ],
  ])('leaves to them %s when they do so before its turn begins', async (_what, send) => {
    const h = await setup([work('work', 'acceptEdits', 'write', { ...own, ...inProject })])
    const raised = raisesMeanwhile(h)
    await send(h)
    await raised()
    await vi.waitFor(() => expect(h.sessions.summary('work').status).toBe('ready'))
    expect(h.given).toEqual([])
    expect(await heard(h, 'work')).toEqual([])
    expect(await queued(h, 'work')).toEqual([[go], true])
    expect(await h.sessions.workLevel('work')).toBe('full')

    // They send it on, and it is still theirs.
    await h.sessions.resumeQueue('work')
    await h.started('work')
    expect(h.given).toEqual([go])
    const { sessions } = h
    expect([sessions.turnOrigin('work'), sessions.turnCeiling('work')]).toEqual([
      'outside',
      'write',
    ])
    await h.finish('work')
    expect(await heard(h, 'work')).toEqual([go])
    expect(await queued(h, 'work')).toEqual([[], false])
  })

  it.each<[string, (h: Harness, words: string) => Promise<unknown>]>([
    ['its queue', (h, words) => write(h, 'work', words, theirs('write'))],
    ['line', (h, words) => h.sessions.sendFromTool('work', words, theirs('write'), false)],
  ])('does so with what waited in %s too, and goes on with the rest', async (_where, send) => {
    const h = await setup([work('work', 'default', 'write', own)], {}, { steers: false })
    await write(h, 'work', 'First')
    await h.started('work')
    for (const words of ['Theirs', 'Theirs too']) await send(h, words)
    const raised = raisesMeanwhile(h, () => write(h, 'work', 'Second'))
    h.end('work')
    await raised()
    await vi.waitFor(() => expect(h.given).toEqual(['First', 'Second']))
    expect(await heard(h, 'work')).toEqual(['First', 'Second'])
    expect(await queued(h, 'work')).toEqual([['Theirs', 'Theirs too'], false])
    await h.finish('work')
    expect(await queued(h, 'work')).toEqual([['Theirs', 'Theirs too'], true])
  })

  it.each([false, true])(
    'gives the next message what was to go ahead of that one, its history taken: %s',
    async (taken) => {
      const role = { name: 'reviewer', title: 'Reviewer', instructions: 'Read it twice.' }
      const h = await setup([work('work', 'default', 'write', { ...own, role })])
      const injectHistory = vi.fn(async () => true)
      if (taken) Object.assign(h.connection, { injectHistory })
      await write(h, 'work', 'First')
      await h.started('work')
      await h.finish('work')
      const raised = raisesMeanwhile(h)
      const next = { agentId: 'antigravity', text: go, from: theirs('write') } as const
      await h.sessions.switchAgentFromTool('work', next)
      await raised()
      await vi.waitFor(() => expect(h.sessions.summary('work').status).toBe('ready'))
      expect(h.given).toHaveLength(1)
      expect(await queued(h, 'work')).toEqual([[go], true])

      await write(h, 'work', 'Second')
      await vi.waitFor(() => expect(h.given).toHaveLength(2))
      const said = [role.instructions, 'First', go, 'Second']
      expect(said.map((text) => h.given[1]!.includes(text))).toEqual([true, !taken, false, true])
      expect(injectHistory).toHaveBeenCalledTimes(taken ? 1 : 0)
    },
  )

  it('goes by the turn that sent it, whatever its sender does meanwhile', async () => {
    const h = await setup([work('work', 'default', 'write', own), record('x', 'default')])
    const outside: FromSession = { ...from('y'), outside: true, ceiling: 'write' }
    await h.during(
      'x',
      () => h.tell('x', outside),
      () => null,
    )
    const raised = raisesMeanwhile(h, () => h.say('x'))
    await h.tell('work', from('x'))
    await raised()
    await vi.waitFor(() => expect(h.sessions.summary('work').status).toBe('ready'))
    expect(await queued(h, 'work')).toEqual([[go], true])
  })

  it('goes on after that as after any turn', async () => {
    const h = await setup([work('work', 'default', 'write', own)])
    await write(h, 'work', 'First')
    await h.started('work')
    await h.finish('work')
    const raised = raisesMeanwhile(h, async () => {
      await h.sessions.setConfigOption('work', 'model', 'large')
      h.effect('work', { kind: 'agentTurn', phase: 'started' })
    })
    await h.tell('work', theirs('write'))
    await raised()
    // The model they picked for what comes next is in use, and the agent's own turn shows.
    const config = async () => (await h.sessions.snapshot('work'))!.session.config
    await vi.waitFor(async () => expect((await config())[1]).toMatchObject({ value: 'large' }))
    expect(h.sessions.summary('work').status).toBe('running')
    const result = { stopReason: 'end_turn' as const, tokens: null, models: [] }
    h.effect('work', { kind: 'agentTurn', phase: 'ended', result })
    expect(h.sessions.summary('work').status).toBe('ready')
    expect(h.given).toEqual(['First'])
    expect(await queued(h, 'work')).toEqual([[go], true])
  })

  it('is saved and shown as such at once, whatever is still to be set', async () => {
    const shown: string[] = []
    const summary: SessionEvents['summary'] = ({ status }) => void shown.push(status)
    const events = new Proxy({} as SessionEvents, {
      get: (_, name) => (name === 'summary' ? summary : () => {}),
    })
    const h = await setup([work('work', 'default', 'write', own)], {}, { events })
    await write(h, 'work', 'First')
    await h.started('work')
    const usage = { used: 10, size: 200, cost: null, tokens: null }
    h.target('work').apply({
      patches: [{ op: 'session.update', changes: { usage } }],
      effects: [],
    })
    await h.finish('work')
    const { setConfigOption } = h.connection
    let sets: (() => void) | undefined
    h.connection.setConfigOption = async (acpId, optionId, value) => {
      if (optionId === 'model') await new Promise<void>((resolve) => (sets = resolve))
      return setConfigOption(acpId, optionId, value)
    }
    const raised = raisesMeanwhile(h, () => h.sessions.setConfigOption('work', 'model', 'large'))
    await h.tell('work', theirs('write'))
    expect(shown.at(-1)).toBe('running')
    await raised()
    await vi.waitFor(() => expect(sets).toBeDefined())
    expect(shown.at(-1)).toBe('ready')
    const { session } = (await h.sessions.snapshot('work'))!
    expect(session).toMatchObject({ status: 'ready', turnStartedAt: null, turnStartUsed: null })
    await h.file.flush()
    const [saved] = (await sessionsFile(dir, () => {}).load()).sessions
    expect(saved!.queue).toMatchObject([{ content: [{ text: go }] }])
    sets!()
  })

  it('reports to whoever sent it once it has run', async () => {
    const h = await setup([work('work', 'default', 'write', own), record('x', 'default')])
    const raised = raisesMeanwhile(h)
    await h.tell('work', { ...theirs('write'), report: undefined })
    await raised()
    await vi.waitFor(() => expect(h.sessions.summary('work').status).toBe('ready'))
    await h.sessions.resumeQueue('work')
    await h.started('work')
    expect(h.given).toEqual([go])
    h.end('work')
    await h.started('x')
    expect(h.given).toEqual([go, expect.stringContaining('work')])
    await h.finish('x')
  })

  it('retracts the running snapshot on disk when the user widens work during give()', async () => {
    const runningSessions = runningSessionsFile(dir, () => {})
    const h = await setup([work('work', 'acceptEdits', 'write', own)], {}, { runningSessions })
    const flush = runningSessions.flushWritten.bind(runningSessions)
    let widened = false
    vi.spyOn(runningSessions, 'flushWritten').mockImplementationOnce(async () => {
      const ok = await flush()
      await h.sessions.setConfigOption('work', 'mode', FULL)
      widened = true
      return ok
    })
    await h.tell('work', theirs('write'))
    await vi.waitFor(() => expect(widened).toBe(true))
    await vi.waitFor(() => expect(h.sessions.summary('work').status).toBe('ready'))
    expect(h.given).toEqual([])
    expect(await queued(h, 'work')).toEqual([[go], true])
    // The retracted snapshot is already flushed on disk, so a restart will not resume the turn.
    await vi.waitFor(async () => expect((await runningSessions.load())?.sessions ?? []).toEqual([]))
    await h.file.flush()
    const restarted = await setup([], {}, { runningSessions: runningSessionsFile(dir, () => {}) })
    expect(restarted.given).toEqual([])
    expect(await queued(restarted, 'work')).toEqual([[go], true])
    expect(restarted.sessions.summary('work').interrupted ?? null).toBeNull()
  })

  it('tries again with what went in, though they let it do more meanwhile', async () => {
    const timings = { concurrencyRetryBackoffMs: 0 }
    const h = await setup([work('work', 'default', 'write', own)], {}, { timings })
    await h.tell('work', theirs('write'))
    await h.started('work')
    await h.sessions.setConfigOption('work', 'mode', FULL)
    h.end('work', new AgentRequestError('agent_error', 'Too many concurrent requests'))
    await vi.waitFor(() => expect(h.given).toEqual([go, go]))
    await h.finish('work')
  })
})

describe("Kettu's own setup below Full access (#8694)", () => {
  // Auto is a mode of the agent's own: Kettu's gates take it as Ask.
  it('is changed directly in the turns the owner started alone', async () => {
    const h = await setup([record('own', AUTO), record('peer', AUTO)])
    const look = h.access('own')
    const mine = { ...others('owner'), direct: true }
    expect(await h.during('own', () => h.say('own'), look)).toEqual(mine)
    const peer = () => h.tell('own', from('peer'))
    expect(await h.during('own', peer, look)).toEqual(others('unattended'))
    expect(await h.during('own', () => h.say('own'), look)).toEqual(mine)
  })

  it('limits workflow assignments to a direct owner turn even in Full access', async () => {
    const h = await setup([
      record('bot', FULL, { origin: 'bot_main', botModeChosen: true, bot: botRef('main') }),
      record('routine', FULL, { origin: 'routine' }),
      record('peer', FULL),
    ])
    const owner = (id: string) => () => h.sessions.ownerConfigTurn(id)
    expect(await h.during('bot', () => h.say('bot'), owner('bot'))).toBe(true)
    expect(await h.during('bot', () => h.say('bot', { channel: GROUP }), owner('bot'))).toBe(false)
    expect(await h.during('bot', () => h.tell('bot', from('peer')), owner('bot'))).toBe(false)
    expect(await h.during('routine', () => h.say('routine'), owner('routine'))).toBe(false)
  })

  it('asks in sessions the owner did not start, also once they write there', async () => {
    const records = [
      record('routine', AUTO, {
        origin: 'routine',
        routine: { routineId: 'r-1', runId: 'run-1', trigger: 'schedule', scheduledFor: 1 },
      }),
      record('work', AUTO, { origin: 'bot_work', bot: botRef('main') }),
      record('child', AUTO, { startedBy: 'own', parentId: 'own' }),
      record('remote', AUTO, {
        remoteStartedBy: { hostId: 'host-2', hostName: 'Studio', sessionId: 's-9' },
      }),
    ]
    const h = await setup([...records, record('own', AUTO)])
    for (const { id } of records) {
      expect(h.access(id)(), id).toEqual(others('unattended'))
      expect(await h.during(id, () => h.say(id), h.access(id)), id).toEqual(others('owner'))
    }
  })

  it('asks in the turns of a channel, private or not', async () => {
    const h = await setup([
      record('bot', AUTO, { origin: 'bot_main', botModeChosen: true, bot: botRef('main') }),
    ])
    const chat = (channel: FromChannel) => () => h.say('bot', { channel })
    expect(await h.during('bot', chat(OWN_CHAT), h.access('bot'))).toEqual(others('owner_channel'))
    expect(await h.during('bot', chat(GROUP), h.access('bot'))).toEqual(others('outside'))
    expect(await h.during('bot', chat({ ...GROUP, access: 'ask' }), h.access('bot'))).toEqual(
      others('outside'),
    )
  })
})

describe("the user's own turns in a Routine's session (#10232)", () => {
  const routine = () =>
    record('routine', FULL, {
      origin: 'routine',
      routine: { routineId: 'r-1', runId: 'run-1', trigger: 'schedule', scheduledFor: 1 },
    })
  const owns = (h: Awaited<ReturnType<typeof setup>>, id = 'routine') =>
    h.sessions.sessionInfo(id)?.routineOwnerTurn

  it('are the ones a message the user wrote there starts, while they run', async () => {
    const h = await setup([routine()])
    expect(owns(h)).toBe(false)
    expect(
      await h.during(
        'routine',
        () => h.say('routine'),
        () => owns(h),
      ),
    ).toBe(true)
    expect(h.toolsChanged).toEqual(['routine'])
    expect(owns(h)).toBe(false)
  })

  it('are never a scheduled run, not even once the user writes into it', async () => {
    const h = await setup([])
    const { id } = await h.sessions.createRun({
      agentId: 'claude-code',
      projectPath: repo,
      options: {},
      prompt: 'Scheduled',
      routine: { routineId: 'r-1', runId: 'run-1', trigger: 'schedule', scheduledFor: 1 },
      scope: { level: 'edit', web: false },
      mode: null,
      permissionMode: 'full-access',
    })
    await h.started('run')
    expect(h.sessions.sessionInfo(id)?.origin).toBe('routine')
    expect(owns(h, id)).toBe(false)
    await h.say(id)
    expect(owns(h, id)).toBe(false)
    expect(h.toolsChanged).toEqual([])
  })

  it.each(['cancelled', 'timed_out', 'succeeded', 'stopped while waiting for children'])(
    'sends the owner prompt once after the run was %s',
    async (outcome) => {
      const hooks: RoutineSessionHooksRef = { current: null }
      const h = await setup([], {}, { routine: hooks })
      const waiting = outcome === 'stopped while waiting for children'
      const ended: RoutineRun[] = []
      let now = Date.UTC(2026, 10, 25, 12)
      h.connection.cancel = async () => h.end('run', 'cancelled')
      const routines = new RoutinesManager({
        userDataPath: dir,
        file: routinesFile(dir, () => {}),
        threads: null,
        sessions: routineSessions(
          h.sessions,
          async () => {},
          () => waiting,
        ),
        agents: {
          limits: () => [],
          modelOption: () => undefined,
          readLimits: async () => {},
          name: () => 'Claude Code',
        },
        events: {
          run: (run) => {
            if (run.endedAt !== null) ended.push(run)
          },
          changed: () => {},
          removed: () => {},
          working: () => {},
          attention: () => {},
          paused: () => {},
        },
        log: () => {},
        resolveProject: async (folder) => folder,
        now: () => now,
      })
      hooks.current = routines.hooks
      try {
        await routines.load()
        const { id: routineId } = await routines.create({
          name: 'Daily check',
          agentId: 'claude-code',
          projectPath: repo,
          options: [],
          prompt: 'Scheduled',
          trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
          scope: { level: 'read', web: false },
          allowSubsessions: waiting,
          timeLimitMinutes: 15,
          keptRunSessions: 10,
        })
        const run = await routines.runNow(routineId)
        await h.started('run')
        const id = routines.activeRuns()[0]!.sessionId!
        await h.sessions.open(id)
        if (waiting || outcome === 'succeeded') h.end('run')
        if (waiting) await vi.waitFor(() => expect(routines.waitingForChildren(id)).toBe(true))
        if (outcome === 'timed_out') {
          now += 16 * 60_000
          routines.power('resume')
        } else if (outcome !== 'succeeded') {
          await routines.cancelRun(run.id)
        }
        await vi.waitFor(() => {
          expect(ended).toMatchObject([{ id: run.id, status: waiting ? 'cancelled' : outcome }])
          expect(h.sessions.summary(id).status).toBe('ready')
        })

        await h.say(id)
        await vi.waitFor(() => expect(h.given).toHaveLength(2))
        expect(h.given[0]).toContain('Scheduled')
        expect(h.given[1]).toContain('Go on')
        expect(owns(h, id)).toBe(true)
        h.end('run')
        await vi.waitFor(() => expect(h.sessions.summary(id).status).toBe('ready'))
        expect(h.sessions.summary(id).lastTurn?.reason).toBe('end_turn')
        expect(ended).toHaveLength(1)
      } finally {
        await routines.shutdown()
      }
    },
  )

  it('drops a scheduled first prompt if the run stops while its session opens', async () => {
    const h = await setup([])
    const controller = new AbortController()
    const open = h.connection.newSession
    h.connection.newSession = async () => {
      const session = await open()
      controller.abort()
      return session
    }
    await expect(
      h.sessions.createRun({
        agentId: 'claude-code',
        projectPath: repo,
        options: {},
        prompt: 'Scheduled',
        routine: { routineId: 'r-1', runId: 'run-1', trigger: 'schedule', scheduledFor: 1 },
        scope: { level: 'read', web: false },
        mode: null,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(h.given).toEqual([])
  })

  it.each([
    ['a group chat', { channel: GROUP }],
    ["the user's paired private chat", { channel: OWN_CHAT }],
    ['Kettu itself', { kettu: true as const }],
    ['another session', { from: from('peer') }],
    [
      'another Bot',
      {
        from: { ...from('peer'), bot: { botId: 'bot-2', name: 'Peer' } } as unknown as FromSession,
      },
    ],
  ])('are not the ones %s starts, right after one of the user too', async (_name, options) => {
    const h = await setup([routine(), record('peer', FULL)])
    const look = () => owns(h)
    expect(await h.during('routine', () => h.say('routine', options), look)).toBe(false)
    expect(await h.during('routine', () => h.say('routine'), look)).toBe(true)
    expect(await h.during('routine', () => h.say('routine', options), look)).toBe(false)
  })

  it('stop being so once a message of another session joins', async () => {
    const h = await setup([routine(), record('peer', FULL)])
    await h.say('routine')
    await h.started('routine')
    expect(owns(h)).toBe(true)
    await h.sessions.sendFromTool('routine', 'Hand this over', from('peer'), true)
    await vi.waitFor(() => expect(owns(h)).toBe(false))
    expect(h.toolsChanged).toEqual(['routine', 'routine'])
    await h.finish('routine')
    expect(
      await h.during(
        'routine',
        () => h.say('routine'),
        () => owns(h),
      ),
    ).toBe(true)
  })

  it("are told only of a Routine's session", async () => {
    const h = await setup([
      record('own', FULL),
      record('work', FULL, { origin: 'bot_work', bot: botRef('routine') }),
    ])
    for (const id of ['own', 'work']) {
      const seen = await h.during(
        id,
        () => h.say(id),
        () => owns(h, id),
      )
      expect(seen, id).toBeUndefined()
    }
    expect(h.toolsChanged).toEqual([])
  })
})

describe.each(['full', 'auto'] as const)(
  "what Bots and Routines are, by the user's own words alone, in %s (#1087)",
  (id) => {
    const own = () => record(id, id === 'full' ? FULL : AUTO)
    /** What the user's own turn gives, and what it gives while others may call in it. */
    const alone = id === 'full' ? OWNER : { ...others('owner'), direct: true }
    const asks = id === 'full' ? NOT_ALONE : others('owner')
    const outside = { ...from('peer'), outside: true as const }
    const task = (kind: BackgroundTaskView['kind']): BackgroundTaskView => ({
      id: kind,
      kind,
      title: kind,
      status: 'running',
      startedAt: 1,
      endedAt: null,
      summary: null,
    })
    const running = (now: boolean, unnamed?: true): MapperEffect => ({
      kind: 'backgroundRunning',
      running: now,
      listed: true,
      ...(unnamed ? { unnamed } : {}),
    })
    const listed = (...tasks: BackgroundTaskView[]): MapperEffect[] => [
      { kind: 'tasks', tasks },
      running(tasks.length > 0),
    ]
    const subagent = (state: 'running' | 'idle'): MapperEffect => ({
      kind: 'subagent',
      sessionId: 'acp-helper',
      state:
        state === 'running'
          ? { kind: 'running' }
          : { kind: 'idle', stopReason: 'end_turn', error: null, tokens: null },
    })
    const OWN_TURN: MapperEffect = { kind: 'agentTurn', phase: 'started' }
    const OWN_TURN_ENDS: MapperEffect = {
      kind: 'agentTurn',
      phase: 'ended',
      result: { stopReason: 'end_turn', tokens: null, models: [] },
    }

    async function start(session: SessionRecord = own()) {
      const h = await setup([session])
      const look = h.access(id)
      return {
        ...h,
        look,
        effect: (...effects: MapperEffect[]) => h.effect(id, ...effects),
        /** What a turn that the user starts gives, or what `see` gives in it. */
        mine: <T = ReturnType<typeof look>>(see: () => T = look as () => T) =>
          h.during(id, () => h.say(id), see),
        /** Runs a turn of someone else's, in which the agent leaves something running. */
        leaves: (...effects: MapperEffect[]) =>
          h.during(
            id,
            () => h.tell(id, outside),
            () => h.effect(id, ...effects),
          ),
      }
    }

    it.each<[string, MapperEffect[], MapperEffect[]]>([
      ['a subagent', [subagent('running')], [subagent('idle')]],
      [
        'a subagent beside a command',
        [subagent('running'), ...listed(task('shell'))],
        [subagent('idle'), ...listed(task('shell'))],
      ],
      ['a workflow', listed(task('workflow')), listed()],
      ['work of another kind', listed(task('other')), listed()],
      ['work it does not name', [running(true)], [running(false)]],
      [
        'more than the command it names',
        [...listed(task('shell')), running(true, true)],
        listed(task('shell')),
      ],
    ])('asks while %s left by another turn runs', async (_name, starts, ends) => {
      const h = await start()
      await h.leaves(...starts)
      for (let turns = 0; turns < 2; turns++) expect(await h.mine()).toEqual(asks)
      h.effect(...ends)
      expect(await h.mine()).toEqual(alone)
    })

    it('asks while an agent that does not tell of its subagents may run one', async () => {
      const h = await start()
      h.untold.may = true
      await h.leaves()
      expect(await h.mine()).toEqual(asks)
      // The agent runs as another process by now.
      h.untold.may = false
      expect(await h.mine()).toEqual(alone)
      h.untold.may = true
      expect(await h.mine()).toEqual(alone)
    })

    it('asks while a member of a team that another turn set up works', async () => {
      const h = await start()
      await h.during(
        id,
        () => h.tell(id, outside),
        () => h.team(id, 'working'),
      )
      expect(await h.mine()).toEqual(asks)
      h.team(id, 'waiting')
      expect(await h.mine()).toEqual(alone)
    })

    it('asks until the agent has answered that another turn was stopped', async () => {
      const h = await start()
      await h.tell(id, outside)
      await h.started(id)
      const answer = await h.stop(id)
      expect(await h.mine()).toEqual(asks)
      answer()
      expect(await h.mine()).toEqual(alone)
    })

    it("judges a subagent by its session's turn", async () => {
      const h = await setup([own(), record('helper', FULL, { origin: 'subagent', parentId: id })])
      const acts = () => [id, 'helper'].map((session) => h.sessions.actsForUser(session))
      expect(await h.during(id, () => h.say(id), acts)).toEqual([true, true])
      expect(await h.during(id, () => h.tell(id, outside), acts)).toEqual([false, false])
    })

    it.each<[string, MapperEffect[]]>([
      ['a command', listed(task('shell'))],
      ['a monitor', listed(task('monitor'))],
      ['a timer', [{ kind: 'scheduled', jobs: 1 }]],
    ])('does not ask while only %s runs, but in the turn that it wakes', async (_name, starts) => {
      const h = await start()
      await h.leaves(...starts)
      expect(await h.mine()).toEqual(alone)
      // Whatever calls between turns is not in one of the user's.
      expect(h.look()).toEqual(asks)

      h.effect(OWN_TURN)
      expect(h.look()).toEqual(asks)
      h.effect(OWN_TURN_ENDS)
      expect(h.look()).toEqual(asks)
      expect(await h.mine()).toEqual(alone)
      for (const phase of ['started', 'joined'] as const) {
        const crossed = () => {
          h.effect({ kind: 'agentTurn', phase })
          const seen = h.look()
          if (phase === 'started') h.effect(OWN_TURN_ENDS)
          return seen
        }
        expect(await h.mine(crossed)).toEqual(asks)
      }
    })

    it('asks in a turn of the user until one that the agent began before it ends', async () => {
      const h = await start()
      await h.say(id)
      await h.started(id)
      h.effect(OWN_TURN)
      await h.say(id)
      h.end(id)
      await h.started(id)
      expect(h.look()).toEqual(asks)
      h.effect(OWN_TURN_ENDS)
      expect(h.look()).toEqual(alone)
      await h.finish(id)
    })

    it('does not ask for what the turns of the user alone left', async () => {
      const h = await start()
      await h.mine(() => h.effect(subagent('running'), ...listed(task('shell'), task('other'))))
      expect(h.look()).toEqual(alone)
      expect(await h.mine()).toEqual(alone)
    })

    it('takes what the user wrote alone, and what Kettu carries on of it', async () => {
      const h = await start()
      const direct: TurnSource[] = []
      for (const source of TURN_SOURCES) {
        await h.mine()
        const seen = await h.during(id, () => h.say(id, { kettu: true, source }), h.look)
        if (seen.alone.includes('allow') || seen.direct) direct.push(source)
      }
      expect(direct).toEqual(['user', 'resume'])

      // Neither is a turn that another session's message has joined.
      await h.say(id)
      await h.started(id)
      expect(h.look()).toEqual(alone)
      await h.tell(id, from('peer'))
      await vi.waitFor(() => expect(h.look()).toEqual(asks))
      await h.finish(id)

      // Nor is one that Kettu began, once the user's message has joined it.
      await h.mine()
      await h.say(id, { kettu: true, source: 'notice' })
      await h.started(id)
      const { itemId } = await h.say(id)
      await h.sessions.steer(id, itemId!)
      expect(h.look()).toEqual(asks)
      await h.finish(id)
    })

    it('starts over with a message to an agent that only waits for a command', async () => {
      const mode = id === 'full' ? ANTIGRAVITY_FULL_ACCESS : AUTO
      const h = await start(record(id, mode, { agentId: 'antigravity' }))
      const waits = (waiting: boolean) =>
        h.effect(...listed(task('shell')), { kind: 'waitingBackground', waiting })
      await h.tell(id, from('peer'))
      await h.started(id)
      waits(true)
      await h.say(id)
      expect(h.look()).toEqual(alone)
      waits(true)
      expect(h.look()).toEqual(asks)
      // The command ended, and the agent goes on in the prompt that is still open.
      waits(false)
      expect(h.look()).toEqual(asks)
      await h.finish(id)

      // One that was queued behind another turn goes in once the agent only waits.
      await h.mine()
      await h.say(id, { kettu: true, source: 'notice' })
      await h.started(id)
      await h.say(id)
      expect(h.look()).toEqual(asks)
      waits(true)
      await vi.waitFor(() => expect(h.look()).toEqual(alone))
      await h.finish(id)
    })
  },
)

describe('webhook calls targeting a session the owner took over', () => {
  const webhookWork = (id: string, over: Partial<SessionRecord> = {}) =>
    record(id, 'default', {
      origin: 'bot_work',
      bot: botRef('webhook'),
      botWorkPermission: { level: 'commands' },
      botOutsideOnly: true,
      ...over,
    })
  const webhookFrom = (callId: string): FromSession => ({
    sessionId: '',
    title: 'Deploys',
    report: false,
    outside: true,
    ceiling: 'commands',
    webhookCall: callId,
    bot: { id: 'bot-1', name: 'Dev', level: 'commands' },
  })

  it('accepts webhook follow-ups while the session stays untouched bot_work', async () => {
    const h = await setup([webhookWork('wh-ok')])
    await h.during(
      'wh-ok',
      () => h.say('wh-ok', { from: webhookFrom('wh-1'), source: 'session' }),
      () => null,
    )
    expect(h.given).toEqual(['Go on'])
  })

  it('refuses webhook calls once detached or botOutsideOnly is cleared', async () => {
    const h = await setup([webhookWork('wh-detached'), webhookWork('wh-touched')])
    await h.sessions.detachSession('wh-detached')
    expect(h.sessions.summary('wh-detached').origin).toBe('user')

    await expect(
      h.say('wh-detached', { from: webhookFrom('wh-2'), source: 'session' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      h.sessions.sendFromTool('wh-detached', 'Untrusted', webhookFrom('wh-2b'), false),
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Owner ran a slash command in the webhook session (clears botOutsideOnly without widening).
    const slash = [{ type: 'text' as const, text: '/status' }]
    const byUser = { source: 'user' as const }
    await h.during(
      'wh-touched',
      () => h.sessions.queue('wh-touched', slash, undefined, undefined, undefined, byUser),
      () => null,
    )
    expect(h.sessions.summary('wh-touched').botOutsideOnly).toBeUndefined()
    const givenBefore = h.given.length
    await expect(
      h.say('wh-touched', { from: webhookFrom('wh-3'), source: 'session' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      h.sessions.sendFromTool('wh-touched', 'Untrusted', webhookFrom('wh-3b'), false),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(h.given).toHaveLength(givenBefore)
  })

  it('leaves a queued webhook call paused for the user if detached mid-turn', async () => {
    const h = await setup([webhookWork('wh-q')], {}, { steers: false })
    await h.say('wh-q', { from: webhookFrom('wh-first'), source: 'session' })
    await h.started('wh-q')
    await h.sessions.queue(
      'wh-q',
      [{ type: 'text', text: 'Queued webhook payload' }],
      undefined,
      undefined,
      undefined,
      { from: webhookFrom('wh-second'), source: 'session' },
    )
    await h.sessions.detachSession('wh-q')
    await h.finish('wh-q')

    expect(h.given).toEqual(['Go on'])
    const snap = (await h.sessions.snapshot('wh-q')).session
    expect(snap.queuePaused).toBe(true)
    expect(snap.queue.map((i) => (i.content[0] as { text: string }).text)).toEqual([
      'Queued webhook payload',
    ])
  })
})
