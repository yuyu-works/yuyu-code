import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentId } from '@shared/agents'
import { DEFAULT_BOT_LIMITS, type BotHandoffView, type BotWorkSessionState } from '@shared/bots'
import type { ModeRank } from '@shared/permission-modes'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { dismissFailedHandoffs, restoreDismissedHandoffs } from './handoff-dismissals'
import type { HandoffHistoryEntry } from './handoff-ledger'
import { BotManager } from './manager'
import type { BotManagerDeps, BotSessionBridge } from './manager-deps'
import { BotStorage } from './storage'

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
    defaultAgent: 'claude-code',
    computerUse: DEFAULT_SETTINGS.computerUse,
    downloadService: false,
  }
}

function fakeAgent(id: AgentId, name: string): ReturnType<BotManagerDeps['agents']>[number] {
  return {
    id,
    name,
    shortName: name,
    category: 'cli',
    state: 'ready',
    installed: true,
    authenticated: true,
    kettuServer: { runs: true, ready: true },
    capabilities: { mcp: true, mcpHttp: true, resumeSession: true, forkSession: false },
    version: '1.0.0',
    message: null,
    limits: [],
  } as unknown as ReturnType<BotManagerDeps['agents']>[number]
}

function createFakeBridge() {
  let seq = 1
  const mainSessions = new Map<string, { botId: string; nonEmpty: boolean }>()
  const workStates = new Map<string, BotWorkSessionState>()
  const runningSessions = new Set<string>()
  const repliesBySession = new Map<string, string | null>()
  const starterRanks = new Map<string, ModeRank>()
  const stopped: string[] = []
  const archived: string[] = []

  const bridge: BotSessionBridge = {
    createMainSession: vi.fn(async ({ bot }) => {
      const sessionId = `main-${seq++}`
      mainSessions.set(sessionId, { botId: bot.id, nonEmpty: false })
      return { sessionId }
    }),
    createWorkSession: vi.fn(async () => {
      const sessionId = `work-${seq++}`
      runningSessions.add(sessionId)
      workStates.set(sessionId, {
        status: 'running',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: null,
        workPending: false,
      })
      return { sessionId, branch: null }
    }),
    sendMessage: vi.fn(async (sessionId) => {
      const main = mainSessions.get(sessionId)
      if (main) main.nonEmpty = true
    }),
    deliverReport: vi.fn(async () => true),
    showReport: vi.fn(async () => {}),
    readLatestReply: vi.fn(async (sessionId) =>
      repliesBySession.has(sessionId) ? repliesBySession.get(sessionId)! : 'Done.',
    ),
    archiveSession: vi.fn(async (sessionId) => {
      archived.push(sessionId)
      runningSessions.delete(sessionId)
    }),
    deleteSession: vi.fn(async () => {}),
    stopSession: vi.fn(async (sessionId) => {
      stopped.push(sessionId)
      runningSessions.delete(sessionId)
    }),
    refreshRelease: vi.fn(() => {}),
    isSessionRunning: vi.fn((sessionId) => runningSessions.has(sessionId)),
    isSessionWaiting: vi.fn(() => false),
    workState: vi.fn((sessionId) => workStates.get(sessionId) ?? null),
    hasActiveMainSession: vi.fn((sessionId, botId) => mainSessions.get(sessionId)?.botId === botId),
    isBotMainNonEmpty: vi.fn((sessionId) => mainSessions.get(sessionId)?.nonEmpty ?? false),
    countBotWorkSessions: vi.fn(() => 0),
    countBotMainSessions: vi.fn(() => 1),
    countWorkingSessions: vi.fn(() => runningSessions.size),
    starterRank: vi.fn((sessionId) => starterRanks.get(sessionId) ?? null),
    upsertReceiptJob: vi.fn(() => {}),
    upsertRequestCard: vi.fn(async () => {}),
    addHandoffEntry: vi.fn(() => `handoff-entry-${seq++}`),
    updateHandoffEntry: vi.fn(() => {}),
    deleteBotSessions: vi.fn(async () => []),
  }

  return { bridge, workStates, runningSessions, repliesBySession, stopped, archived }
}

describe('Dismissing and restoring failed Bot handoffs (#2425)', () => {
  let tmpDir: string
  let clock: number
  let fake: ReturnType<typeof createFakeBridge>
  let botChangedEvents: Array<{ botId: string; handoffs?: BotHandoffView[] }>
  const managers: BotManager[] = []

  function makeManager(): BotManager {
    const manager = new BotManager({
      userDataPath: tmpDir,
      hostName: () => 'Test Mac',
      platform: 'darwin',
      projects: () => [{ path: '/Users/dev/app', name: 'app', missing: false, lastOpenedAt: 0 }],
      agents: () => [fakeAgent('claude-code', 'Claude Code')],
      settings: () => makeHostSettings(),
      sessions: fake.bridge,
      emit: (event) => {
        if (event.type === 'bot.changed') {
          botChangedEvents.push({ botId: event.bot.id, handoffs: event.bot.handoffs })
        }
      },
      log: () => {},
      now: () => clock,
      reportDebounceMs: 10,
    })
    managers.push(manager)
    return manager
  }

  async function loadAndRecover(manager: BotManager) {
    const recovery = vi.spyOn(
      manager as unknown as { runStartupRecovery(): Promise<void> },
      'runStartupRecovery',
    )
    await manager.load()
    if (recovery.mock.results[0]?.value) await recovery.mock.results[0].value
  }

  async function createBot(manager: BotManager, name: string, handle: string) {
    const bot = await manager.create({
      name,
      handle,
      agentId: 'claude-code',
      chatLevel: 'commands',
      grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'commands' }],
      limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
    })
    const mainSessionId = await manager.ensureMainSession(bot.id)
    return { ...bot, mainSessionId }
  }

  async function settleWork(
    manager: BotManager,
    sessionId: string,
    outcome: 'ready' | 'failed',
    error?: string,
  ): Promise<void> {
    clock += 1_000
    fake.runningSessions.delete(sessionId)
    if (outcome === 'ready') fake.repliesBySession.set(sessionId, 'All done.')
    const state: BotWorkSessionState = {
      status: outcome,
      permissionCount: 0,
      error: outcome === 'failed' ? (error ?? 'Command failed') : null,
      lastTurnEndedAt: clock,
      lastTurnReason: outcome === 'failed' ? 'failed' : 'end_turn',
      workPending: false,
    }
    fake.workStates.set(sessionId, state)
    await manager.onLocalSessionUpdate({ sessionId, ...state })
  }

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-handoff-dismiss-'))
    clock = Date.UTC(2026, 11, 25, 12, 0, 0)
    fake = createFakeBridge()
    botChangedEvents = []
  })

  afterEach(async () => {
    for (const manager of managers.splice(0)) {
      await manager.dispose()
    }
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('dismisses a failed handoff, persists dismissedAt across restart, notifies every Bot in the chain, leaves receiver work untouched, and supports undo', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const assistant = await createBot(manager, 'Assistant', 'assistant')
    const relay = await createBot(manager, 'Relay', 'relay')
    const specialist = await createBot(manager, 'Specialist', 'specialist')

    // Assistant -> Relay -> Specialist (nested chain so all 3 Bots appear in the failed handoff chain).
    const h1 = await manager.handoff({
      botId: relay.id,
      sessionId: assistant.mainSessionId,
      text: 'Coordinate deploy',
      title: 'Coordinate deploy',
    })
    const h2 = await manager.handoff({
      botId: specialist.id,
      sessionId: h1.botSessionId!,
      text: 'Run deploy script',
      title: 'Run deploy script',
    })

    // Fail Specialist's work -> h2 settles as failed with chain [assistant, relay, specialist].
    await settleWork(manager, h2.botSessionId!, 'failed', 'Deploy script crashed')
    const failedView = (await manager.get(relay.id)).handoffs?.find(
      (h) => h.toBotId === specialist.id,
    )
    expect(failedView?.status).toBe('failed')
    expect(failedView?.chain).toEqual(
      expect.arrayContaining([assistant.id, relay.id, specialist.id]),
    )
    const failedId = failedView!.id

    // Receiver Bot's own request and session state before dismissal.
    const receiverReqBefore = (await manager.workOf(specialist.id)).find(
      (r) => r.id === h2.requestId,
    )
    expect(receiverReqBefore?.status).toBe('failed')
    expect(receiverReqBefore?.archivedAt).toBeNull()

    botChangedEvents = []
    clock += 5_000
    const dismissAt = clock

    // Dismiss by handoffIds alone.
    const archived = await manager.archiveRequests([], [failedId])

    expect(archived.requests).toEqual([])
    expect(archived.handoffs).toHaveLength(1)
    expect(archived.handoffs?.[0]).toMatchObject({
      id: failedId,
      status: 'failed',
      dismissedAt: dismissAt,
    })

    // Every Bot along the handoff chain received a bot.changed event carrying dismissedAt.
    const notifiedIds = new Set(botChangedEvents.map((e) => e.botId))
    expect(notifiedIds.has(assistant.id)).toBe(true)
    expect(notifiedIds.has(relay.id)).toBe(true)
    expect(notifiedIds.has(specialist.id)).toBe(true)

    // Record stays in history with dismissedAt on disk.
    const persisted = JSON.parse(
      await readFile(path.join(tmpDir, 'state', 'bots-handoffs.json'), 'utf8'),
    ) as { history?: Array<Record<string, unknown>> }
    expect(persisted.history?.find((h) => h.id === failedId)?.dismissedAt).toBe(dismissAt)

    // Receiving Bot's work request and session were NOT modified or archived.
    const receiverReqAfter = (await manager.workOf(specialist.id)).find(
      (r) => r.id === h2.requestId,
    )
    expect(receiverReqAfter?.archivedAt).toBeNull()
    expect(fake.archived).not.toContain(h2.botSessionId)
    expect(fake.stopped).not.toContain(h2.botSessionId)

    // Repeat dismiss is a no-op with no extra bot.changed emits.
    botChangedEvents = []
    const repeat = await manager.archiveRequests([], [failedId])
    expect(repeat.handoffs ?? []).toEqual([])
    expect(botChangedEvents).toHaveLength(0)

    // Survives full BotManager restart.
    await manager.dispose()
    const restarted = makeManager()
    await loadAndRecover(restarted)
    const afterRestart = (await restarted.get(relay.id)).handoffs?.find((h) => h.id === failedId)
    expect(afterRestart?.dismissedAt).toBe(dismissAt)

    // Undo restores the failed handoff, persists removal of dismissedAt, and notifies every Bot.
    botChangedEvents = []
    const restored = await restarted.unarchiveRequests([], [failedId])
    expect(restored.handoffs).toHaveLength(1)
    expect(restored.handoffs?.[0]?.id).toBe(failedId)
    expect(restored.handoffs?.[0]?.dismissedAt).toBeUndefined()
    const undoNotified = new Set(botChangedEvents.map((e) => e.botId))
    expect(undoNotified.has(assistant.id)).toBe(true)
    expect(undoNotified.has(relay.id)).toBe(true)
    expect(undoNotified.has(specialist.id)).toBe(true)

    const persistedAfterUndo = JSON.parse(
      await readFile(path.join(tmpDir, 'state', 'bots-handoffs.json'), 'utf8'),
    ) as { history?: Array<Record<string, unknown>> }
    expect(persistedAfterUndo.history?.find((h) => h.id === failedId)?.dismissedAt).toBeUndefined()
  })

  it('skips running, completed, and unknown handoffs and handles mixed requestIds + handoffIds', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const assistant = await createBot(manager, 'Assistant', 'assistant')
    const ops = await createBot(manager, 'Ops', 'ops')

    // 1. Running handoff.
    await manager.handoff({
      botId: ops.id,
      sessionId: assistant.mainSessionId,
      text: 'Still running',
      title: 'Still running',
    })
    const runningView = (await manager.get(assistant.id)).handoffs?.find(
      (h) => h.title === 'Still running',
    )
    expect(runningView?.status).toBe('running')

    // 2. Completed handoff.
    const hDone = await manager.handoff({
      botId: ops.id,
      sessionId: assistant.mainSessionId,
      text: 'Already completed',
      title: 'Already completed',
    })
    await settleWork(manager, hDone.botSessionId!, 'ready')
    const doneView = (await manager.get(assistant.id)).handoffs?.find(
      (h) => h.title === 'Already completed',
    )
    expect(doneView?.status).toBe('completed')

    // 3. Failed handoff.
    const hFail = await manager.handoff({
      botId: ops.id,
      sessionId: assistant.mainSessionId,
      text: 'Failed task',
      title: 'Failed task',
    })
    await settleWork(manager, hFail.botSessionId!, 'failed', 'Boom')
    const failedView = (await manager.get(assistant.id)).handoffs?.find(
      (h) => h.title === 'Failed task',
    )
    expect(failedView?.status).toBe('failed')

    // 4. Own failed request on assistant.
    const ownReq = await manager.dispatch({
      botId: assistant.id,
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Own failed job',
      prompt: 'Run check',
    })
    await settleWork(manager, ownReq.sessionId!, 'failed', 'Check failed')

    // Mixed archive with running, completed, unknown, and valid failed handoff + own request.
    const mixed = await manager.archiveRequests(
      [ownReq.id],
      [runningView!.id, doneView!.id, 'handoff-does-not-exist', failedView!.id],
    )

    expect(mixed.requests.map((r) => r.id)).toEqual([ownReq.id])
    expect(mixed.handoffs?.map((h) => h.id)).toEqual([failedView!.id])

    // Running and completed handoffs are untouched.
    const assistantView = await manager.get(assistant.id)
    expect(
      assistantView.handoffs?.find((h) => h.id === runningView!.id)?.dismissedAt,
    ).toBeUndefined()
    expect(assistantView.handoffs?.find((h) => h.id === doneView!.id)?.dismissedAt).toBeUndefined()
    expect(assistantView.handoffs?.find((h) => h.id === failedView!.id)?.dismissedAt).toBe(clock)

    // Mixed unarchive restores both.
    const unarchived = await manager.unarchiveRequests(
      [ownReq.id],
      [failedView!.id, 'handoff-does-not-exist'],
    )

    expect(unarchived.requests.map((r) => r.id)).toEqual([ownReq.id])
    expect(unarchived.requests[0]?.archivedAt).toBeNull()
    expect(unarchived.handoffs?.map((h) => h.id)).toEqual([failedView!.id])
    expect(unarchived.handoffs?.[0]?.dismissedAt).toBeUndefined()
  })

  it('reads legacy handoff history without dismissedAt and ignores malformed dismissedAt values', async () => {
    const storage = new BotStorage(tmpDir, () => {})
    const handoffsPath = path.join(tmpDir, 'state', 'bots-handoffs.json')
    const base = {
      fromBotId: 'bot-aaaa1111bbbb',
      toBotId: 'bot-cccc2222dddd',
      fromSessionId: 'main-1',
      title: 'Legacy handoff',
      chain: ['bot-aaaa1111bbbb', 'bot-cccc2222dddd'],
      createdAt: 1_000,
      endedAt: 2_000,
    }
    const ledgerJson = JSON.stringify({
      version: 1,
      handoffs: [],
      history: [
        { ...base, id: 'h-legacy', status: 'failed' },
        { ...base, id: 'h-valid', status: 'failed', dismissedAt: 3_000 },
        { ...base, id: 'h-bad-str', status: 'failed', dismissedAt: 'not-a-number' },
        { ...base, id: 'h-bad-null', status: 'failed', dismissedAt: null },
        { ...base, id: 'h-bad-neg', status: 'failed', dismissedAt: -5 },
        { ...base, id: 'h-bad-bool', status: 'failed', dismissedAt: true },
        { ...base, id: 'h-completed-bad', status: 'completed', dismissedAt: 4_000 },
      ],
    })
    await storage.saveHandoffs([], [], {})
    await writeFile(handoffsPath, ledgerJson, 'utf8')

    const fresh = new BotStorage(tmpDir, () => {})
    const loaded = await fresh.loadHandoffLedger()
    expect(fresh.handoffsUnread).toBe(false)
    const byId = new Map(loaded.history.map((item) => [item.id, item]))
    expect(byId.size).toBe(7)
    expect(byId.get('h-legacy')?.dismissedAt).toBeUndefined()
    expect(byId.get('h-valid')?.dismissedAt).toBe(3_000)
    expect(byId.get('h-bad-str')?.dismissedAt).toBeUndefined()
    expect(byId.get('h-bad-null')?.dismissedAt).toBeUndefined()
    expect(byId.get('h-bad-neg')?.dismissedAt).toBeUndefined()
    expect(byId.get('h-bad-bool')?.dismissedAt).toBeUndefined()
    expect(byId.get('h-completed-bad')?.dismissedAt).toBeUndefined()
  })

  it('rolls back memory on persistHandoffs failure so retrying dismiss succeeds and emits bot.changed', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const assistant = await createBot(manager, 'Assistant', 'assistant')
    const ops = await createBot(manager, 'Ops', 'ops')

    const hFail = await manager.handoff({
      botId: ops.id,
      sessionId: assistant.mainSessionId,
      text: 'Deploy canary',
      title: 'Deploy canary',
    })
    await settleWork(manager, hFail.botSessionId!, 'failed', 'Canary failed')
    const failedId = (await manager.get(assistant.id)).handoffs?.find(
      (h) => h.title === 'Deploy canary',
    )?.id
    expect(failedId).toBeDefined()

    botChangedEvents = []
    const saveSpy = vi
      .spyOn(BotStorage.prototype, 'saveHandoffs')
      .mockRejectedValueOnce(new Error('Disk full'))

    clock += 2_000
    await expect(manager.archiveRequests([], [failedId!])).rejects.toThrow('Disk full')
    expect(botChangedEvents).toHaveLength(0)
    expect(
      (await manager.get(assistant.id)).handoffs?.find((h) => h.id === failedId)?.dismissedAt,
    ).toBeUndefined()

    // Second attempt succeeds once disk recovers.
    clock += 3_000
    const retryAt = clock
    const retried = await manager.archiveRequests([], [failedId!])
    saveSpy.mockRestore()

    expect(retried.handoffs).toHaveLength(1)
    expect(retried.handoffs?.[0]).toMatchObject({ id: failedId, dismissedAt: retryAt })
    const notified = new Set(botChangedEvents.map((e) => e.botId))
    expect(notified.has(assistant.id)).toBe(true)
    expect(notified.has(ops.id)).toBe(true)
    const persisted = JSON.parse(
      await readFile(path.join(tmpDir, 'state', 'bots-handoffs.json'), 'utf8'),
    ) as { history?: Array<Record<string, unknown>> }
    expect(persisted.history?.find((h) => h.id === failedId)?.dismissedAt).toBe(retryAt)
  })

  it('rolls back memory on persistHandoffs failure so retrying undo succeeds and persists', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const assistant = await createBot(manager, 'Assistant', 'assistant')
    const ops = await createBot(manager, 'Ops', 'ops')

    const hFail = await manager.handoff({
      botId: ops.id,
      sessionId: assistant.mainSessionId,
      text: 'Sync billing',
      title: 'Sync billing',
    })
    await settleWork(manager, hFail.botSessionId!, 'failed', 'Timeout')
    const failedId = (await manager.get(assistant.id)).handoffs?.find(
      (h) => h.title === 'Sync billing',
    )?.id
    expect(failedId).toBeDefined()

    clock += 2_000
    const dismissedAt = clock
    await manager.archiveRequests([], [failedId!])

    botChangedEvents = []
    const saveSpy = vi
      .spyOn(BotStorage.prototype, 'saveHandoffs')
      .mockRejectedValueOnce(new Error('Read-only fs'))

    await expect(manager.unarchiveRequests([], [failedId!])).rejects.toThrow('Read-only fs')
    expect(botChangedEvents).toHaveLength(0)
    expect(
      (await manager.get(assistant.id)).handoffs?.find((h) => h.id === failedId)?.dismissedAt,
    ).toBe(dismissedAt)

    // Retry undo succeeds and clears dismissedAt in memory and on disk.
    const retried = await manager.unarchiveRequests([], [failedId!])
    saveSpy.mockRestore()

    expect(retried.handoffs).toHaveLength(1)
    expect(retried.handoffs?.[0]?.dismissedAt).toBeUndefined()
    const notified = new Set(botChangedEvents.map((e) => e.botId))
    expect(notified.has(assistant.id)).toBe(true)
    expect(notified.has(ops.id)).toBe(true)
    const persisted = JSON.parse(
      await readFile(path.join(tmpDir, 'state', 'bots-handoffs.json'), 'utf8'),
    ) as { history?: Array<Record<string, unknown>> }
    expect(persisted.history?.find((h) => h.id === failedId)?.dismissedAt).toBeUndefined()
  })

  it('still emits bot.changed for persisted requests when mixed handoff persistence fails', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const assistant = await createBot(manager, 'Assistant', 'assistant')
    const ops = await createBot(manager, 'Ops', 'ops')

    const hFail = await manager.handoff({
      botId: ops.id,
      sessionId: assistant.mainSessionId,
      text: 'Mixed handoff',
      title: 'Mixed handoff',
    })
    await settleWork(manager, hFail.botSessionId!, 'failed', 'Failed')
    const failedId = (await manager.get(assistant.id)).handoffs?.find(
      (h) => h.title === 'Mixed handoff',
    )?.id
    expect(failedId).toBeDefined()

    const ownReq = await manager.dispatch({
      botId: assistant.id,
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Mixed request',
      prompt: 'Run check',
    })
    await settleWork(manager, ownReq.sessionId!, 'failed', 'Check failed')

    botChangedEvents = []
    const saveSpy = vi
      .spyOn(BotStorage.prototype, 'saveHandoffs')
      .mockRejectedValueOnce(new Error('Disk full'))

    await expect(manager.archiveRequests([ownReq.id], [failedId!])).rejects.toThrow('Disk full')
    saveSpy.mockRestore()

    // Request was already persisted, so assistant still received bot.changed with rolled-back handoff.
    expect(botChangedEvents.some((e) => e.botId === assistant.id)).toBe(true)
    expect(botChangedEvents.some((e) => e.botId === ops.id)).toBe(false)
    expect(
      (await manager.workOf(assistant.id)).find((r) => r.id === ownReq.id)?.archivedAt,
    ).not.toBeNull()
    expect(
      (await manager.get(assistant.id)).handoffs?.find((h) => h.id === failedId)?.dismissedAt,
    ).toBeUndefined()

    // Follow-up handoff dismiss still succeeds.
    const retried = await manager.archiveRequests([], [failedId!])
    expect(retried.handoffs?.map((h) => h.id)).toEqual([failedId])
  })

  it('rollback only reverts unchanged entries and skips deleted, reassigned, or concurrently updated ones', () => {
    const makeEntry = (id: string, dismissedAt?: number): HandoffHistoryEntry => ({
      id,
      fromBotId: 'bot-a',
      toBotId: 'bot-b',
      fromSessionId: 'main-a',
      title: id,
      chain: ['bot-a', 'bot-b'],
      status: 'failed',
      createdAt: 1_000,
      endedAt: 2_000,
      ...(dismissedAt !== undefined ? { dismissedAt } : {}),
    })

    // Dismiss rollback skips deleted, reassigned, and concurrently updated entries.
    const plain = makeEntry('h-plain')
    const removed = makeEntry('h-removed')
    const reassigned = makeEntry('h-reassigned')
    const concurrent = makeEntry('h-concurrent')
    const history = [plain, removed, reassigned, concurrent]
    const dismissed = dismissFailedHandoffs(
      history,
      history.map((h) => h.id),
      5_000,
      () => true,
      () => false,
    )
    reassigned.reassignedTo = { kind: 'bot', botId: 'bot-c', at: 5_100 }
    concurrent.dismissedAt = 6_000
    const liveAfter = [plain, reassigned, concurrent]
    dismissed.rollback(liveAfter)

    expect(plain.dismissedAt).toBeUndefined()
    expect(removed.dismissedAt).toBe(5_000)
    expect(reassigned.dismissedAt).toBe(5_000)
    expect(concurrent.dismissedAt).toBe(6_000)

    // Restore rollback skips concurrently re-dismissed and reassigned entries.
    const undoPlain = makeEntry('u-plain', 4_000)
    const undoRedismissed = makeEntry('u-redismissed', 4_000)
    const undoReassigned = makeEntry('u-reassigned', 4_000)
    const undoHistory = [undoPlain, undoRedismissed, undoReassigned]
    const restored = restoreDismissedHandoffs(
      undoHistory,
      undoHistory.map((h) => h.id),
      () => true,
      () => false,
    )
    undoRedismissed.dismissedAt = 7_000
    undoReassigned.reassignedTo = { kind: 'self', botId: 'bot-a', at: 7_100 }
    restored.rollback(undoHistory)

    expect(undoPlain.dismissedAt).toBe(4_000)
    expect(undoRedismissed.dismissedAt).toBe(7_000)
    expect(undoReassigned.dismissedAt).toBeUndefined()
  })
})
