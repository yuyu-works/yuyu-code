// Unreadable Bot request/hand-off ledgers (tracked by BotStorage.unreadable) must still block
// auto-archiving finished work, premature parent hand-off settlement, and dropping child hand-off
// mappings even without legacy DamagedRecords entries.

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import type {
  Bot,
  BotMoveBundle,
  BotRemoteAnswer,
  BotRemoteCall,
  BotRequest,
  BotWorkSessionState,
} from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { blockFileWrites, clearBlockedFileWrites } from '../../main/testing/block-write'
import { HostError } from '../errors'
import { corruptName } from '../storage'
import { QuietBotManager } from '../testing/bot-manager'
import { tempFolder } from '../testing/temp'
import { unreadableNotices } from '../unreadable'
import type { BotSessionBridge } from './manager'
import { BOT_RECORDS_FILE } from './records/db'
import { BotStorage, expectedMoveChecks, type BotHandoffRecord } from './storage'

// Simulate a recipient with move verification. The independent history and grant gates stay real.
vi.mock('@shared/bot-move', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/bot-move')>()),
  hostSupportsVerifiedBotMove: () => true,
}))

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
  /** What the other computer was sent of the Bots that moved there. */
  let movedAway: BotMoveBundle[]
  let destinationVersion: string | undefined
  let destinationRecords: number | null
  let countCalls: number

  /** Another computer, which takes in every Bot. */
  const remote = (call: BotRemoteCall): Promise<BotRemoteAnswer> => {
    if (call.kind === 'count_bot_requests') {
      countCalls++
      return Promise.resolve(
        destinationRecords === null
          ? { ok: false, code: 'failed', message: 'Unavailable' }
          : { ok: true, data: destinationRecords },
      )
    }
    if (call.kind === 'move_bot') {
      const { workspace, memory } = call.bundle
      movedAway.push(call.bundle)
      return Promise.resolve({
        ok: true,
        data: {
          moveVerification: {
            workspace: expectedMoveChecks(workspace),
            memory: expectedMoveChecks(memory),
            avatars: [],
            preservesExecutable: true,
          },
        },
      })
    }
    const laptop = {
      version: destinationVersion,
      hostId: 'laptop',
      name: 'Laptop',
      platform: 'darwin',
      online: true,
      self: false,
      projects: [],
      agents: [],
      load: null,
    }
    return Promise.resolve({ ok: true, data: call.kind === 'list_targets' ? [laptop] : null })
  }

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
      botRefOf: (sessionId: string) => ({
        botId: bot.id,
        role: 'work',
        requestId: sessionId === 's-done' ? 'done-job' : sessionId.replace(/^s-/, ''),
        homeHostId: null,
      }),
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
      remote,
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
    movedAway = []
    destinationVersion = undefined
    destinationRecords = 0
    countCalls = 0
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
    clearBlockedFileWrites()
    await manager?.dispose()
    manager = null
  })

  it.each(['refresh', 'restart'])(
    'keeps a missing legacy parent restricted after %s',
    async (how) => {
      await mkdir(path.join(dir, 'state'), { recursive: true })
      await writeFile(
        path.join(dir, 'state', 'bots-requests.json'),
        JSON.stringify({
          version: 1,
          requests: [
            { ...job('parent', { source: { kind: 'channel' } }), agentId: 'unknown-agent' },
            job('child', {
              sessionId: 's-child',
              parentRequestId: 'parent',
              workspace: true,
              level: 'full',
            }),
          ],
        }),
      )
      const m = await start()
      const check = (host: QuietBotManager) => {
        expect(host.handoffTrailOf('s-child').origin).toBe('outside')
        expect(host.sessionStart('s-child').channel).toBe(true)
        expect(host.turnCeiling('s-child', null)).toBe('read')
      }
      check(m)
      const [notice] = await unreadableNotices(m.unreadable)
      expect(notice?.kind).toBe('botRequests')
      await rm(notice!.copy)
      if (how === 'refresh') {
        await m.unreadable[0].refresh()
        expect(m.workUnread).toBe(false)
        check(m)
      }
      const restarted = await start()
      expect(restarted.workUnread).toBe(false)
      check(restarted)
    },
  )

  it('retries an unavailable local archive summary at the next sweep if still idle', async () => {
    const seed = new BotStorage(dir, log)
    await seed.saveRequests([job('done-job', { sessionId: 's-done' })])
    await seed.close()
    listed.set('s-done', state('ready', { lastTurnEndedAt: clock }))
    const host = await start(true)
    const archive = vi
      .spyOn(host['deps'].sessions, 'archiveSession')
      .mockRejectedValueOnce(new HostError('unavailable', 'Failed to save summary'))
    const sweep = () => host['deliveryActions'].archiveFinishedWork()
    await sweep()
    expect(archive).toHaveBeenCalledTimes(1)
    expect(archived).toEqual([])
    await sweep()
    expect(archive).toHaveBeenCalledTimes(1)
    clock += 15 * 60_000
    listed.set('s-done', state('running'))
    await sweep()
    expect(archive).toHaveBeenCalledTimes(1)
    listed.set('s-done', state('ready', { lastTurnEndedAt: clock }))
    await sweep()
    await sweep()
    expect(archive).toHaveBeenCalledTimes(2)
    expect(archived).toEqual(['s-done'])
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

  it('stops cleanUpDelivery, cleanUpDiscarded, cleanUpUndelivered, and sweepDeliveries when workUnread, while manual discard still works', async () => {
    const stateDir = path.join(dir, 'state')
    const oldEndedAt = clock - 2 * 24 * 60 * 60_000
    await mkdir(stateDir, { recursive: true })
    await writeFile(path.join(stateDir, BOT_RECORDS_FILE), 'corrupt sqlite bytes'.repeat(20))
    await writeFile(
      path.join(stateDir, 'bots-requests.json'),
      JSON.stringify({
        version: 1,
        requests: [
          job('req-delivered', {
            sessionId: 's-delivered',
            worktree: true,
            branch: 'yuyu/delivered',
            createdAt: oldEndedAt,
            updatedAt: oldEndedAt,
            startedAt: oldEndedAt,
            endedAt: oldEndedAt,
            delivery: {
              summary: 'done',
              checks: [],
              checksMs: null,
              rule: null,
              steps: [],
              base: 'main',
              added: null,
              removed: null,
              files: null,
              reportedAt: oldEndedAt,
              choice: 'push_pr',
            },
          }),
          job('req-discarded', {
            sessionId: 's-discarded',
            worktree: true,
            branch: 'yuyu/discarded',
            createdAt: oldEndedAt,
            updatedAt: oldEndedAt,
            startedAt: oldEndedAt,
            endedAt: oldEndedAt,
            delivery: {
              summary: 'done',
              checks: [],
              checksMs: null,
              rule: null,
              steps: [],
              base: 'main',
              added: null,
              removed: null,
              files: null,
              reportedAt: oldEndedAt,
              choice: 'discard',
            },
          }),
          job('req-undelivered', {
            sessionId: 's-undelivered',
            worktree: true,
            branch: 'yuyu/undelivered',
            createdAt: oldEndedAt,
            updatedAt: oldEndedAt,
            startedAt: oldEndedAt,
            endedAt: oldEndedAt,
          }),
          job('req-manual', {
            sessionId: 's-manual',
            worktree: true,
            branch: 'yuyu/manual',
            createdAt: oldEndedAt,
            updatedAt: oldEndedAt,
            startedAt: oldEndedAt,
            endedAt: oldEndedAt,
            delivery: {
              summary: 'done',
              checks: [],
              checksMs: null,
              rule: null,
              steps: [],
              base: 'main',
              added: null,
              removed: null,
              files: null,
              reportedAt: oldEndedAt,
            },
          }),
        ],
      }),
    )
    for (const sid of ['s-delivered', 's-discarded', 's-undelivered', 's-manual']) {
      listed.set(sid, state('ready', { lastTurnEndedAt: oldEndedAt }))
    }

    const m = await start(true)
    const copies = (await readdir(stateDir)).filter((name) =>
      name.startsWith(`${BOT_RECORDS_FILE}.corrupt-`),
    )
    expect(copies).toHaveLength(1)
    expect(m.workUnread).toBe(true)

    const internal = m as unknown as {
      requests: Map<string, BotRequest>
      deliveryCleanupFailures: Map<string, unknown>
      deliveryActions: {
        sweepDeliveries(): Promise<void>
        cleanUpDelivery(req: BotRequest): Promise<void>
        cleanUpDiscarded(req: BotRequest): Promise<void>
        cleanUpUndelivered(req: BotRequest): Promise<boolean>
      }
    }

    await internal.deliveryActions.sweepDeliveries()
    await internal.deliveryActions.cleanUpDelivery(internal.requests.get('req-delivered')!)
    await internal.deliveryActions.cleanUpDiscarded(internal.requests.get('req-discarded')!)
    expect(
      await internal.deliveryActions.cleanUpUndelivered(internal.requests.get('req-undelivered')!),
    ).toBe(false)
    expect(removedWorktrees).toEqual([])
    expect(internal.deliveryCleanupFailures.size).toBe(0)

    // User's manual discard takes the explicit deliveryAction path and still works.
    const manuallyDiscarded = await m.deliveryAction('req-manual', 'discard')
    expect(manuallyDiscarded.delivery?.choice).toBe('discard')
    expect(manuallyDiscarded.delivery?.cleanedAt).toBeDefined()
    expect(removedWorktrees).toEqual(['s-manual'])

    // After removing the corrupt copy and restarting, sweepDeliveries resumes cleanup.
    await m.dispose()
    manager = null
    for (const copy of copies) await rm(path.join(stateDir, copy))
    const recovered = await start(true)
    expect(recovered.workUnread).toBe(false)
    const recoveredActions = (
      recovered as unknown as { deliveryActions: { sweepDeliveries(): Promise<void> } }
    ).deliveryActions
    await recoveredActions.sweepDeliveries()
    expect(removedWorktrees.sort()).toEqual(['s-delivered', 's-discarded', 's-undelivered'])
  })

  it('keeps parent hand-offs open when a truncated unreadable hand-off omits parentHandoffId', async () => {
    await mkdir(path.join(dir, 'state'), { recursive: true })
    await writeFile(
      path.join(dir, 'state', 'bots-handoffs.json'),
      JSON.stringify({
        version: 1,
        handoffs: [handoff('ho-parent'), { id: 'ho-child-truncated', status: 'running' }],
      }),
    )
    const m = await start()
    const storage = (m as unknown as { storage: BotStorage }).storage
    expect(storage.mayHaveChildHandoff('ho-parent')).toBe(true)
    const saved = await new BotStorage(dir, log).loadHandoffLedger()
    expect(saved.handoffs.map(({ id }) => id)).toEqual(['ho-parent'])
  })

  it('holds empty-requestIds hand-offs while bots.db is damaged and settles them once recovered', async () => {
    const stateDir = path.join(dir, 'state')
    await mkdir(stateDir, { recursive: true })
    await writeFile(path.join(stateDir, BOT_RECORDS_FILE), 'corrupt sqlite bytes'.repeat(20))
    await writeFile(
      path.join(stateDir, 'bots-handoffs.json'),
      JSON.stringify({
        version: 1,
        handoffs: [
          handoff('ho-empty-waiting', { phase: 'waiting_requests', requestIds: [] }),
          handoff('ho-empty-main', { phase: 'awaiting_main', requestIds: [] }),
        ],
      }),
    )

    const m = await start()
    expect(m.workUnread).toBe(true)
    const copies = (await readdir(stateDir)).filter((name) =>
      name.startsWith(`${BOT_RECORDS_FILE}.corrupt-`),
    )
    expect(copies).toHaveLength(1)
    const whileCorrupt = await new BotStorage(dir, log).loadHandoffLedger()
    expect(whileCorrupt.handoffs.map(({ id }) => id).sort()).toEqual([
      'ho-empty-main',
      'ho-empty-waiting',
    ])

    await m.dispose()
    manager = null
    for (const copy of copies) await rm(path.join(stateDir, copy))
    await start()
    const afterRecover = await new BotStorage(dir, log).loadHandoffLedger()
    expect(afterRecover.handoffs).toEqual([])
  })

  it('guards pre-existing folder work and outgoing hand-offs on bad ledger rows while allowing new work to finish', async () => {
    const stateDir = path.join(dir, 'state')
    await mkdir(stateDir, { recursive: true })
    // Seed bots.db with one valid pre-existing folder work and one bad JSON row.
    const seed = new BotStorage(dir, log)
    await seed.saveRequests([
      job('folder-parent', {
        status: 'running',
        workspace: true,
        sessionId: 's-folder-parent',
        endedAt: null,
      }),
      job('done-good', { sessionId: 's-done-good' }),
    ])
    await seed.close()

    const db = new DatabaseSync(path.join(stateDir, BOT_RECORDS_FILE))
    try {
      db.prepare(
        `INSERT INTO requests
          (id, bot_id, host_id, session_id, task_id, open, archived, created_at, updated_at,
            parent_id, source_session, thread_id, outside, json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'req-bad-row',
        bot.id,
        null,
        null,
        'req-bad-row',
        1,
        0,
        clock,
        clock,
        null,
        null,
        null,
        0,
        '{"id":"req-bad-row","botId":null}',
      )
    } finally {
      db.close()
    }
    await writeFile(
      path.join(stateDir, 'bots-handoffs.json'),
      JSON.stringify({
        version: 1,
        handoffs: [{ id: 'ho-truncated-outgoing', status: 'running' }],
      }),
    )

    listed.set('s-folder-parent', state('ready', { lastTurnEndedAt: clock }))
    listed.set('s-done-good', state('ready', { lastTurnEndedAt: clock }))

    const m = await start(true)
    expect(m.workUnread).toBe(true)
    const internal = m as unknown as {
      storage: BotStorage
      requests: Map<string, BotRequest>
      hasOpenFolderWork(requestId: string): boolean
      hasOpenOutgoingHandoff(request: BotRequest): boolean
      deliveryActions: { archiveFinishedWork(): Promise<void> }
    }
    expect(internal.storage.requests.mayHold('req-bad-row')).toBe(true)
    // Pre-existing folder parent and pre-existing work with truncated handoff are protected.
    const folderParent = internal.requests.get('folder-parent')!
    expect(internal.hasOpenFolderWork(folderParent.id)).toBe(true)
    expect(internal.hasOpenOutgoingHandoff(folderParent)).toBe(true)
    expect(folderParent.status).toBe('running')
    await internal.deliveryActions.archiveFinishedWork()
    expect(archived).toEqual([])

    // Brand-new work dispatched after startup still runs and finishes normally (Bot is not halted).
    const fresh = await m.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: APP,
      title: 'Fresh work',
      prompt: 'Run while one row is bad',
    })
    expect(fresh.status).toBe('running')
    expect(fresh.sessionId).toBeTruthy()
    expect(internal.hasOpenFolderWork(fresh.id)).toBe(false)
    expect(internal.hasOpenOutgoingHandoff(fresh)).toBe(false)
    listed.set(fresh.sessionId!, state('ready', { lastTurnEndedAt: clock + 500 }))
    await m.onLocalSessionUpdate({
      sessionId: fresh.sessionId!,
      ...listed.get(fresh.sessionId!)!,
    })
    expect((await m.workOf(bot.id)).find((r) => r.id === fresh.id)?.status).toBe('delivered')
  })

  it.each([
    [420, 100, false],
    [400, 100, true],
    [null, 1, false],
    [null, 0, true],
  ] as const)(
    'checks the older host with %s existing records before moving %i more',
    async (existing, incoming, allowed) => {
      const seed = new BotStorage(dir, log)
      const jobs = Array.from({ length: incoming }, (_, i) => job('work-' + i))
      await seed.saveRequests(jobs)
      await seed.close()
      destinationVersion = '0.2.13'
      destinationRecords = existing
      const m = await start()
      if (allowed) {
        await m.moveHome(bot.id, 'laptop')
        expect(movedAway[0]!.requests).toHaveLength(incoming)
      } else {
        await expect(m.moveHome(bot.id, 'laptop')).rejects.toThrow(/Update .*Laptop.*work history/)
        expect(movedAway).toEqual([])
        expect((await m.list()).requests).toHaveLength(incoming)
      }
      expect(countCalls).toBe(incoming ? 1 : 0)
    },
  )

  describe('with a row of bots.db that does not read', () => {
    /** As a newer version leaves the work of an agent only it knows. */
    const newerRow = (id: string): string =>
      JSON.stringify({ ...job(id), agentId: 'Agent of a later version' })

    const inDatabase = <T>(use: (db: DatabaseSync) => T): T => {
      const db = new DatabaseSync(path.join(dir, 'state', BOT_RECORDS_FILE))
      try {
        return use(db)
      } finally {
        db.close()
      }
    }
    const putRow = (id: string, json: string, at = clock): void =>
      inDatabase((db) => {
        db.prepare(
          `INSERT INTO requests
            (id, bot_id, task_id, open, archived, created_at, updated_at, outside, json)
           VALUES (?, ?, ?, 0, 0, ?, ?, 0, ?)`,
        ).run(id, bot.id, id, at, at, json)
      })
    const rowText = (id: string): unknown =>
      inDatabase((db) => db.prepare('SELECT json FROM requests WHERE id = ?').get(id)?.json)

    /** Starts over, cleans up, and says what that did and what the user is told of. */
    async function cleanUp() {
      const m = await start(true)
      const { deliveryActions } = m as unknown as {
        deliveryActions: { archiveFinishedWork(): Promise<void>; sweepDeliveries(): Promise<void> }
      }
      await deliveryActions.archiveFinishedWork()
      await deliveryActions.sweepDeliveries()
      const told = await unreadableNotices(m.unreadable)
      await unreadableNotices(
        m.unreadable,
        told.map(({ id }) => id),
      )
      return { unread: m.workUnread, archived, removedWorktrees, told }
    }

    beforeEach(async () => {
      const at = clock - 2 * 24 * 60 * 60_000
      const seed = new BotStorage(dir, log)
      await seed.saveRequests([
        job('done-job', { sessionId: 's-done' }),
        job('left-worktree', {
          sessionId: 's-left',
          worktree: true,
          branch: 'yuyu/left',
          createdAt: at,
          updatedAt: at,
          startedAt: at,
          endedAt: at,
        }),
      ])
      await seed.close()
      listed.set('s-done', state('ready', { lastTurnEndedAt: at }))
      listed.set('s-left', state('ready', { lastTurnEndedAt: at }))
    })

    it.each([
      ['group work', { source: { kind: 'channel' } }],
      ['an outside turn in owner work', { turnOrigin: 'outside', turnCeiling: 'read' }],
    ] as const)('keeps descendants of %s read-only after releasing cleanup', async (_, origin) => {
      putRow('parent', JSON.stringify({ ...job('parent'), ...origin, agentId: 'unknown-agent' }))
      putRow(
        'child',
        JSON.stringify(
          job('child', {
            parentRequestId: 'parent',
            sessionId: 's-child',
            workspace: true,
            level: 'full',
          }),
        ),
      )
      const m = await start()
      const check = (host: QuietBotManager) => {
        expect(host.sessionStart('s-child').channel).toBe(true)
        expect(host.handoffTrailOf('s-child').origin).toBe('outside')
        expect(host.turnCeiling('s-child', null)).toBe('read')
        expect(
          host.workFrom({
            botId: bot.id,
            role: 'work',
            requestId: 'child',
            homeHostId: null,
          })?.ceiling,
        ).toBe('read')
        expect(host.handoffTrailOf('s-done').origin).toBe('owner')
      }
      check(m)
      const [notice] = await unreadableNotices(m.unreadable)
      await rm(notice!.copy)
      await m.unreadable[2].refresh()
      expect(m.workUnread).toBe(false)
      check(m)
      check(await start())
    })

    it('checks the parent of a child kept only as a work summary', async () => {
      putRow('parent', newerRow('parent'))
      const at = clock - 3 * 24 * 60 * 60_000
      putRow(
        'child',
        JSON.stringify(
          job('child', {
            sessionId: 's-child',
            parentRequestId: 'parent',
            createdAt: at,
          }),
        ),
        at,
      )
      inDatabase((db) =>
        db
          .prepare('UPDATE requests SET parent_id = ?, session_id = ? WHERE id = ?')
          .run('parent', 's-child', 'child'),
      )
      for (let n = 0; n < 100; n++) putRow('recent-' + n, JSON.stringify(job('recent-' + n)))
      const m = await start()
      const ledger = (m as unknown as { requests: { isAway(id: string): boolean } }).requests
      expect(ledger.isAway('child')).toBe(true)
      const [notice] = await unreadableNotices(m.unreadable)
      await rm(notice!.copy)
      await m.unreadable[2].refresh()
      expect(m.handoffTrailOf('s-child').origin).toBe('outside')
      expect(m.sessionStart('s-child').channel).toBe(true)
      expect(m.turnCeiling('s-child', null)).toBe('read')
      expect(m.handoffTrailOf('s-done').origin).toBe('owner')
    })

    it('cleans up nothing until the user removes the copy, and leaves the row as it is', async () => {
      const newer = newerRow('req-newer')
      putRow('req-newer', newer)
      const stopped = { unread: true, archived: [], removedWorktrees: [] }
      const first = await cleanUp()
      expect(first).toMatchObject({ ...stopped, told: [{ kind: 'botRecords', entries: 1 }] })
      expect(await readFile(first.told[0]!.copy, 'utf8')).toContain('req-newer')
      expect(await cleanUp()).toEqual({ ...stopped, told: [] })

      await rm(first.told[0]!.copy)
      const resumed = await cleanUp()
      expect(resumed).toMatchObject({ unread: false, removedWorktrees: ['s-left'], told: [] })
      expect(resumed.archived).toContain('s-done')
      expect(await cleanUp()).toMatchObject({ unread: false, told: [] })
      expect(rowText('req-newer')).toBe(newer)

      await manager?.dispose()
      manager = null
      putRow('req-broken', '{"id":"req-bro')
      const again = await cleanUp()
      expect(again).toMatchObject({ unread: true, told: [{ kind: 'botRecords', entries: 1 }] })
      expect(await readFile(again.told[0]!.copy, 'utf8')).not.toContain('req-newer')
      expect(rowText('req-newer')).toBe(newer)
    })

    it('cleans up nothing while the copy cannot be written', async () => {
      putRow('req-newer', newerRow('req-newer'))
      const rows = path.join(dir, 'state', `${BOT_RECORDS_FILE}-rows`)
      const unblock = blockFileWrites(corruptName(rows, clock))
      const stopped = { unread: true, archived: [], removedWorktrees: [] }
      for (let i = 0; i < 2; i++) expect(await cleanUp()).toEqual({ ...stopped, told: [] })
      unblock()
      expect(await cleanUp()).toMatchObject({ ...stopped, told: [{ entries: 1 }] })
    })

    it.each([false, true])('recovers triage past the first page (legacy: %s)', async (legacy) => {
      const at = clock - 3 * 24 * 60 * 60_000
      const request = job('old-triage', {
        createdAt: at,
        sessionId: 's-triage',
        worktree: true,
        delivery: {
          summary: 'Tests failed',
          checks: [],
          checksMs: null,
          rule: 'Run CI',
          steps: [{ kind: 'ci', state: 'failed' }],
          base: 'dev',
          added: 1,
          removed: 0,
          files: 1,
          reportedAt: clock,
          triaging: true,
        },
      })
      const seed = new BotStorage(dir, log)
      const pending = { ...request, id: 'pending-triage', sessionId: 's-pending' }
      await seed.saveRequests([
        request,
        pending,
        ...Array.from({ length: 100 }, (_, i) => job('new-' + i)),
      ])
      await seed.saveRuntime({
        ...(await seed.loadRuntime()),
        pendingReports: { [bot.id]: [pending.id] },
      })
      await seed.close()
      inDatabase((db) => {
        if (legacy) {
          db.prepare('UPDATE requests SET open = 0 WHERE id IN (?, ?)').run(request.id, pending.id)
        } else {
          const row = db.prepare('SELECT open FROM requests WHERE id = ?').get(request.id)
          expect(row?.open).toBe(1)
        }
      })
      const host = await start()
      expect(host['deliveryTriage'].hasPending(pending.id)).toBe(true)
      const saved = JSON.parse(String(rowText(request.id))) as BotRequest
      expect(saved.delivery?.steps).toEqual(request.delivery?.steps)
      expect(saved.delivery?.triaging).toBeUndefined()
    })

    it('cleans up nothing either while the row is older than what a start reads', async () => {
      const days = 24 * 60 * 60_000
      const at = clock - 3 * days
      const later = Array.from({ length: 120 }, (_, n) =>
        job(`later-${n}`, { createdAt: at, updatedAt: at, startedAt: at, endedAt: at }),
      )
      const seed = new BotStorage(dir, log)
      await seed.saveRequests(later)
      await seed.close()
      putRow('req-newer', newerRow('req-newer'), clock - 90 * days)
      putRow('req-broken', '{"id":"req-bro', clock - 90 * days)

      const m = await start()
      expect(m.workUnread).toBe(false)
      const { storage } = m as unknown as { storage: BotStorage }
      await storage.requests.requestPage(bot.id, null, 500)
      expect(m.workUnread).toBe(true)
      const left = { archived: [], removedWorktrees: [] }
      expect(await cleanUp()).toMatchObject({ ...left, unread: true, told: [{ entries: 2 }] })

      for (const [id, unread] of [
        ['req-newer', true],
        ['req-broken', false],
      ] as const) {
        await manager?.dispose()
        manager = null
        inDatabase((db) => db.prepare('DELETE FROM requests WHERE id = ?').run(id))
        expect(await cleanUp()).toMatchObject({ unread, told: [] })
      }
    })

    it('moves without unreadable rows only after confirming the same rows', async () => {
      putRow('bad-a', '{')
      putRow('bad-b', '{')
      putRow('child', JSON.stringify(job('child', { parentRequestId: 'bad-a' })))
      putRow(
        'grandchild',
        JSON.stringify(job('grandchild', { parentRequestId: 'child', level: 'full' })),
      )
      const m = await start()
      const move = (skipUnread?: string) => m.moveHome(bot.id, 'laptop', skipUnread)
      const review = async (previous?: string) => {
        const error = await move(previous).catch((error: unknown) => error)
        expect(error).toMatchObject({
          code: 'conflict',
          data: { unreadIds: ['bad-a', 'bad-b'], skipUnread: expect.any(String) },
        })
        expect(movedAway).toEqual([])
        return (error as { data: { skipUnread: string } }).data.skipUnread
      }
      const [notice] = await unreadableNotices(m.unreadable)
      expect(notice?.entries).toBe(2)
      const token = await review()
      inDatabase((db) => db.prepare("UPDATE requests SET json = '[' WHERE id = 'bad-a'").run())
      await move(await review(token))
      expect(movedAway).toHaveLength(1)
      expect(movedAway[0]!.requests.map((r) => r.id).sort()).toEqual([
        'child',
        'done-job',
        'grandchild',
        'left-worktree',
      ])
      for (const id of ['child', 'grandchild']) {
        expect(movedAway[0]!.requests.find((r) => r.id === id)).toMatchObject({
          turnOrigin: 'outside',
          turnCeiling: 'read',
          level: 'read',
        })
      }
      const backup = (await readdir(path.join(dir, 'state'))).find((name) =>
        name.startsWith('bot-move-'),
      )
      const kept = await readFile(path.join(dir, 'state', backup!), 'utf8')
      expect(JSON.parse(kept).rows).toEqual(
        expect.arrayContaining([
          { id: 'bad-a', json: '[' },
          { id: 'bad-b', json: '{' },
        ]),
      )
      expect(await readFile(notice!.copy, 'utf8')).toContain('bad-b')
    })

    it.each([
      ['0.2.13', 500, true],
      ['0.2.13', 501, false],
      ['0.2.14', 501, true],
    ] as const)(
      'checks the history limit on %s before moving %i records',
      async (version, count, allowed) => {
        const ids = ['done-job', 'left-worktree']
        inDatabase((db) => {
          const insert = db.prepare(
            `INSERT INTO requests
            (id, bot_id, task_id, open, archived, created_at, updated_at, outside, json)
           VALUES (?, ?, ?, 0, 0, ?, ?, 0, ?)`,
          )
          db.exec('BEGIN')
          while (ids.length < count) {
            const id = 'history-' + ids.length
            insert.run(id, bot.id, id, clock, clock, JSON.stringify(job(id)))
            ids.push(id)
          }
          db.exec('COMMIT')
        })
        destinationVersion = version
        if (version === '0.2.14') destinationRecords = null
        const m = await start()
        if (!allowed) {
          await expect(m.moveHome(bot.id, 'laptop')).rejects.toThrow(
            /Update .*Laptop.*work history/,
          )
          expect(movedAway).toEqual([])
          expect(rowText('history-500')).toBeTruthy()
          return
        }
        await m.moveHome(bot.id, 'laptop')
        expect(movedAway[0]!.requests.map((r) => r.id).sort()).toEqual(ids.sort())
        if (version === '0.2.14') expect(countCalls).toBe(0)
      },
    )

    it('names work an older destination would leave out before sending the Bot', async () => {
      putRow(
        'plugin-work',
        JSON.stringify(job('plugin-work', { agentId: 'plugin~p0123456789ab-chat' })),
      )
      destinationVersion = '0.2.13'
      const m = await start()
      await expect(m.moveHome(bot.id, 'laptop')).rejects.toThrow(/plugin-work/)
      expect(movedAway).toEqual([])
      expect(rowText('plugin-work')).toBeTruthy()
      destinationVersion = '0.2.14'
      await m.moveHome(bot.id, 'laptop')
      expect(movedAway[0]!.requests.some((r) => r.id === 'plugin-work')).toBe(true)
    })

    it('keeps its Bot on this computer, also once the copy is removed, and moves the others', async () => {
      const other = await (
        await start()
      ).create({ name: 'Other', handle: 'other', agentId: 'claude-code', grants: [] })
      await manager?.dispose()
      manager = null
      // Its content does not say whose it is, which the database does.
      putRow('req-broken', '{"id":"req-bro')
      const reason = 'Yuyu Code can\u2019t read part of Ops\u2019s work record'
      const m = await start()
      await expect(m.moveHome(bot.id, 'laptop')).rejects.toThrow(reason)

      const [notice] = await unreadableNotices(m.unreadable)
      await rm(notice!.copy)
      const later = await start()
      expect(later.workUnread).toBe(false)
      await expect(later.moveHome(bot.id, 'laptop')).rejects.toThrow(reason)
      expect(movedAway).toEqual([])
      expect(rowText('req-broken')).toBe('{"id":"req-bro')
      expect((await later.get(bot.id)).paused).toBe(false)

      await later.moveHome(other.id, 'laptop')
      expect(movedAway.map((bundle) => bundle.bot)).toMatchObject([{ id: other.id }])
    })
  })
})
