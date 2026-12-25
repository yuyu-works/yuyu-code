// Unreadable Bot request/hand-off ledgers (tracked by BotStorage.unreadable) must still block
// auto-archiving finished work, premature parent hand-off settlement, and dropping child hand-off
// mappings even without legacy DamagedRecords entries.

import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import type { Bot, BotRequest, BotWorkSessionState } from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { QuietBotManager } from '../testing/bot-manager'
import { tempFolder } from '../testing/temp'
import type { BotSessionBridge } from './manager'
import { BOT_RECORDS_FILE } from './records/db'
import { BotStorage, type BotHandoffRecord } from './storage'

const APP = '/Users/dev/app'
const log = (): void => {}

const agent = {
  id: 'claude-code',
  name: 'Claude Code',
  state: 'ready',
  kettuServer: { runs: true, ready: true },
  capabilities: { mcp: true, mcpHttp: true, resumeSession: true },
} as unknown as AgentStatus

const state = (status: string, more: Partial<BotWorkSessionState> = {}): BotWorkSessionState => ({
  status,
  permissionCount: 0,
  error: null,
  lastTurnEndedAt: null,
  workPending: false,
  ...more,
})

describe('unreadable Bot ledger guards', () => {
  let dir: string
  let clock: number
  let bot: Bot
  let manager: QuietBotManager | null
  let listed: Map<string, BotWorkSessionState>
  let archived: string[]
  let removedWorktrees: string[]

  const job = (id: string, more: Partial<BotRequest> = {}): BotRequest => ({
    id,
    botId: bot.id,
    title: id,
    prompt: id,
    source: { kind: 'main' },
    targetHostId: null,
    targetHostName: 'Studio Mac',
    targetPlatform: 'darwin',
    projectPath: APP,
    projectName: 'app',
    agentId: 'claude-code',
    model: null,
    scope: { level: 'commands', web: true },
    worktree: false,
    branch: null,
    sessionId: null,
    status: 'delivered',
    summary: null,
    error: null,
    dedupKey: null,
    createdAt: clock,
    updatedAt: clock,
    startedAt: clock,
    endedAt: clock,
    archivedAt: null,
    ...more,
  })

  const handoff = (id: string, more: Partial<BotHandoffRecord> = {}): BotHandoffRecord => ({
    id,
    botId: bot.id,
    sourceSessionId: 's-caller',
    entryId: `entry-${id}`,
    prompt: id,
    phase: 'waiting_requests',
    requestIds: [],
    fromBotId: null,
    title: id,
    chain: [bot.id],
    origin: 'owner',
    createdAt: clock,
    updatedAt: clock,
    ...more,
  })

  async function start(autoArchiveFinishedBotWork = false): Promise<QuietBotManager> {
    await manager?.dispose()
    archived = []
    removedWorktrees = []
    const hostSettings = {
      ...DEFAULT_SETTINGS,
      locale: 'en',
      autoArchiveFinishedBotWork,
      bots: { maxConcurrent: 6, allowAgentHandoff: true },
    } as unknown as HostSettings
    const sessions = {
      createMainSession: async () => ({ sessionId: 's-main' }),
      createWorkSession: async () => ({ sessionId: 's-work', branch: null }),
      sendMessage: async () => {},
      readLatestReply: async () => 'Done.',
      archiveSession: async (sessionId: string) => {
        archived.push(sessionId)
      },
      deleteSession: async () => {},
      isSessionRunning: (sessionId: string) => listed.get(sessionId)?.status === 'running',
      workState: (sessionId: string) => listed.get(sessionId) ?? null,
      deliverReport: async () => true,
      botRefOf: () => ({ botId: bot.id, role: 'work', requestId: 'r', homeHostId: null }),
      worktreeState: () => 'active',
      removeBotWorktree: async (sessionId: string) => {
        removedWorktrees.push(sessionId)
        return 'removed'
      },
    } as Partial<BotSessionBridge> as BotSessionBridge

    manager = new QuietBotManager({
      userDataPath: dir,
      platform: 'darwin',
      hostName: () => 'Studio Mac',
      settings: () => hostSettings,
      projects: () => [{ path: APP, name: 'app', missing: false, lastOpenedAt: 1 }],
      agents: () => [agent],
      sessions,
      emit: () => {},
      log,
      now: () => clock,
      reportDebounceMs: 5,
    })
    await manager.load()
    return manager
  }

  beforeEach(async () => {
    dir = await tempFolder('yuyu-unread-guards-')
    clock = 1_765_000_000_000
    manager = null
    listed = new Map()
    archived = []
    const m = await start()
    bot = await m.create({
      name: 'Ops',
      handle: 'ops',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: APP, level: 'commands' }],
    })
    await m.dispose()
    manager = null
  })

  afterEach(async () => {
    await manager?.dispose()
    manager = null
  })

  it('does not auto-archive finished work when the requests ledger has unreadable entries', async () => {
    await mkdir(path.join(dir, 'state'), { recursive: true })
    await writeFile(
      path.join(dir, 'state', 'bots-requests.json'),
      JSON.stringify({
        version: 1,
        requests: [
          job('done', { sessionId: 's-done' }),
          { ...job('broken', { sessionId: 's-broken' }), botId: null },
        ],
      }),
    )
    listed.set('s-done', state('ready', { lastTurnEndedAt: clock }))
    const m = await start(true)
    const actions = (m as unknown as { deliveryActions: { archiveFinishedWork(): Promise<void> } })
      .deliveryActions
    await actions.archiveFinishedWork()
    expect(archived).toEqual([])
  })

  it('does not prematurely settle a parent hand-off when the hand-offs ledger has unreadable entries', async () => {
    await mkdir(path.join(dir, 'state'), { recursive: true })
    await writeFile(
      path.join(dir, 'state', 'bots-handoffs.json'),
      JSON.stringify({
        version: 1,
        handoffs: [
          handoff('parent-open'),
          { ...handoff('child-unread', { parentHandoffId: 'parent-open' }), botId: null },
        ],
      }),
    )
    await start()
    const saved = await new BotStorage(dir, log).loadHandoffLedger()
    expect(saved.handoffs.map(({ id }) => id)).toEqual(['parent-open'])
    expect(saved.history).toEqual([])
  })

  it('does not drop requestChildHandoffs when bots-requests.json has unreadable entries', async () => {
    const childOutcome = {
      id: 'child-1',
      botId: bot.id,
      title: 'Child',
      status: 'completed' as const,
      summary: 'Done',
    }
    await mkdir(path.join(dir, 'state'), { recursive: true })
    await writeFile(
      path.join(dir, 'state', 'bots-requests.json'),
      JSON.stringify({
        version: 1,
        requests: [{ ...job('req-unread', { status: 'running' }), botId: null }],
      }),
    )
    await writeFile(
      path.join(dir, 'state', 'bots-handoffs.json'),
      JSON.stringify({
        version: 1,
        handoffs: [],
        requestChildHandoffs: { 'req-unread': [childOutcome] },
      }),
    )
    await start()
    const saved = await new BotStorage(dir, log).loadHandoffLedger()
    expect(saved.requestChildHandoffs).toEqual({ 'req-unread': [childOutcome] })
  })

  it('stops auto-archive, hand-off settlement, and delivery cleanup while bots.db is damaged until its copy is removed', async () => {
    const stateDir = path.join(dir, 'state')
    const childOutcome = {
      id: 'child-db',
      botId: bot.id,
      title: 'Child',
      status: 'completed' as const,
      summary: 'Done',
    }
    const oldEndedAt = clock - 2 * 24 * 60 * 60_000
    await mkdir(stateDir, { recursive: true })
    await writeFile(path.join(stateDir, BOT_RECORDS_FILE), 'corrupt sqlite bytes'.repeat(20))
    await writeFile(
      path.join(stateDir, 'bots-requests.json'),
      JSON.stringify({
        version: 1,
        requests: [
          job('done-job', { sessionId: 's-done' }),
          job('left-worktree', {
            sessionId: 's-left',
            worktree: true,
            branch: 'yuyu/left',
            createdAt: oldEndedAt,
            updatedAt: oldEndedAt,
            startedAt: oldEndedAt,
            endedAt: oldEndedAt,
          }),
        ],
      }),
    )
    await writeFile(
      path.join(stateDir, 'bots-handoffs.json'),
      JSON.stringify({
        version: 1,
        handoffs: [handoff('parent-db', { requestIds: ['req-lost-in-db'] })],
        requestChildHandoffs: { 'req-lost-in-db': [childOutcome] },
      }),
    )
    listed.set('s-done', state('ready', { lastTurnEndedAt: oldEndedAt }))
    listed.set('s-left', state('ready', { lastTurnEndedAt: oldEndedAt }))

    const m = await start(true)
    const copies = (await readdir(stateDir)).filter((name) =>
      name.startsWith(`${BOT_RECORDS_FILE}.corrupt-`),
    )
    expect(copies).toHaveLength(1)
    expect(m.workUnread).toBe(true)
    const internal = m as unknown as {
      storage: BotStorage
      deliveryActions: { archiveFinishedWork(): Promise<void>; sweepDeliveries(): Promise<void> }
    }
    expect(internal.storage.requests.mayHold('any-request-id')).toBe(true)

    await internal.deliveryActions.archiveFinishedWork()
    await internal.deliveryActions.sweepDeliveries()
    expect(archived).toEqual([])
    expect(removedWorktrees).toEqual([])
    const whileCorrupt = await new BotStorage(dir, log).loadHandoffLedger()
    expect(whileCorrupt.handoffs.map(({ id }) => id)).toEqual(['parent-db'])
    expect(whileCorrupt.requestChildHandoffs).toEqual({ 'req-lost-in-db': [childOutcome] })

    await m.dispose()
    manager = null
    for (const copy of copies) await rm(path.join(stateDir, copy))

    const recovered = await start(true)
    expect(recovered.workUnread).toBe(false)
    const recoveredInternal = recovered as unknown as {
      storage: BotStorage
      deliveryActions: { sweepDeliveries(): Promise<void> }
    }
    expect(recoveredInternal.storage.requests.mayHold('any-request-id')).toBe(false)
    const afterHandoffs = await new BotStorage(dir, log).loadHandoffLedger()
    expect(afterHandoffs.handoffs).toEqual([])
    expect(afterHandoffs.requestChildHandoffs).toEqual({})
    await recoveredInternal.deliveryActions.sweepDeliveries()
    expect(removedWorktrees).toEqual(['s-left'])
    expect(archived).toContain('s-done')
  })
})
