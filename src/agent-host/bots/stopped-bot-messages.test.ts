// A Bot's Claude Code sessions the user stops while messages still wait for their calls, with the
// real SessionManager and BotManager: the messages go with the next prompt, so nothing is left
// open for them.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { AgentManager } from '../agents'
import { CLAUDE_CODE } from '../catalog'
import { claudeSdkDriver } from '../claude/driver'
import type { AgentConnection } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { HostedContext } from '../driver'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import { returnedFile, sessionsFile } from '../storage'
import { FakeClaudeCode } from '../testing/fake-claude-code'
import { FakeChild, FakeClaudeSdk } from '../testing/fake-claude-sdk'
import { BotManager } from './manager'

let dir = ''
let connection: AgentConnection
let sessions: SessionManager
let bots: BotManager

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-stopped-bot-'))
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.3.314' }))
})

afterEach(async () => {
  await bots.dispose()
  connection.close()
  sessions.shutdown()
  await sessions.flush()
  await rm(dir, { recursive: true, force: true })
})

async function setup() {
  const project = path.join(dir, 'app')
  await mkdir(project)
  const command = path.join(dir, 'claude-sdk.mjs')
  const sdk = new FakeClaudeSdk()
  const claude = new FakeClaudeCode(sdk)
  const context: HostedContext = {
    def: CLAUDE_CODE,
    hooks: { traffic: () => {}, account: () => {}, ignored: () => {}, log: () => {} },
    spec: {
      command,
      args: [],
      env: { CLAUDE_CODE_EXECUTABLE: '/opt/claude/bin/claude' },
      shell: false,
      display: { command, args: [], env: {} },
    },
    env: { PATH: '/usr/bin', HOME: dir },
    cliVersion: '2.1.354',
    claudeSettingsDir: path.join(dir, 'claude-settings'),
    spawn: () => new FakeChild() as never,
  }
  connection = claudeSdkDriver(async () => sdk).connect(context)
  const init = await connection.initialize('1.0.0')
  const runtime = { agentId: 'claude-code' as const, kettu: false, init, connection }
  const status = {
    id: 'claude-code',
    name: 'Claude Code',
    harnessId: 'claude-code',
    state: 'ready',
    signIn: 'signed-in',
    kettuServer: { runs: true, active: true },
    capabilities: init.capabilities,
    limits: [],
  }
  const projects = [{ path: project, name: 'app', missing: false, lastOpenedAt: 1 }]
  const startedSessions = { ...DEFAULT_SETTINGS.startedSessions, reports: null }
  sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      name: () => 'Claude Code',
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => status,
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      signedIn: () => {},
      authRequired: () => {},
      offersFullAccess: () => true,
      hasContext: () => false,
      refreshLimits: async () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => projects,
      find: (folder: string) => projects.find((item) => item.path === folder),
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
    events: new Proxy(
      {},
      {
        get: (_, name) =>
          name !== 'summary'
            ? () => {}
            : (summary: SessionSummary, portIds?: readonly string[]) => {
                if (portIds) return
                void bots?.onLocalSessionUpdate({
                  sessionId: summary.id,
                  status: summary.status,
                  permissionCount: summary.permissionCount,
                  error: summary.lastTurn?.error ?? null,
                  branch: summary.branch,
                  archivedAt: summary.archivedAt,
                  origin: summary.origin,
                  workPending: summary.workPending === true,
                  lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
                  lastTurnReason: summary.lastTurn?.reason ?? null,
                  interrupted: summary.interrupted ?? null,
                })
              },
      },
    ) as SessionEvents,
    settings: () => ({ startModes: {}, startedSessions }) as never,
  })
  bots = new BotManager({
    userDataPath: dir,
    platform: 'darwin',
    homeDir: dir,
    hostName: () => 'Test Mac',
    settings: () =>
      ({
        ...DEFAULT_SETTINGS,
        agents: {},
        bots: { maxConcurrent: 6, allowAgentHandoff: true },
        defaultAgent: 'claude-code',
      }) as unknown as HostSettings,
    projects: () => projects,
    agents: () => [status] as never,
    sessions: {
      createMainSession: (params) => sessions.createBotMainSession(params),
      holdOpening: (id) => sessions.holdBotMainOpening(id),
      releaseOpeningHold: (id) => sessions.releaseBotMainOpening(id),
      botMainSessions: (botId) => sessions.botMainSessions(botId),
      chatSessionState: (id, botId) => sessions.botChatState(id, botId),
      isBotMainNonEmpty: (id) => sessions.isBotMainNonEmpty(id),
      hasActiveMainSession: (id, botId) => sessions.botChatState(id, botId) === 'active',
      createWorkSession: (params) => sessions.createBotWorkSession(params),
      sendMessage: async (id, content) => {
        await sessions.queue(id, content)
      },
      readLatestReply: (id) => sessions.lastReply(id),
      archiveSession: (id) => sessions.archive(id, true),
      deleteSession: (id) => sessions.delete(id),
      botRefOf: (id) => sessions.botRefOf(id),
      countBotWorkSessions: () => 0,
      isSessionRunning: (id) => sessions.has(id) && sessions.summary(id).status === 'running',
      shownChanged: (id) => sessions.syncShown(id),
      upsertReceiptJob: () => {},
      addHandoffEntry: () => null,
      updateHandoffEntry: () => {},
    },
    emit: () => {},
    log: () => {},
  })
  await sessions.load()
  const bot = await bots.create({ name: 'Ops', handle: 'ops', agentId: 'claude-code' })
  const report = (id: string) =>
    sessions.deliverBotReport(id, 'Child is done', {
      sessionId: 'child',
      title: 'Child',
      ended: { agent: 'Claude Code', stopReason: 'end_turn', completedAt: 1 },
    })
  return { claude, bot, report }
}

const waiting = (id: string) => sessions.pendingInterSessionOf(id).length

it('ends work the user stops while a message waits, and starts the next in line', async () => {
  const { claude, bot, report } = await setup()
  await bots.update(bot.id, { limits: { maxConcurrent: 1 } })
  const work = (title: string) =>
    bots.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: '',
      workspace: true,
      title,
      prompt: title,
    })
  const first = await work('First')
  const second = await work('Second')
  const statuses = async () => {
    const all = await bots.workOf(bot.id)
    return [first, second].map(({ id }) => all.find((request) => request.id === id)?.status)
  }
  expect(await statuses()).toEqual(['running', 'queued'])
  const { sessionId } = first
  await vi.waitFor(() => expect(claude.read).toHaveLength(1))
  claude.call('build')
  await report(sessionId!)
  await vi.waitFor(() => expect(claude.query.inputs).toHaveLength(2))
  expect(waiting(sessionId!)).toBe(1)

  await sessions.cancel(sessionId!)
  await vi.waitFor(async () => expect(await statuses()).toEqual(['cancelled', 'running']))
  expect(sessions.summary(sessionId!).workPending).toBeUndefined()
  expect(waiting(sessionId!)).toBe(1)
})

it('keeps work open that a message sent with now stops, since it goes on with the message', async () => {
  const { claude, bot } = await setup()
  const { sessionId } = await bots.dispatch({
    botId: bot.id,
    targetHostId: null,
    projectPath: '',
    workspace: true,
    title: 'Build',
    prompt: 'Build',
  })
  await vi.waitFor(() => expect(claude.read).toHaveLength(1))
  claude.call('build')
  const updates = vi.spyOn(bots, 'onLocalSessionUpdate')
  // Between the stop and the turn for the message, the session says its work goes on.
  vi.spyOn(connection, 'steer').mockResolvedValue('promptRequired')
  const from = { sessionId: 'b', title: 'B' }
  expect(await sessions.sendFromTool(sessionId!, 'Urgent', from, true)).toEqual({
    delivered: 'interrupted',
  })
  await vi.waitFor(() => expect(claude.read.at(-1)).toMatch(/Urgent$/))
  const between = updates.mock.calls.flatMap(([it]) => (it.status === 'ready' ? [it] : []))
  expect(between.map((it) => it.workPending)).not.toContain(false)
  expect((await bots.workOf(bot.id)).map((request) => request.status)).toEqual(['running'])
})

it('leaves no work open in a Bot chat the user stops while a message waits', async () => {
  const { claude, bot, report } = await setup()
  const { sessionId } = await bots.sendMain({ botId: bot.id, text: 'Build it' })
  await vi.waitFor(() => expect(claude.read).toHaveLength(1))
  claude.call('build')
  await report(sessionId)
  await vi.waitFor(() => expect(claude.query.inputs).toHaveLength(2))

  await sessions.cancel(sessionId)
  await vi.waitFor(() => expect(sessions.summary(sessionId).status).toBe('ready'))
  expect(sessions.summary(sessionId).workPending).toBeUndefined()
  expect(waiting(sessionId)).toBe(1)

  await bots.sendMain({ botId: bot.id, text: 'Go on' })
  await vi.waitFor(() => expect(claude.read.at(-1)).toMatch(/Go on$/))
  claude.say('Going on')
  await vi.waitFor(() => expect(claude.read.at(-1)).toMatch(/Child is done$/))
  await vi.waitFor(() => expect(waiting(sessionId)).toBe(0))
})
