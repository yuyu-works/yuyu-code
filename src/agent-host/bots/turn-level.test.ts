// What a Bot sends out goes by the turn that sends it. In a turn that someone else set off, work gets
// no more than the user lets them have, wherever it runs, however long it waits and whatever comes
// of it; in the user's own turns it gets what the user has.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import type { BotTurnAccess } from '@shared/bot-channel-roles'
import { grantLevelRank, minGrantLevel } from '@shared/bot-grants'
import type {
  Bot,
  BotChanges,
  BotGrantLevel,
  BotHostTarget,
  BotRemoteCall,
  BotRequest,
  BotSessionRef,
  BotView,
  BotWorkPermissionAnswer,
} from '@shared/bots'
import type { RemoteSessionInspect } from '@shared/host-dispatch'
import type { ModeRank } from '@shared/permission-modes'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { FromSession, PendingPermission, PermissionOption } from '@shared/thread'
import { HostError } from '../errors'
import type { SessionRecord } from '../storage'
import {
  ceilingOfPrompts,
  originOfPrompt,
  turnOriginOf,
  type TurnOrigin,
  type TurnPrompt,
} from '../turn-origin'
import { BotManager, type BotSessionBridge, type DispatchParams } from './manager'

// Each step persists files with fsync; allow headroom under parallel CI I/O.
vi.setConfig({ testTimeout: 20_000 })
const PATIENT = { timeout: 10_000 } // the defaults are short on a busy runner

const FAR = 'host-linux'
const GROUP = 'plugin:telegram-plugin:telegram'
const HERE = { targetHostId: null, projectPath: '/Users/dev/app' }
const THERE = { targetHostId: FAR, projectPath: '/srv/api' }
const FOLDER = { targetHostId: null, projectPath: '', workspace: true as const }
const ROUTINE = { kind: 'routine' as const, routineId: 'nightly', runId: 'run-1' }

const settings = (): HostSettings => ({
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
  bots: { maxConcurrent: 50, allowAgentHandoff: true },
  usage: { fromComputer: false },
  sessionTitles: true,
  promptSuggestions: true,
  continueAfterLimit: true,
  agentPasswords: false,
  lightModel: { mode: 'small' },
  defaultAgent: 'claude-code',
  computerUse: DEFAULT_SETTINGS.computerUse,
  downloadService: false,
})

const claudeCode = (usedPercent: number): AgentStatus => ({
  id: 'claude-code',
  name: 'Claude Code',
  harnessId: 'claude-code',
  harnessName: 'Claude Code',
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
  limits: [
    {
      window: 'five_hour',
      label: '5-hour',
      usedPercent,
      resetsAt: Date.now() + 3_600_000,
      state: 'ok',
      observedAt: Date.now(),
    },
  ],
  detail: null,
  installUrl: null,
  progress: [],
  launchCommand: 'claude',
  binaryOverride: null,
  binaryCommand: null,
  update: null,
  updateCheckedAt: null,
  updateSkipped: false,
  task: null,
  installMethods: [],
  cli: null,
  configDir: null,
  kettuServer: { runs: true, active: true },
  capabilities: {
    loadSession: true,
    listSessions: true,
    resumeSession: true,
    closeSession: true,
    deleteSession: true,
    forkSession: false,
    forkAtMessage: false,
    steering: true,
    reports: false,
    context: false,
    liveContext: false,
    account: false,
    mcpHttp: true,
    prompt: null,
  },
})

/** The sessions here, each with who set off its last turn, noted the way the host does. */
function fakeSessions() {
  let seq = 0
  type Noted = Pick<SessionRecord, 'origin' | 'bot' | 'parentId' | 'turnOrigin' | 'turnCeiling'>
  const records = new Map<string, Noted>()
  /** What work had to say so far, and to which session. */
  const reports: { to: string; from: FromSession }[] = []
  /** What the work can do now, which work on another computer may not say. */
  const levels = new Map<string, BotGrantLevel>()
  /** What requests of work were answered with, and what those answers say of who gave them. */
  const answers: Answered[] = []
  const turnOrigin = (id: string): TurnOrigin | undefined => {
    const record = records.get(id)
    return record && turnOriginOf(record)
  }
  const turnCeiling = (id: string) =>
    turnOrigin(id) === 'outside' ? records.get(id)!.turnCeiling : undefined
  const sender = {
    outside: (from: FromSession) =>
      from.outside === true || turnOrigin(from.sessionId) === 'outside',
    ceiling: (from: FromSession) =>
      from.outside === true || from.ceiling !== undefined
        ? from.ceiling
        : turnCeiling(from.sessionId),
  }
  /** Starts a turn in a session: the user's own message there unless `prompt` says otherwise. */
  const turn = (id: string, prompt?: Omit<TurnPrompt, 'own'>) => {
    const record = records.get(id)
    if (!record) return
    const noted: TurnPrompt = { ...prompt, own: prompt === undefined }
    const ceiling = ceilingOfPrompts(record, [noted], sender)
    record.turnOrigin = originOfPrompt(record, noted, sender.outside)
    if (ceiling === undefined) delete record.turnCeiling
    else record.turnCeiling = ceiling
  }
  const add = (origin: Noted['origin'], bot: BotSessionRef) => {
    const sessionId = `${bot.role}-${++seq}`
    records.set(sessionId, { origin, bot, parentId: null })
    return sessionId
  }
  const bridge: BotSessionBridge = {
    createMainSession: async ({ bot, outside }) => ({
      sessionId: add('bot_main', {
        botId: bot.id,
        role: 'main',
        ...(outside ? { sourceKind: 'channel' as const } : {}),
      }),
    }),
    createWorkSession: vi.fn<BotSessionBridge['createWorkSession']>(async (params) => {
      const { bot, from, level } = params
      const sessionId = add('bot_work', bot)
      levels.set(sessionId, level)
      turn(sessionId, { from })
      return { sessionId, branch: `yuyu/${sessionId}` }
    }),
    sendMessage: async (id, _content, options) => {
      if (options?.kettu && options.from) reports.push({ to: id, from: options.from })
      turn(id, options?.kettu || options?.from || options?.channel ? options : undefined)
    },
    deliverReport: async (id, _text, from) => {
      reports.push({ to: id, from })
      turn(id, { kettu: true, from })
    },
    readLatestReply: async () => 'Done.',
    archiveSession: async () => {},
    deleteSession: async () => {},
    countBotWorkSessions: () => 0,
    isSessionRunning: () => false,
    upsertReceiptJob: () => {},
    addHandoffEntry: () => null,
    updateHandoffEntry: () => {},
    // Every chat runs in Full access; work runs at the level its request says.
    starterRank: (id) => (records.get(id)?.origin === 'bot_main' ? 4 : null),
    botRefOf: (id) => records.get(id)?.bot ?? null,
    turnOrigin,
    turnCeiling,
    turnLevel: (id) => {
      const record = records.get(id)
      return record?.origin === 'bot_main' && record.bot?.sourceKind === 'channel' ? 'full' : null
    },
    workState: (id) => {
      const record = records.get(id)
      if (!record) return null
      return {
        status: 'running',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: null,
        workPending: false,
        agentId: 'claude-code',
        outsideOnly: true,
        outsideTurns: true,
      }
    },
    // Work goes by nobody else's text in a turn that nobody else was behind.
    workOrigin: (id) => (turnCeiling(id) === null ? 'unattended' : turnOrigin(id)),
    workLevel: async (id) => levels.get(id) ?? 'full',
    respondWorkPermission: async (to, _requestId, answer, _device, from) => {
      answers.push({ to, answer, from })
      return { optionId: 'allow', kind: 'allow_once' }
    },
  }
  return { bridge, records, reports, levels, answers, turn, add }
}

interface Answered {
  to: string
  answer: BotWorkPermissionAnswer
  from: FromSession | undefined
}

describe('the level of what a turn sends out', () => {
  let dir: string
  let sessions: ReturnType<typeof fakeSessions>
  let calls: Extract<BotRemoteCall, { kind: 'dispatch_session' }>[]
  /** What the other computer says of any session there. */
  let far: Partial<RemoteSessionInspect>
  let online: boolean
  let usedPercent: number
  let reportDebounceMs: number
  /** The work whose record did not read, as the ledger tells of it. */
  let unread: string | null
  let manager: BotManager
  let bot: BotView
  let main: string

  const start = async () => {
    manager = new BotManager({
      userDataPath: dir,
      platform: 'darwin',
      homeDir: path.join(dir, 'home'),
      hostName: () => 'My Mac',
      settings,
      sessions: sessions.bridge,
      agents: () => [claudeCode(usedPercent)],
      projects: () =>
        ['app', 'other'].map((name) => ({
          path: `/Users/dev/${name}`,
          name,
          missing: false,
          lastOpenedAt: 0,
        })),
      // Every Routine here has Full access.
      allowsFullRoutineDispatch: () => true,
      allowsFullRoutineWork: () => true,
      remote: async (call) => {
        if (call.kind === 'list_targets') {
          return {
            ok: true,
            data: [
              {
                hostId: FAR,
                name: 'Linux Box',
                platform: 'linux',
                online,
                self: false,
                projects: [{ path: '/srv/api', name: 'api' }],
                agents: [{ id: 'claude-code', name: 'Claude Code', ready: true, mcp: true }],
                load: { cpuPct: null, memPct: null, workingSessions: 0 },
              },
            ] satisfies BotHostTarget[],
          }
        }
        if (call.kind === 'respond_permission') {
          sessions.answers.push({ to: call.sessionId, answer: call.answer, from: call.from })
        }
        if (call.kind === 'session_state') {
          if (!online) return { ok: false, code: 'offline', message: 'Linux Box is offline.' }
          return {
            ok: true,
            data: {
              status: 'running',
              permissionCount: 0,
              error: null,
              lastTurnEndedAt: null,
              workPending: false,
              agentId: 'claude-code',
              outsideOnly: true,
              outsideTurns: true,
            },
          }
        }
        if (call.kind !== 'dispatch_session') return { ok: true, data: null }
        calls.push(call)
        const sessionId = `far-${calls.length}`
        return { ok: true, data: { sessionId, branch: `yuyu/${sessionId}` } }
      },
      inspectRemoteSession: async (_hostId, id) => {
        if (!online) throw new HostError('unavailable', 'Linux Box is offline.')
        const level = sessions.levels.get(id)
        return { ...far, ...(level ? { workLevel: level } : {}) } as RemoteSessionInspect
      },
      webhooks: {
        secret: () => null,
        setSecret: async () => {},
        baseUrl: () => 'https://relay.example/hooks/',
        changed: () => {},
        fetch: globalThis.fetch,
      },
      damaged: {
        note: async () => true,
        mayBe: (_kind, id) => id === unread,
        mayUse: () => false,
        names: () => false,
      },
      emit: () => {},
      log: () => {},
      reportDebounceMs,
    })
    await manager.load()
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-turn-level-'))
    sessions = fakeSessions()
    calls = []
    far = {
      summary: { agentId: 'claude-code' } as RemoteSessionInspect['summary'],
      mode: { id: 'default', name: 'Default' },
    }
    online = true
    usedPercent = 10
    reportDebounceMs = 5
    unread = null
    await start()
    bot = await manager.create({
      name: 'Dev',
      handle: 'dev',
      agentId: 'claude-code',
      chatLevel: 'full',
      grants: [
        { kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' },
        { kind: 'project', hostId: FAR, path: '/srv/api', level: 'full' },
      ],
    })
    main = await manager.ensureMainSession(bot.id)
    sessions.turn(main)
  })

  afterEach(async () => {
    await manager.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  /** Whose turn a session is in, as a tool reads it when it is called. */
  const turnOf = (sessionId: string): Pick<DispatchParams, 'turnOrigin' | 'turnCeiling'> => ({
    turnOrigin: manager.originOf(sessionId),
    turnCeiling: manager.ceilingOf(sessionId),
  })

  /** Sends work out of a chat, or on from other work, as `start_session` does. */
  const send = (from: string, work: Partial<DispatchParams> = {}): Promise<BotRequest> =>
    manager.dispatch({
      botId: bot.id,
      ...HERE,
      title: 'Work',
      prompt: 'Do it',
      ...(sessions.records.get(from)?.origin === 'bot_work'
        ? { parentSessionId: from }
        : { source: { kind: 'main', sessionId: from, hostId: null } }),
      ...turnOf(from),
      ...work,
    })

  /** A turn that someone else set off, who may have work of `ceiling`, if anything says so. */
  const hears = (sessionId: string, ceiling?: BotGrantLevel) =>
    sessions.turn(sessionId, {
      kettu: true,
      from: { sessionId: 'x', title: 'X', outside: true, ...(ceiling ? { ceiling } : {}) },
    })

  let channelSeq = 0
  /** Work that a bound channel of the user's opened, which reports back to the main chat. */
  const fromChannel = async (maxLevel: BotGrantLevel, work: Partial<DispatchParams> = {}) => {
    const channelKey = `${GROUP}-${++channelSeq}`
    await manager.bindChannel(bot.id, channelKey, { enabled: true, maxLevel })
    return manager.dispatch({
      botId: bot.id,
      ...HERE,
      title: 'Channel',
      prompt: 'Look',
      source: { kind: 'channel', channelKey, channelTitle: 'Team' },
      ...work,
    })
  }

  /** Work that a call to a webhook of the user's opened, which may have `maxLevel`. */
  const fromHook = async (maxLevel: BotGrantLevel, work: Partial<DispatchParams> = {}) => {
    const { webhookId } = await manager.createWebhook(bot.id, {
      name: 'CI',
      instruction: 'Look at the build',
      maxLevel,
    })
    return manager.dispatch({
      botId: bot.id,
      ...HERE,
      title: 'Hook',
      prompt: 'Look',
      source: { kind: 'webhook', webhookId },
      ...work,
    })
  }

  /** The work goes through its turn, and says to the session that sent it out how that went. */
  const finish = async (work: BotRequest) => {
    const { sessionId, targetHostId } = await current(work.id)
    const before = sessions.reports.length
    const update = async (state: { status: string; lastTurnReason?: 'end_turn' }) => {
      const seen = {
        sessionId: sessionId!,
        permissionCount: 0,
        lastTurnEndedAt: Date.now(),
        ...state,
      }
      if (targetHostId === null) await manager.onLocalSessionUpdate(seen)
      else await manager.onRemoteEvent({ kind: 'session_update', hostId: targetHostId, ...seen })
    }
    await update({ status: 'running' })
    await update({ status: 'ready', lastTurnReason: 'end_turn' })
    return vi.waitFor(() => {
      const report = sessions.reports[before]
      expect(report).toBeDefined()
      return { to: report!.to, outside: report!.from.outside, ceiling: report!.from.ceiling }
    }, PATIENT)
  }
  const MINE = { outside: undefined, ceiling: null }

  const current = async (id: string) =>
    (await manager.workOf(bot.id)).find((request) => request.id === id)!

  const running = (id: string) =>
    vi.waitFor(async () => {
      const request = await current(id)
      expect(request.status).toBe('running')
      return request
    }, PATIENT)

  const option = (id: string, kind: PermissionOption['kind']) => ({ id, name: id, kind })
  /** Work waits for an answer that its Bot may give, and tells the chat it came from. */
  const asks = (work: BotRequest, asked: Partial<PendingPermission> = {}) =>
    manager.onWorkPermissionRequested({
      workSessionId: work.sessionId!,
      botId: bot.id,
      botRequestId: work.id,
      requestId: 'ask-1',
      ...(work.targetHostId !== null ? { remoteRequestId: 'their-ask-1' } : {}),
      toolEntryId: 'tool-1',
      toolTitle: 'Look around',
      toolKind: 'other',
      agentId: 'claude-code',
      hostId: work.targetHostId,
      hostName: null,
      projectPath: work.projectPath,
      locations: [],
      permission: {
        requestId: 'ask-1',
        options: [option('allow', 'allow_once'), option('deny', 'reject_once')],
        ...asked,
      },
      reason: 'other',
      requiresUser: false,
    })
  /** The main chat answers for the work in the turn it is in, as `answer_work_request` does. */
  const answer = (work: BotRequest, given: BotWorkPermissionAnswer = { optionId: 'allow' }) =>
    manager.answerWorkRequestFromBot({
      botId: bot.id,
      workSessionId: work.sessionId!,
      requestId: 'ask-1',
      answer: given,
      sentBy: { sessionId: main, origin: manager.originOf(main), ceiling: manager.ceilingOf(main) },
    })

  /** Restarts the manager on its ledger of work, once `edit` has changed that. */
  const restartOn = async (edit: (requests: BotRequest[]) => BotRequest[]) => {
    await manager.dispose()
    const file = path.join(dir, 'state', 'bots-requests.json')
    const ledger = JSON.parse(await readFile(file, 'utf8')) as { requests: BotRequest[] }
    const next = edit(ledger.requests)
    await writeFile(file, JSON.stringify({ ...ledger, requests: next }))
    const db = new DatabaseSync(path.join(dir, 'state', 'bots.db'))
    try {
      const byId = new Map(next.map((request) => [request.id, request]))
      const rows = db.prepare('SELECT id FROM requests').all() as { id: string }[]
      const update = db.prepare('UPDATE requests SET json = ? WHERE id = ?')
      const remove = db.prepare('DELETE FROM requests WHERE id = ?')
      for (const { id } of rows) {
        const updated = byId.get(id)
        if (updated) update.run(JSON.stringify(updated), id)
        else remove.run(id)
      }
    } finally {
      db.close()
    }
    await start()
  }

  /** What the session of the work was started with. */
  const startedWith = (work: BotRequest) => {
    if (work.targetHostId !== null) {
      const call = calls.find((item) => item.title === work.title)!
      return { level: call.permissionMode, mode: call.mode }
    }
    const call = vi
      .mocked(sessions.bridge.createWorkSession)
      .mock.calls.map(([params]) => params)
      .findLast((params) => params.title === work.title)!
    return { level: call.level, mode: call.mode }
  }

  /** The user's own chat with the Bot: the main one, or another they opened. */
  const openChat = async (which: 'main' | 'own') => {
    if (which === 'main') return main
    const { chatId } = await manager.newChat(bot.id)
    const { sessionId } = await manager.sendChat({ botId: bot.id, chatId, text: 'Hello' })
    return sessionId
  }

  describe.each(['main', 'own'] as const)('in the %s chat', (which) => {
    it.each([
      ['here', HERE],
      ['on another computer', THERE],
    ] as const)('follows who set off the turn, for work %s', async (_name, place) => {
      const chat = await openChat(which)
      expect(await send(chat, { ...place, title: 'Mine' })).toMatchObject({ level: 'full' })

      for (const [ceiling, level] of [
        ['full', 'commands'],
        ['commands', 'commands'],
        ['write', 'write'],
        ['read', 'read'],
        [undefined, 'read'],
      ] as const) {
        hears(chat, ceiling)
        const work = await send(chat, { ...place, title: `Theirs ${ceiling}` })
        expect(work.level).toBe(level)
        if (place === HERE) expect(startedWith(work).level).toBe(level)
        else expect(startedWith(work).level).not.toBe('full-access')
      }

      // What the user writes next is theirs again.
      sessions.turn(chat)
      expect(await send(chat, { ...place, title: 'Mine again' })).toMatchObject({ level: 'full' })
    })

    it('gives no more to a mode or a level the turn asks for', async () => {
      const chat = await openChat(which)
      hears(chat, 'write')
      for (const place of [HERE, THERE, FOLDER]) {
        const work = await send(chat, {
          ...place,
          title: `Asks ${place.targetHostId} ${place.projectPath}`,
          mode: 'bypassPermissions',
          level: 'full',
        })
        expect(work.level).toBe('write')
        expect(work.requestedMode).toBeUndefined()
        expect(startedWith(work).mode ?? null).toBeNull()
      }
      sessions.turn(chat)
      const mine = await send(chat, { title: 'Mine', mode: 'bypassPermissions' })
      expect(mine).toMatchObject({ level: 'full', requestedMode: 'bypassPermissions' })
    })
  })

  it('leaves the user, their private chat, a Routine and the user’s own work as they are', async () => {
    const levels = async (work: Partial<DispatchParams> = {}) => [
      (await send(main, work)).level,
      (await send(main, { ...THERE, ...work })).level,
      (await send(main, { ...FOLDER, ...work })).level,
    ]
    expect(turnOf(main).turnOrigin).toBe('owner')
    expect(await levels()).toEqual(['full', 'full', 'full'])

    sessions.turn(main, { channel: { direct: true } as never })
    expect(turnOf(main).turnOrigin).toBe('owner_channel')
    expect(await levels()).toEqual(['full', 'full', 'full'])

    expect(await levels({ source: ROUTINE, turnOrigin: undefined })).toEqual([
      'full',
      'full',
      'full',
    ])

    // Work of the user's own reports back, here and from the other computer.
    for (const place of [HERE, THERE, FOLDER]) {
      expect(await finish(await send(main, place))).toEqual({ to: main, ...MINE })
      expect(turnOf(main)).toEqual({ turnOrigin: 'unattended', turnCeiling: undefined })
      expect(await levels()).toEqual(['full', 'full', 'full'])
    }
  })

  it('takes the ceiling from the work whose report set off the turn', async () => {
    for (const [maxLevel, level] of [
      ['full', 'commands'],
      ['commands', 'commands'],
      ['write', 'write'],
      ['read', 'read'],
    ] as const) {
      const report = await finish(await fromChannel(maxLevel))
      expect(report).toEqual({ to: main, outside: true, ceiling: maxLevel })
      expect(turnOf(main)).toEqual({ turnOrigin: 'outside', turnCeiling: level })
      expect((await send(main)).level).toBe(level)
      expect((await send(main, THERE)).level).toBe(level)
      expect((await send(main, FOLDER)).level).toBe(level)
    }
  })

  it('takes the lowest ceiling of the work one report is about', async () => {
    // Long enough for all three to end before the report goes out.
    reportDebounceMs = 500
    await manager.dispose()
    await start()
    const work = [await fromChannel('commands'), await fromChannel('write'), await send(main)]
    await Promise.all(work.map(finish))
    expect(sessions.reports).toHaveLength(1)
    expect(turnOf(main)).toEqual({ turnOrigin: 'outside', turnCeiling: 'write' })
  })

  describe('however long the work waits', () => {
    it('in line, and after other work, whatever turn its chat is in by then', async () => {
      await manager.update(bot.id, { limits: { maxConcurrent: 1 } } as BotChanges)
      const first = await send(main, { title: 'First' })
      hears(main, 'write')
      const queued = await send(main, { title: 'Queued' })
      const after = await send(main, { title: 'After', after: queued.id })
      expect([queued.status, after.status]).toEqual(['queued', 'queued'])

      sessions.turn(main)
      await finish(first)
      expect(await running(queued.id)).toMatchObject({ level: 'write' })
      expect(startedWith(queued).level).toBe('write')
      sessions.turn(main)
      await finish(queued)
      expect(await running(after.id)).toMatchObject({ level: 'write' })
      expect(startedWith(after).level).toBe('write')
    })

    it('for its computer to come online', async () => {
      online = false
      hears(main, 'commands')
      const held = await send(main, THERE)
      expect(held.status).toBe('waiting_host')
      sessions.turn(main)
      online = true
      expect(await manager.retryPending(held.id)).toMatchObject({ level: 'commands' })
      expect(startedWith(held).level).not.toBe('full-access')
    })

    it('through a restart, along with what comes of it', async () => {
      await manager.update(bot.id, { limits: { maxConcurrent: 1 } } as BotChanges)
      const first = await send(main, { ...THERE, title: 'First' })
      hears(main, 'write')
      const queued = await send(main, { ...FOLDER, title: 'Queued' })
      expect(queued.status).toBe('queued')
      sessions.turn(main)

      await manager.dispose()
      await start()
      await finish(first)
      const work = await running(queued.id)
      expect(work.level).toBe('write')
      sessions.turn(work.sessionId!)
      const next = await send(work.sessionId!, { ...THERE, title: 'Next' })
      expect(next.level).toBe('write')
      const theirs = { outside: true, ceiling: 'write' }
      expect(await finish(next)).toEqual({ to: work.sessionId, ...theirs })
      expect(await finish(work)).toEqual({ to: main, ...theirs })
    })
  })

  it('counts a ceiling it cannot read as the lowest', async () => {
    hears(main, 'commands')
    const work = await send(main, FOLDER)
    await restartOn(([kept]) => {
      expect(kept!.turnCeiling).toBe('commands')
      return [{ ...kept!, turnCeiling: 'everything' as never }]
    })
    expect(manager.folderDispatchLevel(work.sessionId!)).toBe('read')

    // The same when the work it goes back to did not read, which may have come from anyone.
    sessions.turn(main)
    const sender = await send(main, { ...FOLDER, title: 'Sender' })
    const next = await send(sender.sessionId!, { ...FOLDER, title: 'Next' })
    hears(next.sessionId!, 'commands')
    expect(manager.ceilingOf(next.sessionId!)).toBe('commands')
    unread = sender.id
    await restartOn((requests) => requests.filter((request) => request.id !== sender.id))
    expect(manager.ceilingOf(next.sessionId!)).toBe('read')
  })

  it('does not raise work that is redone or asked for again', async () => {
    hears(main, 'write')
    for (const place of [HERE, FOLDER]) {
      const work = await send(main, {
        ...place,
        title: 'Once',
        dedupKey: `key ${place.projectPath}`,
      })
      sessions.turn(main)
      // The same work asked for again is the work there is.
      const again = await send(main, {
        ...place,
        title: 'Once',
        dedupKey: `key ${place.projectPath}`,
      })
      expect(again).toMatchObject({ id: work.id, level: 'write' })
      await finish(work)
      sessions.turn(main)
      const redone = await send(main, { ...place, title: 'Redone', retryOf: work.id })
      expect(redone.level).toBe('write')
      expect(startedWith(redone).level).toBe('write')
      hears(main, 'write')
    }
  })

  describe('from work that sends on more', () => {
    it('holds what such work sends on to the same level', async () => {
      hears(main, 'write')
      const work = await send(main, FOLDER)
      // Even in a turn the user sets off there: the work itself is still someone else's.
      sessions.turn(work.sessionId!)
      const next = await send(work.sessionId!)
      expect(next.level).toBe('write')
      expect(startedWith(next)).toEqual({ level: 'write', mode: undefined })
      expect(manager.folderDispatchLevel(work.sessionId!)).toBe('write')

      // Its own record says so, for when the ledger no longer has the work that sent it.
      const last = await send(work.sessionId!, { ...FOLDER, title: 'Last' })
      await restartOn((requests) => requests.filter((request) => request.id !== work.id))
      const { id } = await manager.create({
        name: 'Helper',
        handle: 'helper',
        agentId: 'claude-code',
      })
      const job = { botId: id, sessionId: last.sessionId!, text: 'Take this over' }
      await expect(manager.handoff(job)).rejects.toThrow('cannot be handed to any Bot')
    })

    it('holds the user’s own work to the turn it is in', async () => {
      const work = await send(main, FOLDER)
      const session = work.sessionId!
      expect(work.level).toBe('full')
      expect((await send(session, { title: 'Mine' })).level).toBe('full')

      hears(session, 'commands')
      expect((await send(session, { title: 'Theirs' })).level).toBe('commands')
      expect((await send(session, { ...THERE, title: 'Theirs there' })).level).toBe('commands')
      expect(manager.folderDispatchLevel(session, manager.ceilingOf(session))).toBe('commands')
      hears(session)
      expect((await send(session, { title: 'Unknown' })).level).toBe('read')
      sessions.turn(session)
      expect((await send(session, { title: 'Mine again' })).level).toBe('full')
    })

    it('reports as whoever set off its last turn', async () => {
      const work = await send(main, FOLDER)
      hears(work.sessionId!, 'write')
      expect(await finish(work)).toEqual({ to: main, outside: true, ceiling: 'write' })
      expect((await send(main)).level).toBe('write')
      hears(work.sessionId!)
      await manager.rearmForRework(null, work.sessionId!)
      expect(await finish(work)).toEqual({ to: main, outside: true, ceiling: 'read' })
      // Until the user writes there.
      sessions.turn(work.sessionId!)
      await manager.rearmForRework(null, work.sessionId!, { byUser: true })
      expect(await finish(work)).toEqual({ to: main, ...MINE })
      expect((await send(main)).level).toBe('full')
    })

    it('lets a Routine’s run go above its own level in its own turns only', async () => {
      const run = await send(main, {
        ...FOLDER,
        source: ROUTINE,
        turnOrigin: undefined,
        level: 'write',
      })
      expect(run.level).toBe('write')
      expect((await send(run.sessionId!, { title: 'Its own' })).level).toBe('full')
      hears(run.sessionId!, 'commands')
      expect((await send(run.sessionId!, { title: 'Theirs' })).level).toBe('write')
    })
  })

  it('judges a follow-up to a job handed over by the turn that wrote it', async () => {
    const helper = await manager.create({
      name: 'Helper',
      handle: 'helper',
      agentId: 'claude-code',
    })
    const { botSessionId } = await manager.handoff({
      botId: helper.id,
      sessionId: main,
      text: 'Take this over',
      ...turnOf(main),
    })
    const followUp = manager.handoffFollowUp(
      main,
      botSessionId!,
      'One more thing',
      false,
      manager.originOf(main),
      manager.ceilingOf(main),
    )
    hears(main, 'commands')
    await followUp
    expect(turnOf(botSessionId!)).toEqual({ turnOrigin: 'unattended', turnCeiling: undefined })
  })

  it('judges the user’s own work by the turn that sent it, not the one its chat is in later', async () => {
    await manager.update(bot.id, { limits: { maxConcurrent: 1 } } as BotChanges)
    const first = await send(await openChat('own'), { title: 'First' })
    const queued = await send(main, { ...FOLDER, title: 'Queued' })
    expect(queued.status).toBe('queued')
    hears(main)
    await finish(first)
    const work = await running(queued.id)
    expect(turnOf(main)).toEqual({ turnOrigin: 'outside', turnCeiling: 'read' })
    expect(turnOf(work.sessionId!)).toEqual({ turnOrigin: 'unattended', turnCeiling: undefined })

    await manager.update(bot.id, { limits: { maxConcurrent: null } } as BotChanges)
    const next = await send(work.sessionId!, { title: 'Next' })
    expect(next.level).toBe('full')
    expect(await finish(next)).toEqual({ to: work.sessionId, ...MINE })
    expect(await finish(work)).toEqual({ to: main, ...MINE })
    expect(turnOf(main)).toEqual({ turnOrigin: 'unattended', turnCeiling: undefined })
    expect((await send(main, { title: 'Last' })).level).toBe('full')
  })

  it('goes on with the turn in a chat the Bot opens for it', async () => {
    const open = () =>
      manager.openSiblingChat({
        callerSessionId: main,
        title: 'Look',
        brief: 'Look into it',
        startTurn: true,
      })
    // The chat that asked is in another turn each time the new one is there.
    hears(main, 'write')
    let opening = open()
    sessions.turn(main)
    expect((await send((await opening).sessionId)).level).toBe('write')
    opening = open()
    hears(main, 'write')
    expect((await send((await opening).sessionId)).level).toBe('full')
  })

  it('marks what work on another computer reports once such a turn wrote to it', async () => {
    const work = await send(main, THERE)
    const wrote = (ceiling: BotGrantLevel | undefined) =>
      manager.rearmForRework(FAR, work.sessionId!, { sentBy: { origin: 'outside', ceiling } })
    await wrote('write')
    // A higher one later does not raise it, nor does a turn of the user's own.
    await wrote('commands')
    await manager.rearmForRework(FAR, work.sessionId!, {
      sentBy: { origin: 'owner', ceiling: undefined },
    })
    await manager.dispose()
    await start()
    expect(await finish(work)).toEqual({ to: main, outside: true, ceiling: 'write' })
    expect((await send(main)).level).toBe('write')
  })

  it('counts what work on another computer heard from someone else there as the lowest', async () => {
    const work = await send(main, THERE)
    // That computer says no more than that they had a part in it.
    await manager.onRemoteEvent({
      kind: 'session_update',
      hostId: FAR,
      sessionId: work.sessionId!,
      status: 'running',
      permissionCount: 0,
      received: 'outside',
    })
    expect(await finish(work)).toEqual({ to: main, outside: true, ceiling: 'read' })
    expect((await send(main)).level).toBe('read')
  })

  it('holds nothing back that the user sends beside something from outside', async () => {
    const helper = await manager.create({
      name: 'Helper',
      handle: 'helper',
      agentId: 'claude-code',
    })
    // They set off this turn, while something that another one started still runs.
    const beside = { turnOrigin: 'outside' as const, turnCeiling: undefined }
    await manager.update(bot.id, { limits: { maxDaily: 1 } } as BotChanges)
    usedPercent = 99
    for (const place of [HERE, THERE, FOLDER]) {
      const work = await send(main, { ...place, ...beside, title: 'Once' })
      expect(work).toMatchObject({ level: 'full', turnOrigin: 'outside' })
      expect(work.turnCeiling).toBeUndefined()
      expect(await finish(work)).toEqual({ to: main, outside: true, ceiling: null })
      const again = await send(main, { ...place, ...beside, title: 'Again', retryOf: work.id })
      expect(again).toMatchObject({ level: 'full', turnOrigin: 'outside' })
    }
    const job = { botId: helper.id, sessionId: main, text: 'Take this over' }
    const { botSessionId } = await manager.handoff({ ...job, ...beside })
    const more = manager.handoffFollowUp(main, botSessionId!, 'One more thing', false, 'outside')
    await expect(more).resolves.toMatchObject({ delivered: expect.any(String) })
  })

  it('hands nothing on to another Bot', async () => {
    const helper = await manager.create({
      name: 'Helper',
      handle: 'helper',
      agentId: 'claude-code',
    })
    const handOver = (sessionId: string) =>
      manager.handoff({
        botId: helper.id,
        sessionId,
        text: 'Take this over',
        ...turnOf(sessionId),
      })
    const job = await handOver(main)
    const own = await send(main, FOLDER)

    hears(main, 'commands')
    await expect(handOver(main)).rejects.toThrow('cannot be handed to any Bot')
    const writes = ['One more thing', false, 'outside', 'commands'] as const
    await expect(manager.handoffFollowUp(main, job.botSessionId!, ...writes)).rejects.toThrow(
      'cannot be handed to any Bot',
    )
    const work = await send(main, FOLDER)
    // Nor does the work sent out then, whoever writes to it next.
    sessions.turn(work.sessionId!)
    await expect(handOver(work.sessionId!)).rejects.toThrow('cannot be handed to any Bot')
    // The user's own work does, except in such a turn.
    await expect(handOver(own.sessionId!)).resolves.toBeDefined()
    hears(own.sessionId!, 'commands')
    await expect(handOver(own.sessionId!)).rejects.toThrow('cannot be handed to any Bot')

    sessions.turn(main)
    await expect(handOver(main)).resolves.toBeDefined()
  })

  it('holds work from outside to its level when the user gives it away in person', async () => {
    const helper = await manager.create({
      name: 'Helper',
      handle: 'helper',
      agentId: 'claude-code',
      chatLevel: 'full',
    })
    /** The levels of what takes the place of the work, at the other Bot and back again. */
    const give = async ({ id }: BotRequest) => {
      const { handoff } = await manager.reassign({
        requestId: id,
        target: { kind: 'bot', botId: helper.id },
      })
      const job = (await manager.workOf(helper.id)).find(
        ({ source }) => source.handoffId === handoff!.id,
      )
      const { request } = await manager.reassign({
        handoffId: handoff!.id,
        target: { kind: 'self', hostId: null, projectPath: HERE.projectPath },
      })
      return [job!.level, request!.level]
    }
    const [hook, mine] = [await fromHook('write'), await send(main)]
    // Nor does the plan limit stop them.
    usedPercent = 99
    expect(await give(hook)).toEqual(['write', 'write'])
    expect(await give(mine)).toEqual(['full', 'full'])
  })

  it('counts against the daily limit and the plan limit, which never stop the user', async () => {
    const both = async (from: string) => [
      await send(from).then(
        () => 'started',
        (error: Error) => error.message,
      ),
      await send(from, FOLDER).then(
        () => 'started',
        (error: Error) => error.message,
      ),
    ]
    await manager.update(bot.id, { limits: { maxDaily: 1 } } as BotChanges)
    expect(await both(main)).toEqual(['started', 'started'])
    hears(main, 'commands')
    expect(await both(main)).toEqual([
      expect.stringContaining('daily'),
      expect.stringContaining('daily'),
    ])

    await manager.update(bot.id, { limits: { maxDaily: null } } as BotChanges)
    usedPercent = 99
    expect(await both(main)).not.toContain('started')
    sessions.turn(main)
    expect(await both(main)).toEqual(['started', 'started'])
  })

  describe('with an entry of its own', () => {
    it('keeps a webhook and a channel to what the user set for them', async () => {
      await manager.bindChannel(bot.id, GROUP, { enabled: true, maxLevel: 'full' })
      const known = { turnOrigin: 'outside' as const }
      expect((await fromHook('full', known)).level).toBe('full')
      const hook = await fromHook('write', known)
      expect(hook.level).toBe('write')
      // What it sends on is held to that as well, whoever else writes to it.
      sessions.turn(hook.sessionId!, { from: { sessionId: 'x', title: 'X', ceiling: null } })
      expect(turnOf(hook.sessionId!)).toEqual({ turnOrigin: 'outside', turnCeiling: 'write' })
      const source = { kind: 'channel' as const, channelKey: GROUP, channelTitle: 'Team' }
      const params = { botId: bot.id, ...HERE, title: 'Group', prompt: 'Look', source }
      expect((await manager.dispatch({ ...params, ...known })).level).toBe('full')
    })

    /** A group's chat in a channel that goes no further than `maxLevel`. */
    const groupOf = async (maxLevel: BotGrantLevel) => {
      await manager.bindChannel(bot.id, GROUP, { enabled: true, maxLevel })
      const group = sessions.add('bot_main', {
        botId: bot.id,
        role: 'main',
        sourceKind: 'channel',
      })
      const kept = (manager as unknown as { bots: Map<string, Bot> }).bots.get(bot.id)!
      kept.chats = [
        ...(kept.chats ?? []),
        {
          id: 'chat-group',
          kind: 'channel',
          sessionId: group,
          title: 'Team',
          archived: false,
          createdAt: 1,
          updatedAt: 1,
          channel: { channelKey: GROUP, chatId: 'team' },
        },
      ]
      return group
    }

    /** The turn the group's chat runs: of one who may act there, or who may only ask. */
    const hearsIn = (group: string, access: BotTurnAccess, cap: BotGrantLevel) => {
      const level = access === 'act' ? cap : 'read'
      sessions.bridge.turnLevel = (id) => (id === group ? level : null)
      const rank = (grantLevelRank(level) + 1) as ModeRank
      sessions.bridge.starterRank = (id) => (id === group ? rank : null)
    }

    it.each([
      ['act', 'read', 'read'],
      ['act', 'write', 'write'],
      ['act', 'commands', 'commands'],
      ['act', 'full', 'full'],
      ['ask', 'write', 'read'],
      ['ask', 'commands', 'read'],
      ['ask', 'full', 'read'],
    ] as const)(
      'lets one who may %s in a channel that goes to %s have work at %s',
      async (access, cap, level) => {
        const group = await groupOf(cap)
        hearsIn(group, access, cap)
        const work = await send(group)
        const folder = await send(group, { ...FOLDER, title: 'Folder' })
        const far = await send(group, { ...THERE, title: 'Far' })
        expect([work.level, folder.level, far.level]).toEqual([level, level, level])
        expect([work.source.access, startedWith(work).level]).toEqual([
          level === 'read' ? 'ask' : 'act',
          level,
        ])
        // What the work sends on goes no further either.
        const next = await send(folder.sessionId!, { title: 'Next' })
        expect(next.level).toBe(minGrantLevel(level, 'commands'))
      },
    )

    it.each([
      ['commands', 'write', 'write'],
      ['commands', 'read', 'read'],
      ['write', 'full', 'write'],
    ] as const)(
      'goes on at what a channel at %s allows once the owner sets it to %s',
      async (before, after, level) => {
        await manager.update(bot.id, { limits: { maxConcurrent: 1 } } as BotChanges)
        const group = await groupOf(before)
        hearsIn(group, 'act', before)
        const first = await send(group, { title: 'First' })
        const queued = await send(group, { title: 'Queued' })
        expect([first.level, queued.status, queued.level]).toEqual([before, 'queued', before])

        await manager.bindChannel(bot.id, GROUP, { enabled: true, maxLevel: after })
        expect(manager.turnCeiling(first.sessionId!, null)).toBe(level)
        await finish(first)
        expect(await running(queued.id)).toMatchObject({ level })
        expect(startedWith(queued).level).toBe(level)
      },
    )

    it('leaves the work of a channel on hold at reading', async () => {
      const group = await groupOf('commands')
      hearsIn(group, 'act', 'commands')
      const before = await send(group)
      const kept = (manager as unknown as { bots: Map<string, Bot> }).bots.get(bot.id)!
      kept.grantHolds = [{ kind: 'channel', channelKey: GROUP }] as Bot['grantHolds']
      expect((await send(group, { title: 'Held' })).level).toBe('read')
      expect((await send(group, { ...FOLDER, title: 'Held folder' })).level).toBe('read')
      expect(manager.turnCeiling(before.sessionId!, null)).toBe('read')
    })

    it("holds a group's work in the Bot's folder to the mode its chat is in", async () => {
      const group = await groupOf('full')
      // The owner picked one that asks at every step, and who writes may act.
      sessions.bridge.starterRank = (id) => (id === group ? 1 : null)
      expect((await send(group, { ...FOLDER, title: 'Folder' })).level).toBe('read')
      expect((await send(group)).level).toBe('full')
    })

    it('keeps a group chat to its own level, and to that of what it hears of', async () => {
      const group = await groupOf('full')
      expect(turnOf(group)).toEqual({ turnOrigin: 'outside', turnCeiling: 'full' })
      expect((await send(group)).level).toBe('full')
      hears(group, 'write')
      expect((await send(group)).level).toBe('write')
      // A message of the user's own work does not make the group's chat the user's.
      sessions.turn(group, { kettu: true, from: { sessionId: 'x', title: 'X', ceiling: null } })
      expect(turnOf(group)).toEqual({ turnOrigin: 'outside', turnCeiling: 'full' })
    })
  })

  describe('for open work a call of its entry may go on with', () => {
    /** An entry of the user's whose calls are all about one build, and the levels of its work. */
    const entry = async (maxLevel: BotGrantLevel, place: typeof HERE | typeof THERE) => {
      const { webhookId } = await manager.createWebhook(bot.id, {
        name: 'CI',
        instruction: 'Look at the build',
        authMode: 'none',
        project: { hostId: place.targetHostId, path: place.projectPath, name: 'app' },
        maxLevel,
      })
      let calls = 0
      const call = () =>
        manager.handleWebhookCall({
          deliveryId: `wh-${++calls}`,
          entryId: webhookId,
          method: 'POST',
          headers: { 'x-kettu-key': 'build-7' },
          body: Buffer.from('{}'),
          receivedAt: Date.now(),
        })
      const levels = async () => (await manager.workOf(bot.id)).map(({ level }) => level)
      return { webhookId, call, levels }
    }
    /** The user lets the work open so far do more. */
    const raise = async (level: BotGrantLevel) => {
      for (const work of await manager.workOf(bot.id)) sessions.levels.set(work.sessionId!, level)
    }

    it.each([
      ['here', HERE],
      ['on another computer', THERE],
    ])('leaves that %s to the user once it can do more', async (_name, place) => {
      const { call, levels } = await entry('write', place)
      await call()
      await call()
      expect(await levels()).toEqual(['write'])
      await raise('full')
      // Two at once open one between them, which a later one goes on with.
      await Promise.all([call(), call()])
      await call()
      expect(await levels()).toEqual(['write', 'write'])
    })

    it('goes by the turn it joins as well as by the entry', async () => {
      const { webhookId, call, levels } = await entry('write', HERE)
      await call()
      await manager.updateWebhook(bot.id, webhookId, { maxLevel: 'commands' })
      await raise('commands')
      await call()
      expect((await levels()).sort()).toEqual(['commands', 'write'])
    })

    it('goes on with nothing that ends as its level is read', async () => {
      const { call, levels } = await entry('write', HERE)
      await call()
      const [first] = await manager.workOf(bot.id)
      sessions.bridge.workLevel = async () => {
        await manager.cancelRequest(first!.id)
        return 'write'
      }
      await call()
      expect(await levels()).toEqual(['write', 'write'])
      expect((await current(first!.id)).status).toBe('cancelled')
    })

    it('has it wait while the computer that has it does not answer', async () => {
      const { call, levels } = await entry('write', THERE)
      expect(await call()).toEqual({ status: 'accepted' })
      online = false
      expect(await call()).toEqual({ status: 'rate_limited' })
      online = true
      expect(await call()).toEqual({ status: 'accepted' })
      expect(await levels()).toEqual(['write'])
    })
  })

  it('asks for, and reaches the user’s sessions with, no more than the turn allows', async () => {
    const work = await send(main, FOLDER)
    const app = { hostId: null, projectPath: '/Users/dev/app' }
    const ref: BotSessionRef = { botId: bot.id, role: 'work', requestId: work.id }
    const levels = (ceiling?: BotGrantLevel) => [
      manager.mainDispatchLevel(bot.id, main, ceiling),
      manager.folderDispatchLevel(work.sessionId!, ceiling),
      manager.userSessionLevel(bot.id, main, null, app, ceiling),
      manager.userSessionLevel(bot.id, work.sessionId!, ref, app, ceiling),
    ]
    expect(levels()).toEqual(['full', 'full', 'full', 'full'])
    expect(levels('commands')).toEqual(['commands', 'commands', 'commands', 'commands'])
    expect(levels('read')).toEqual(['read', 'read', 'read', 'read'])
  })

  describe('towards work that can do more than the turn', () => {
    const PLACES = [
      ['here', HERE],
      ['on another computer', THERE],
    ] as const

    it.each(PLACES)('leaves what work %s asks to the user', async (_name, place) => {
      const work = await send(main, place)
      await asks(work)
      hears(main, 'commands')
      for (const given of [{ optionId: 'allow' }, { optionId: 'deny' }]) {
        await expect(answer(work, given)).rejects.toThrow('escalate_work_request')
      }
      expect(sessions.answers).toEqual([])

      // The user has said something since.
      sessions.turn(main)
      await answer(work)
      expect(sessions.answers).toEqual([
        { to: work.sessionId, answer: { optionId: 'allow' }, from: undefined },
      ])
    })

    it.each(PLACES)('answers for work %s that can do no more, as that turn', async (_n, place) => {
      const work = await send(main, { ...place, level: 'write' })
      await asks(work)
      hears(main, 'write')
      await answer(work)
      const [given] = sessions.answers
      expect(given).toMatchObject({ to: work.sessionId, answer: { optionId: 'allow' } })
      const marks = { outside: true, ceiling: 'write', turnOrigin: 'outside' }
      expect(given!.from).toMatchObject({ sessionId: main, ...marks })
      // Its report then goes back as one of that turn.
      if (place === HERE) sessions.turn(work.sessionId!, { kettu: true, from: given!.from })
      expect(await finish(work)).toEqual({ to: main, outside: true, ceiling: 'write' })
    })

    it('has a plan carried out in no mode that goes further than the turn', async () => {
      const options = [
        option('exit-plan-auto', 'allow_always'),
        option('exit-plan-accept-edits', 'allow_always'),
        option('another-way', 'allow_once'),
        option('reject', 'reject_once'),
      ]
      const plan = { markdown: '# Plan', previous: null }
      hears(main, 'write')
      const work = await send(main)
      await asks(work, { plan, options })
      for (const optionId of ['exit-plan-auto', 'another-way']) {
        await expect(answer(work, { optionId })).rejects.toThrow('escalate_work_request')
      }
      await answer(work, { optionId: 'exit-plan-accept-edits' })
      expect(sessions.answers).toHaveLength(1)

      sessions.turn(main)
      const mine = await send(main, { ...FOLDER, title: 'Mine' })
      await asks(mine, { plan, options })
      await answer(mine, { optionId: 'exit-plan-auto' })
      expect(sessions.answers).toHaveLength(2)
    })

    it.each([...PLACES, ['in the folder of the Bot', FOLDER] as const])(
      'does not redo work %s',
      async (_name, place) => {
        const work = await send(main, place)
        await finish(work)
        hears(main, 'commands')
        const count = (await manager.workOf(bot.id)).length
        const redo = { ...place, title: 'Again', retryOf: work.id }
        await expect(send(main, redo)).rejects.toThrow('Tell the user')
        expect(await manager.workOf(bot.id)).toHaveLength(count)
        expect((await current(work.id)).supersededBy).toBeUndefined()

        sessions.turn(main)
        const redone = await send(main, redo)
        expect((await current(work.id)).supersededBy).toBe(redone.id)
      },
    )

    it('goes by every attempt it takes over from, before it asks the user for anything', async () => {
      hears(main, 'write')
      const first = await send(main)
      await finish(first)
      hears(main, 'write')
      const second = await send(main, { title: 'Second', retryOf: first.id })
      await finish(second)
      // The user has let it do more since.
      sessions.levels.set(second.sessionId!, 'full')
      const no = { kind: 'not_granted' as const, message: 'No.', waiting: false }
      const ask = vi.fn(async () => no)
      const redo = async () => {
        hears(main, 'write')
        return manager.dispatchAsking(
          {
            botId: bot.id,
            targetHostId: null,
            projectPath: '/Users/dev/other',
            title: 'Third',
            prompt: 'Do it',
            retryOf: first.id,
            source: { kind: 'main', sessionId: main, hostId: null },
            ...turnOf(main),
          },
          main,
          ask,
        )
      }
      const refused = await redo()
      expect(refused).toMatchObject({ ok: false, code: 'forbidden' })
      // So does the attempt it names, although another took its place.
      sessions.levels.set(first.sessionId!, 'full')
      sessions.levels.set(second.sessionId!, 'write')
      expect(await redo()).toMatchObject({ ok: false, code: 'forbidden' })
      expect(ask).not.toHaveBeenCalled()

      sessions.levels.set(first.sessionId!, 'write')
      await redo()
      expect(ask).toHaveBeenCalled()
    })

    it('redoes nothing on a computer that does not answer', async () => {
      hears(main, 'write')
      const work = await send(main, THERE)
      await finish(work)
      hears(main, 'write')
      const again = () => send(main, { title: 'Again', retryOf: work.id })
      online = false
      await expect(again()).rejects.toThrow('Tell the user')
      online = true
      expect((await again()).attempt).toBe(2)
    })

    it('reads the level of work where the work is, and beside what it was given', async () => {
      const level = (work: BotRequest) => manager.workLevel(work.targetHostId, work.sessionId!)
      const here = await send(main, { level: 'write' })
      expect(await level(here)).toBe('write')
      sessions.levels.set(here.sessionId!, 'full')
      expect(await level(here)).toBe('full')

      const there = await send(main, { ...THERE, level: 'write' })
      const mode = (id: string) => ({ mode: { id, name: id } })
      // A computer of an earlier version says no level, so the mode it tells stands in for it.
      for (const [seen, expected] of [
        [mode('default'), 'write'],
        [mode('auto'), 'commands'],
        [mode('bypassPermissions'), 'full'],
        [mode('something-new'), 'full'],
        [{ mode: null }, 'full'],
        [{ ...mode('default'), workLevel: 'full' }, 'full'],
        [{ ...mode('bypassPermissions'), workLevel: 'commands' }, 'commands'],
        [{ ...mode('default'), workLevel: 'read' }, 'write'],
        [{ ...mode('default'), workLevel: 'everything' }, 'full'],
      ] as [Partial<RemoteSessionInspect>, BotGrantLevel][]) {
        far = { ...far, workLevel: undefined, ...seen }
        expect(await level(there), JSON.stringify(seen)).toBe(expected)
      }
      // Nor is work that no record tells of taken for a low one.
      far = { ...far, ...mode('default'), workLevel: undefined }
      expect(await manager.workLevel(FAR, 'someone-else')).toBe('full')
    })
  })

  it('leaves the ceilings out of the list clients get', async () => {
    hears(main, 'commands')
    const work = await send(main, THERE)
    await manager.rearmForRework(FAR, work.sessionId!, {
      sentBy: { origin: 'outside', ceiling: 'commands' },
    })
    const shown = (await manager.list()).requests.find((request) => request.id === work.id)
    expect(shown?.level).toBe('commands')
    expect(shown).not.toHaveProperty('turnCeiling')
    expect(shown).not.toHaveProperty('reportCeiling')
  })
})
