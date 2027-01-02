// Unit tests for nested multi-hop handoff_to_bot chains: keeping parent handoffs open until
// downstream handoffs settle, failure/cancellation/restart propagation, security ceilings, and
// non-nested single-hop parity (#7473).

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BOT_LIMITS, type BotWorkSessionState } from '@shared/bots'
import type { AgentId } from '@shared/agents'
import type { ModeRank } from '@shared/permission-modes'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { FromSession, UserContent } from '@shared/thread'
import { BotManager } from './manager'
import type { BotManagerDeps, BotSessionBridge } from './manager-deps'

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

interface TrackedHandoffEntry {
  sessionId: string
  entryId: string
  botId: string
  status: 'sent' | 'completed' | 'failed'
  summary: string | null
  endedAt?: number
}

function createFakeBridge() {
  let seq = 1
  const mainSessions = new Map<string, { botId: string; nonEmpty: boolean }>()
  const workStates = new Map<string, BotWorkSessionState>()
  const runningSessions = new Set<string>()
  const repliesBySession = new Map<string, string | null>()
  const starterRanks = new Map<string, ModeRank>()
  const sent: Array<{ sessionId: string; text: string; kettu?: true; from?: FromSession }> = []
  const reports: Array<{ sessionId: string; text: string; from: FromSession }> = []
  const shownReports: Array<{ sessionId: string; text: string; from: FromSession }> = []
  const handoffEntries: TrackedHandoffEntry[] = []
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
    sendMessage: vi.fn(async (sessionId, content: readonly UserContent[], options) => {
      const text = content.map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('\n')
      sent.push({
        sessionId,
        text,
        ...(options?.kettu ? { kettu: true as const } : {}),
        ...(options?.from ? { from: options.from } : {}),
      })
      const main = mainSessions.get(sessionId)
      if (main) main.nonEmpty = true
    }),
    deliverReport: vi.fn(async (sessionId, text, from) => {
      reports.push({ sessionId, text, from })
      return true
    }),
    showReport: vi.fn(async (sessionId, text, from) => {
      shownReports.push({ sessionId, text, from })
    }),
    readLatestReply: vi.fn(async (sessionId) =>
      repliesBySession.has(sessionId) ? repliesBySession.get(sessionId)! : 'Work completed.',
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
    addHandoffEntry: vi.fn((sessionId, entry) => {
      const entryId = `handoff-entry-${seq++}`
      handoffEntries.push({
        sessionId,
        entryId,
        botId: entry.botId,
        status: 'sent',
        summary: null,
      })
      return entryId
    }),
    updateHandoffEntry: vi.fn((sessionId, entryId, changes) => {
      const target = handoffEntries.find(
        (item) => item.sessionId === sessionId && item.entryId === entryId,
      )
      if (!target) return
      target.status = changes.status
      target.summary = changes.summary
      if (changes.endedAt !== undefined) target.endedAt = changes.endedAt
    }),
    deleteBotSessions: vi.fn(async () => []),
  }

  return {
    bridge,
    mainSessions,
    workStates,
    runningSessions,
    repliesBySession,
    starterRanks,
    sent,
    reports,
    shownReports,
    handoffEntries,
    stopped,
    archived,
  }
}

describe('Nested handoff_to_bot chain lifecycle (#7473)', () => {
  let tmpDir: string
  let clock: number
  let fake: ReturnType<typeof createFakeBridge>
  const managers: BotManager[] = []

  function makeManager(
    overrides: Partial<BotManagerDeps> = {},
    bridge: Partial<BotSessionBridge> = {},
  ): BotManager {
    const manager = new BotManager({
      userDataPath: tmpDir,
      hostName: () => 'Test Mac',
      platform: 'darwin',
      projects: () => [{ path: '/Users/dev/app', name: 'app', missing: false, lastOpenedAt: 0 }],
      agents: () => [fakeAgent('claude-code', 'Claude Code')],
      settings: () => makeHostSettings(),
      sessions: Object.assign(fake.bridge, bridge),
      emit: () => {},
      log: () => {},
      now: () => clock,
      reportDebounceMs: 10,
      ...overrides,
    })
    managers.push(manager)
    return manager
  }

  /**
   * Loads a manager and waits for the recovery `load()` leaves running, after a first start too: it
   * settles hand-offs, so a turn ending meanwhile could return before its report was delivered.
   */
  async function loadAndRecover(manager: BotManager) {
    const recovery = vi.spyOn(
      manager as unknown as { runStartupRecovery(): Promise<void> },
      'runStartupRecovery',
    )
    await manager.load()
    expect(recovery).toHaveBeenCalledTimes(1)
    await recovery.mock.results[0]!.value
  }

  async function startTurn(manager: BotManager, sessionId: string) {
    fake.runningSessions.add(sessionId)
    const state: BotWorkSessionState = {
      status: 'running',
      permissionCount: 0,
      error: null,
      lastTurnEndedAt: null,
      workPending: false,
    }
    fake.workStates.set(sessionId, state)
    await manager.onLocalSessionUpdate({
      sessionId,
      status: 'running',
      permissionCount: 0,
      lastTurnEndedAt: null,
      workPending: false,
    })
  }

  async function finishTurn(
    manager: BotManager,
    sessionId: string,
    reply: string,
    options?: { lastTurnReason?: 'end_turn' | 'cancelled' },
  ): Promise<number> {
    clock += 1_000
    const endedAt = clock
    fake.runningSessions.delete(sessionId)
    fake.repliesBySession.set(sessionId, reply)
    const state: BotWorkSessionState = {
      status: 'ready',
      permissionCount: 0,
      error: null,
      lastTurnEndedAt: endedAt,
      lastTurnReason: options?.lastTurnReason ?? 'end_turn',
      workPending: false,
    }
    fake.workStates.set(sessionId, state)
    await manager.onLocalSessionUpdate({
      sessionId,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: endedAt,
      lastTurnReason: options?.lastTurnReason ?? 'end_turn',
      workPending: false,
    })
    return endedAt
  }

  async function failTurn(manager: BotManager, sessionId: string, error: string): Promise<number> {
    clock += 1_000
    const endedAt = clock
    fake.runningSessions.delete(sessionId)
    const state: BotWorkSessionState = {
      status: 'failed',
      permissionCount: 0,
      error,
      lastTurnEndedAt: endedAt,
      lastTurnReason: 'failed',
      workPending: false,
    }
    fake.workStates.set(sessionId, state)
    await manager.onLocalSessionUpdate({
      sessionId,
      status: 'failed',
      permissionCount: 0,
      error,
      lastTurnEndedAt: endedAt,
      lastTurnReason: 'failed',
      workPending: false,
    })
    return endedAt
  }

  /** Has the next work session end its turn before `createWorkSession` returns it. */
  function finishNextWorkAtOnce(reply: string): void {
    const create = vi.mocked(fake.bridge.createWorkSession)
    const start = create.getMockImplementation()!
    create.mockImplementationOnce(async (params) => {
      const created = await start(params)
      fake.runningSessions.delete(created.sessionId)
      fake.repliesBySession.set(created.sessionId, reply)
      fake.workStates.set(created.sessionId, {
        status: 'ready',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: clock,
        lastTurnReason: 'end_turn',
        workPending: false,
      })
      return created
    })
  }

  async function createBot(
    manager: BotManager,
    name: string,
    handle: string,
    chatLevel: 'read' | 'write' | 'commands' | 'full' = 'commands',
  ) {
    return manager.create({
      name,
      handle,
      agentId: 'claude-code',
      chatLevel,
      grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: chatLevel }],
      limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
    })
  }

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-nested-handoff-'))
    clock = Date.UTC(2026, 11, 19, 12, 0, 0)
    fake = createFakeBridge()
  })

  afterEach(async () => {
    for (const manager of managers.splice(0)) {
      await manager.dispose()
    }
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('keeps a 2-hop nested handoff open until Bot B finishes and delivers the final result once to the original caller', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')

    // Root session S hands off to Bot A (H1 -> R_A in W_A).
    const h1 = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-root',
      text: 'Investigate the checkout outage',
      title: 'Checkout outage',
    })
    const wA = h1.botSessionId!

    // Inside W_A, Bot A delegates to Bot B (H2 -> R_B in W_B) and ends turn 1 with acceptance text.
    const h2 = await manager.handoff({
      botId: botB.id,
      sessionId: wA,
      text: 'Inspect payment webhook logs',
      title: 'Inspect payment logs',
    })
    const wB = h2.botSessionId!
    const wATurn1End = await finishTurn(
      manager,
      wA,
      'Handed off to Bot B (@bot-b); waiting for payment log analysis.',
    )

    // R_A and H1 must stay open, S must NOT receive the acceptance text, and reconciliation must hold.
    expect((await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)?.status).toBe(
      'running',
    )
    expect(manager.hasActiveRequestForWorkSession(wA)).toBe(true)
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
      status: 'sent',
      summary: null,
    })
    expect(fake.reports.filter((r) => r.sessionId === 'user-root')).toHaveLength(0)

    // Viewing Bot A triggers reconcileLocalActiveWork; W_A is idle waiting on H2 and must not settle.
    const midViewA = await manager.get(botA.id)
    expect(midViewA.handoffs?.find((h) => h.toBotId === botA.id)?.status).toBe('running')
    expect(fake.reports.filter((r) => r.sessionId === 'user-root')).toHaveLength(0)

    // Bot B finishes and reports its real result back to W_A.
    await finishTurn(manager, wB, 'Webhook signature mismatch after key rotation at 11:40 UTC.')
    expect(fake.reports.filter((r) => r.sessionId === wA)).toHaveLength(1)
    expect(fake.reports.find((r) => r.sessionId === wA)?.from.handoff).toMatchObject({
      botId: botB.id,
      status: 'completed',
      result: 'Webhook signature mismatch after key rotation at 11:40 UTC.',
    })
    // S still must not have been woken yet while W_A processes Bot B's answer.
    expect(fake.reports.filter((r) => r.sessionId === 'user-root')).toHaveLength(0)

    // A stale pre-wake ready snapshot for W_A must be blocked by wakeBoundaries.
    await manager.onLocalSessionUpdate({
      sessionId: wA,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: wATurn1End,
      lastTurnReason: 'end_turn',
      workPending: false,
    })
    expect((await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)?.status).toBe(
      'running',
    )
    expect(fake.reports.filter((r) => r.sessionId === 'user-root')).toHaveLength(0)

    // W_A runs its woken turn and produces the final answer for S.
    await startTurn(manager, wA)
    await finishTurn(
      manager,
      wA,
      'Root cause confirmed by Bot B: webhook signature mismatch after key rotation at 11:40 UTC.',
    )

    const finalReqA = (await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)!
    expect(finalReqA.status).toBe('delivered')
    expect(finalReqA.summary).toBe(
      'Root cause confirmed by Bot B: webhook signature mismatch after key rotation at 11:40 UTC.',
    )
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
      status: 'completed',
      summary:
        'Root cause confirmed by Bot B: webhook signature mismatch after key rotation at 11:40 UTC.',
    })
    const rootReports = fake.reports.filter((r) => r.sessionId === 'user-root')
    expect(rootReports).toHaveLength(1)
    expect(rootReports[0]!.from.handoff).toMatchObject({
      botId: botA.id,
      status: 'completed',
      result:
        'Root cause confirmed by Bot B: webhook signature mismatch after key rotation at 11:40 UTC.',
    })
    expect(manager.hasActiveRequestForWorkSession(wA)).toBe(false)
  })

  it('propagates the final result across a 3-hop chain (S -> Bot A -> Bot B -> Bot C) and wakes S once', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    const botC = await createBot(manager, 'Bot C', 'bot-c')

    const h1 = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-3hop',
      text: 'Audit release readiness',
      title: 'Release audit',
    })
    const wA = h1.botSessionId!

    const h2 = await manager.handoff({
      botId: botB.id,
      sessionId: wA,
      text: 'Verify backend checks',
      title: 'Backend checks',
    })
    const wB = h2.botSessionId!
    await finishTurn(manager, wA, 'Delegated backend checks to Bot B.')

    const h3 = await manager.handoff({
      botId: botC.id,
      sessionId: wB,
      text: 'Run database migration dry-run',
      title: 'DB dry-run',
    })
    const wC = h3.botSessionId!
    await finishTurn(manager, wB, 'Delegated DB dry-run to Bot C.')

    // Neither A nor S should be woken while C is still running.
    expect((await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)?.status).toBe(
      'running',
    )
    expect((await manager.workOf(botB.id)).find((r) => r.id === h2.requestId)?.status).toBe(
      'running',
    )
    expect(fake.reports.filter((r) => r.sessionId === wA)).toHaveLength(0)
    expect(fake.reports.filter((r) => r.sessionId === 'user-3hop')).toHaveLength(0)

    // C finishes -> wakes B.
    await finishTurn(manager, wC, 'All 12 migrations passed dry-run cleanly.')
    expect(fake.reports.filter((r) => r.sessionId === wB)).toHaveLength(1)
    expect(fake.reports.filter((r) => r.sessionId === wA)).toHaveLength(0)
    expect(fake.reports.filter((r) => r.sessionId === 'user-3hop')).toHaveLength(0)

    // B summarizes C's answer -> wakes A.
    await startTurn(manager, wB)
    await finishTurn(manager, wB, 'Backend green; Bot C verified all 12 migrations.')
    expect(fake.reports.filter((r) => r.sessionId === wA)).toHaveLength(1)
    expect(fake.reports.filter((r) => r.sessionId === 'user-3hop')).toHaveLength(0)

    // A summarizes B + C -> wakes S once with the final downstream result.
    await startTurn(manager, wA)
    await finishTurn(manager, wA, 'Release ready: backend green and all 12 migrations verified.')

    const rootReports = fake.reports.filter((r) => r.sessionId === 'user-3hop')
    expect(rootReports).toHaveLength(1)
    expect(rootReports[0]!.from.handoff).toMatchObject({
      botId: botA.id,
      status: 'completed',
      result: 'Release ready: backend green and all 12 migrations verified.',
    })
    expect((await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)).toMatchObject({
      status: 'delivered',
      summary: 'Release ready: backend green and all 12 migrations verified.',
    })
  })

  it('propagates downstream failure up a 3-hop chain without falsely marking ancestor handoffs completed', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    const botC = await createBot(manager, 'Bot C', 'bot-c')

    const h1 = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-fail-chain',
      text: 'Deploy canary build',
      title: 'Deploy canary',
    })
    const wA = h1.botSessionId!
    const h2 = await manager.handoff({
      botId: botB.id,
      sessionId: wA,
      text: 'Run smoke tests',
      title: 'Smoke tests',
    })
    const wB = h2.botSessionId!
    await finishTurn(manager, wA, 'Handed off to Bot B.')

    const h3 = await manager.handoff({
      botId: botC.id,
      sessionId: wB,
      text: 'Check staging cluster health',
      title: 'Cluster health',
    })
    const wC = h3.botSessionId!
    await finishTurn(manager, wB, 'Handed off to Bot C.')

    // Bot C fails.
    await failTurn(manager, wC, 'Staging cluster unreachable (connection refused)')
    expect(fake.reports.find((r) => r.sessionId === wB)?.from.handoff?.status).toBe('failed')

    // Bot B replies normally reporting Bot C's failure (without starting a successful fallback).
    await startTurn(manager, wB)
    await finishTurn(manager, wB, 'Bot C failed: staging cluster unreachable.')
    expect((await manager.workOf(botB.id)).find((r) => r.id === h2.requestId)?.status).toBe(
      'failed',
    )
    expect(fake.reports.find((r) => r.sessionId === wA)?.from.handoff?.status).toBe('failed')

    // Bot A replies normally reporting the downstream failure.
    await startTurn(manager, wA)
    await finishTurn(manager, wA, 'Canary deploy aborted because staging cluster is unreachable.')

    expect((await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)).toMatchObject({
      status: 'failed',
      error: 'Canary deploy aborted because staging cluster is unreachable.',
    })
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
      status: 'failed',
      summary: 'Canary deploy aborted because staging cluster is unreachable.',
    })
    const rootReports = fake.reports.filter((r) => r.sessionId === 'user-fail-chain')
    expect(rootReports).toHaveLength(1)
    expect(rootReports[0]!.from.handoff).toMatchObject({
      botId: botA.id,
      status: 'failed',
      result: 'Canary deploy aborted because staging cluster is unreachable.',
    })
  })

  it('allows an intermediate Bot to recover via a fallback handoff after an earlier child handoff fails', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    const botC = await createBot(manager, 'Bot C', 'bot-c')

    const h1 = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-fallback',
      text: 'Generate quarterly metrics',
    })
    const wA = h1.botSessionId!
    const h2 = await manager.handoff({
      botId: botB.id,
      sessionId: wA,
      text: 'Query primary warehouse',
    })
    await finishTurn(manager, wA, 'Handed off to Bot B.')

    // First child fails, waking W_A.
    await failTurn(manager, h2.botSessionId!, 'Primary warehouse offline')
    await startTurn(manager, wA)

    // W_A delegates to Bot C as a fallback and ends turn 2 while Bot C runs.
    const h3 = await manager.handoff({
      botId: botC.id,
      sessionId: wA,
      text: 'Query replica warehouse',
    })
    await finishTurn(manager, wA, 'Retrying via Bot C on replica warehouse.')
    expect((await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)?.status).toBe(
      'running',
    )
    expect(fake.reports.filter((r) => r.sessionId === 'user-fallback')).toHaveLength(0)

    // Bot C succeeds -> W_A delivers final metrics -> H1 completes.
    await finishTurn(manager, h3.botSessionId!, 'Q4 revenue: $1.2M')
    await startTurn(manager, wA)
    await finishTurn(manager, wA, 'Quarterly metrics from replica via Bot C: Q4 revenue $1.2M.')

    const rootReports = fake.reports.filter((r) => r.sessionId === 'user-fallback')
    expect(rootReports).toHaveLength(1)
    expect(rootReports[0]!.from.handoff).toMatchObject({
      status: 'completed',
      result: 'Quarterly metrics from replica via Bot C: Q4 revenue $1.2M.',
    })
  })

  it('does not poison parent completion when a nested handoff call is rejected synchronously before starting', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    await manager.update(botB.id, { paused: true })

    const h1 = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-sync-reject',
      text: 'Check build status',
    })
    const wA = h1.botSessionId!

    await expect(
      manager.handoff({
        botId: botB.id,
        sessionId: wA,
        text: 'Check CI logs',
      }),
    ).rejects.toThrow('paused')

    await finishTurn(
      manager,
      wA,
      'Bot B was paused, so I checked the build status directly: green.',
    )
    expect((await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)?.status).toBe(
      'delivered',
    )
    expect(
      fake.reports.find((r) => r.sessionId === 'user-sync-reject')?.from.handoff,
    ).toMatchObject({
      status: 'completed',
      result: 'Bot B was paused, so I checked the build status directly: green.',
    })
  })

  it('uses the receiving Bot for mentions and handoffs from another Bot’s work', async () => {
    const manager = makeManager({
      agents: () => [fakeAgent('claude-code', 'Claude Code'), fakeAgent('codex', 'Codex')],
    })
    await loadAndRecover(manager)
    const a = await createBot(manager, 'Bot A', 'bot-a', 'full')
    const own = { agentId: 'codex' as const, model: 'gpt-b', effort: 'low' }
    const b = await manager.create({ name: 'Bot B', handle: 'bot-b', ...own })
    const task = {
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Build',
      prompt: 'Build',
    }
    const parent = await manager.dispatch({ ...task, botId: a.id })
    const sessionId = parent.sessionId!
    const sender = {
      ...fake.workStates.get(sessionId)!,
      agentId: 'claude-code' as const,
      model: 'opus',
      effort: 'high',
    }
    fake.workStates.set('user', sender)
    fake.workStates.set(sessionId, sender)
    const mention = await manager.dispatch({
      ...task,
      botId: b.id,
      workspace: true,
      projectPath: '',
      source: { kind: 'mention', sessionId: 'user' },
    })
    expect.soft(mention).toMatchObject(own)
    const main = await manager.sendMain({ botId: b.id, text: 'Check releases' })
    const current = { ...own, model: 'current', effort: 'medium' }
    fake.workStates.set(main.sessionId, { ...sender, ...current })
    const sent = await manager.handoff({ botId: b.id, sessionId, text: 'Review the build' })
    expect((await manager.workOf(b.id, sent.requestId!))[0]).toMatchObject(current)
  })

  it('keeps an archived pause open until the last local handoff settles', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a', 'full')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    const botC = await createBot(manager, 'Bot C', 'bot-c')
    const parent = await manager.dispatch({
      botId: botA.id,
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Check both builds',
      prompt: 'Check both builds',
    })
    const sessionId = parent.sessionId
    if (!sessionId) throw new Error('Missing parent work session')
    const b = await manager.handoff({ botId: botB.id, sessionId, text: 'Check iOS' })
    const c = await manager.handoff({ botId: botC.id, sessionId, text: 'Check Android' })
    if (!b.botSessionId || !c.botSessionId) throw new Error('Missing child work session')
    await finishTurn(manager, sessionId, 'Waiting for both checks.')
    const stop = { callerSessionId: 'owner', targetHostId: null, cascade: false }
    const stopId = manager.beginSessionStop({ ...stop, sessionId })
    await manager.finishSessionStop({ ...stop, stopId, sessionIds: [sessionId] })
    const archived: BotWorkSessionState = {
      status: 'closed',
      permissionCount: 0,
      error: null,
      lastTurnEndedAt: clock,
      workPending: false,
      archivedAt: ++clock,
    }
    fake.workStates.set(sessionId, archived)
    await manager.onLocalSessionUpdate({ sessionId, ...archived })
    const status = async () => (await manager.workOf(botA.id, parent.id))[0]?.status
    expect(await status()).toBe('paused')
    await expect(manager.deleteRequests([parent.id])).rejects.toMatchObject({ code: 'restricted' })

    await finishTurn(manager, b.botSessionId, 'iOS passed.')
    await manager.onLocalSessionUpdate({ sessionId, ...archived })
    expect(await status()).toBe('paused')
    await finishTurn(manager, c.botSessionId, 'Android passed.')
    expect(manager.hasUnfinishedRequestForWorkSession(sessionId)).toBe(false)
    expect(await status()).toBe('cancelled')
    expect(fake.reports.some((report) => report.sessionId === sessionId)).toBe(false)
    expect((await manager.deleteRequests([parent.id])).deletedRequestIds).toContain(parent.id)
  })

  it('handles downstream cancellation, parent cancellation, and cascaded stop_session cleanly', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')

    // 1. Downstream Bot B request is cancelled -> root handoff fails (never marked completed).
    const hDownCancel = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-cancel-child',
      text: 'Run load test',
      title: 'Load test',
    })
    const wA1 = hDownCancel.botSessionId!
    const hChild1 = await manager.handoff({
      botId: botB.id,
      sessionId: wA1,
      text: 'Execute k6 script',
      title: 'Execute k6',
    })
    await finishTurn(manager, wA1, 'Delegated k6 run to Bot B.')

    await manager.cancelRequest(hChild1.requestId!)
    expect(fake.reports.find((r) => r.sessionId === wA1)?.from.handoff).toMatchObject({
      status: 'failed',
      result: 'Task "Execute k6" was cancelled.',
    })
    await startTurn(manager, wA1)
    await finishTurn(manager, wA1, 'Load test did not finish because Bot B job was cancelled.')
    expect(
      fake.reports.find((r) => r.sessionId === 'user-cancel-child')?.from.handoff,
    ).toMatchObject({
      status: 'failed',
      result: 'Load test did not finish because Bot B job was cancelled.',
    })

    // 2. Cancelling the parent request R_A also cancels downstream R_B and stops W_B without waking W_A.
    const hParentCancel = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-cancel-parent',
      text: 'Run migration',
      title: 'Migration',
    })
    const wA2 = hParentCancel.botSessionId!
    const hChild2 = await manager.handoff({
      botId: botB.id,
      sessionId: wA2,
      text: 'Back up DB',
      title: 'Back up DB',
    })
    const wB2 = hChild2.botSessionId!
    await finishTurn(manager, wA2, 'Delegated backup to Bot B.')

    const reportsToWA2Before = fake.reports.filter((r) => r.sessionId === wA2).length
    await manager.cancelRequest(hParentCancel.requestId!)

    expect(
      (await manager.workOf(botA.id)).find((r) => r.id === hParentCancel.requestId)?.status,
    ).toBe('cancelled')
    expect((await manager.workOf(botB.id)).find((r) => r.id === hChild2.requestId)?.status).toBe(
      'cancelled',
    )
    expect(fake.stopped).toContain(wB2)
    expect(fake.reports.filter((r) => r.sessionId === wA2)).toHaveLength(reportsToWA2Before)
    expect(
      fake.reports.find((r) => r.sessionId === 'user-cancel-parent')?.from.handoff?.status,
    ).toBe('failed')

    // 3. Cascaded finishSessionStop on W_A stops and cancels downstream W_B too.
    const hStop = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-stop-cascade',
      text: 'Index repository',
      title: 'Index repo',
    })
    const wA3 = hStop.botSessionId!
    const hChild3 = await manager.handoff({
      botId: botB.id,
      sessionId: wA3,
      text: 'Parse ASTs',
      title: 'Parse ASTs',
    })
    const wB3 = hChild3.botSessionId!
    await finishTurn(manager, wA3, 'Delegated AST parsing to Bot B.')

    const stopId = manager.beginSessionStop({
      callerSessionId: 'user-stop-cascade',
      targetHostId: null,
      sessionId: wA3,
      cascade: true,
    })
    await manager.finishSessionStop({
      stopId,
      callerSessionId: 'user-stop-cascade',
      targetHostId: null,
      sessionIds: [wA3],
      cascade: true,
    })

    expect((await manager.workOf(botA.id)).find((r) => r.id === hStop.requestId)?.status).toBe(
      'cancelled',
    )
    expect((await manager.workOf(botB.id)).find((r) => r.id === hChild3.requestId)?.status).toBe(
      'cancelled',
    )
    expect(fake.stopped).toContain(wB3)
    expect(
      fake.reports.find((r) => r.sessionId === 'user-stop-cascade')?.from.handoff?.status,
    ).toBe('failed')
  })

  it('waits for all parallel child handoffs from an intermediate Bot before completing the root handoff', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    const botC = await createBot(manager, 'Bot C', 'bot-c')

    const h1 = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-parallel',
      text: 'Compare iOS and Android build times',
    })
    const wA = h1.botSessionId!
    const hB = await manager.handoff({ botId: botB.id, sessionId: wA, text: 'Measure iOS build' })
    const hC = await manager.handoff({
      botId: botC.id,
      sessionId: wA,
      text: 'Measure Android build',
    })
    await finishTurn(manager, wA, 'Dispatched iOS and Android checks in parallel.')

    // First child finishes; W_A acknowledges it while second child is still running.
    await finishTurn(manager, hB.botSessionId!, 'iOS build took 4m10s.')
    await startTurn(manager, wA)
    await finishTurn(manager, wA, 'Got iOS result; still waiting on Android.')

    expect((await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)?.status).toBe(
      'running',
    )
    expect(fake.reports.filter((r) => r.sessionId === 'user-parallel')).toHaveLength(0)

    // Second child finishes; W_A synthesizes both and completes H1.
    await finishTurn(manager, hC.botSessionId!, 'Android build took 3m05s.')
    await startTurn(manager, wA)
    await finishTurn(manager, wA, 'Build times: iOS 4m10s, Android 3m05s.')

    const rootReports = fake.reports.filter((r) => r.sessionId === 'user-parallel')
    expect(rootReports).toHaveLength(1)
    expect(rootReports[0]!.from.handoff).toMatchObject({
      status: 'completed',
      result: 'Build times: iOS 4m10s, Android 3m05s.',
    })
  })

  it('settles parent handoff with downstream outcome (not stale acceptance text) when waking W_A is dropped', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')

    // Case 1: downstream succeeds while deliverReport to W_A returns false (e.g. report limit).
    const hOk = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-dropped-ok',
      text: 'Summarize telemetry',
      title: 'Telemetry',
    })
    const wA1 = hOk.botSessionId!
    const hB1 = await manager.handoff({
      botId: botB.id,
      sessionId: wA1,
      text: 'Fetch p95 latency',
      title: 'Fetch p95',
    })
    await finishTurn(manager, wA1, 'Handed off to Bot B.')

    vi.mocked(fake.bridge.deliverReport!).mockImplementationOnce(async () => false)
    await finishTurn(manager, hB1.botSessionId!, 'p95 latency is 142ms across all regions.')

    expect(fake.reports.find((r) => r.sessionId === 'user-dropped-ok')?.from.handoff).toMatchObject(
      {
        status: 'completed',
        result: 'p95 latency is 142ms across all regions.',
      },
    )

    // Case 2: downstream fails while deliverReport to W_A returns false -> parent fails immediately.
    const hFail = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-dropped-fail',
      text: 'Run backup',
      title: 'Backup',
    })
    const wA2 = hFail.botSessionId!
    const hB2 = await manager.handoff({
      botId: botB.id,
      sessionId: wA2,
      text: 'Snapshot volume',
      title: 'Snapshot',
    })
    await finishTurn(manager, wA2, 'Handed off to Bot B.')

    vi.mocked(fake.bridge.deliverReport!).mockImplementationOnce(async () => false)
    await failTurn(manager, hB2.botSessionId!, 'Disk quota exceeded')

    expect(
      fake.reports.find((r) => r.sessionId === 'user-dropped-fail')?.from.handoff,
    ).toMatchObject({
      status: 'failed',
      result: 'Disk quota exceeded',
    })
  })

  it('persists nested handoff tracking across host restart for running, interrupted, missing, and already-failed downstream work', async () => {
    // 1. Restart while W_A is idle waiting on running W_B: both stay open, then finish cleanly.
    const first = makeManager()
    await first.load()
    const botA = await createBot(first, 'Bot A', 'bot-a')
    const botB = await createBot(first, 'Bot B', 'bot-b')

    const h1 = await first.handoff({
      botId: botA.id,
      sessionId: 'user-restart-ok',
      text: 'Check compliance report',
      title: 'Compliance',
    })
    const wA = h1.botSessionId!
    const h2 = await first.handoff({
      botId: botB.id,
      sessionId: wA,
      text: 'Scan license headers',
      title: 'License scan',
    })
    const wB = h2.botSessionId!
    await finishTurn(first, wA, 'Handed off to Bot B.')
    await first.dispose()

    // Reload host while W_A is ready and W_B is still running.
    clock += 5_000
    const second = makeManager()
    await loadAndRecover(second)

    expect((await second.workOf(botA.id)).find((r) => r.id === h1.requestId)?.status).toBe(
      'running',
    )
    expect((await second.workOf(botB.id)).find((r) => r.id === h2.requestId)?.status).toBe(
      'running',
    )
    expect(fake.reports.filter((r) => r.sessionId === 'user-restart-ok')).toHaveLength(0)

    await finishTurn(second, wB, 'All 184 files carry valid AGPL headers.')
    await startTurn(second, wA)
    await finishTurn(second, wA, 'Compliance passed: 184 files verified by Bot B.')
    expect(fake.reports.find((r) => r.sessionId === 'user-restart-ok')?.from.handoff).toMatchObject(
      {
        status: 'completed',
        result: 'Compliance passed: 184 files verified by Bot B.',
      },
    )

    // 2. Restart while W_B is interrupted (waitingForUser): root handoff must stay open, not complete.
    const hInt = await second.handoff({
      botId: botA.id,
      sessionId: 'user-restart-int',
      text: 'Rotate credentials',
      title: 'Rotate creds',
    })
    const wAInt = hInt.botSessionId!
    const hIntChild = await second.handoff({
      botId: botB.id,
      sessionId: wAInt,
      text: 'Apply vault update',
      title: 'Vault update',
    })
    const wBInt = hIntChild.botSessionId!
    await finishTurn(second, wAInt, 'Handed off to Bot B.')
    await second.dispose()

    clock += 5_000
    fake.runningSessions.delete(wBInt)
    fake.workStates.set(wBInt, {
      status: 'ready',
      permissionCount: 0,
      error: null,
      lastTurnEndedAt: null,
      workPending: false,
      interrupted: { at: clock, reason: 'restart', waitingForUser: true, waitingBackground: false },
    })
    const third = makeManager()
    await loadAndRecover(third)

    expect((await third.workOf(botB.id)).find((r) => r.id === hIntChild.requestId)?.status).toBe(
      'waiting_user',
    )
    expect((await third.workOf(botA.id)).find((r) => r.id === hInt.requestId)?.status).toBe(
      'running',
    )
    expect(fake.reports.filter((r) => r.sessionId === 'user-restart-int')).toHaveLength(0)

    // 3. Restart when W_B's session disappeared completely: fails downstream -> fails root handoff.
    const hMissing = await third.handoff({
      botId: botA.id,
      sessionId: 'user-restart-missing',
      text: 'Run diagnostics',
      title: 'Diagnostics',
    })
    const wAMissing = hMissing.botSessionId!
    const hMissingChild = await third.handoff({
      botId: botB.id,
      sessionId: wAMissing,
      text: 'Collect heap dump',
      title: 'Heap dump',
    })
    const wBMissing = hMissingChild.botSessionId!
    await finishTurn(third, wAMissing, 'Handed off to Bot B.')

    // 4. Restart after child handoff already failed and woke W_A (before W_A finished turn 2):
    //    persisted requestChildHandoffs keeps failure propagation intact across restart.
    const hPersistFail = await third.handoff({
      botId: botA.id,
      sessionId: 'user-restart-fail',
      text: 'Verify staging release',
      title: 'Staging verify',
    })
    const wAFail = hPersistFail.botSessionId!
    const hPersistFailChild = await third.handoff({
      botId: botB.id,
      sessionId: wAFail,
      text: 'Run e2e suite',
      title: 'E2E suite',
    })
    await finishTurn(third, wAFail, 'Handed off to Bot B.')
    await failTurn(third, hPersistFailChild.botSessionId!, 'E2E checkout spec timed out')
    await startTurn(third, wAFail)

    const diskLedger = JSON.parse(
      await readFile(path.join(tmpDir, 'state', 'bots-handoffs.json'), 'utf8'),
    ) as { requestChildHandoffs?: Record<string, unknown[]> }
    expect(diskLedger.requestChildHandoffs?.[hPersistFail.requestId!]).toHaveLength(1)
    await third.dispose()

    clock += 5_000
    fake.runningSessions.delete(wBMissing)
    fake.workStates.delete(wBMissing)
    const fourth = makeManager()
    await fourth.load()

    // Missing downstream session settles as failed and wakes W_A; wait for startup recovery disk
    // persistence and handoff report delivery instead of racing a fixed 30ms timer.
    await vi.waitFor(() => {
      expect(fake.reports.find((r) => r.sessionId === wAMissing)?.from.handoff?.status).toBe(
        'failed',
      )
    })
    expect(
      (await fourth.workOf(botB.id)).find((r) => r.id === hMissingChild.requestId)?.status,
    ).toBe('failed')
    await startTurn(fourth, wAMissing)
    await finishTurn(fourth, wAMissing, 'Diagnostics aborted because Bot B session disappeared.')
    expect(
      fake.reports.find((r) => r.sessionId === 'user-restart-missing')?.from.handoff,
    ).toMatchObject({
      status: 'failed',
      result: 'Diagnostics aborted because Bot B session disappeared.',
    })

    // W_A finishes its turn after restart without any successful replacement.
    await finishTurn(fourth, wAFail, 'Staging verification failed because E2E timed out.')
    expect(
      fake.reports.find((r) => r.sessionId === 'user-restart-fail')?.from.handoff,
    ).toMatchObject({
      status: 'failed',
      result: 'Staging verification failed because E2E timed out.',
    })
  })

  it('keeps a main-chat @handle handoff open when the Bot hands off to another Bot and enforces caller ceiling', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a', 'full')
    const botB = await createBot(manager, 'Bot B', 'bot-b', 'full')

    // User session with read-only rank (1) invokes @bot-a (byUser: true -> runs in Bot A main chat).
    fake.starterRanks.set('user-readonly', 1)
    const h1 = await manager.handoff({
      byUser: true,
      botId: botA.id,
      sessionId: 'user-readonly',
      text: 'Inspect production logs',
      title: 'Inspect logs',
    })
    const mainA = h1.botSessionId
    // Main chat itself runs at full-access rank (4), yet handoff_to_bot must remain capped at read.
    fake.starterRanks.set(mainA, 4)

    // During Bot A's handoff_initial main turn, Bot A hands off to Bot B.
    const h2 = await manager.handoff({
      botId: botB.id,
      sessionId: mainA,
      text: 'Read error trace from logs',
      title: 'Read trace',
    })
    // Caller ceiling must not escalate through Bot A's full-access main chat.
    expect((await manager.workOf(botB.id)).find((r) => r.id === h2.requestId)?.level).toBe('read')

    // Main turn ends with acceptance text -> H1 must stay open ('sent'), not complete prematurely.
    fake.repliesBySession.set(mainA, 'Handed off log trace lookup to Bot B.')
    await manager.onLocalSessionUpdate({
      sessionId: mainA,
      status: 'ready',
      permissionCount: 0,
    })
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
      status: 'sent',
      summary: null,
    })
    expect(fake.reports.filter((r) => r.sessionId === 'user-readonly')).toHaveLength(0)

    // Bot B finishes -> wakes Bot A's main chat for its handoff_summary turn.
    await finishTurn(manager, h2.botSessionId!, 'Found NullPointerException in AuthFilter.java:88.')
    expect(fake.reports.filter((r) => r.sessionId === mainA)).toHaveLength(1)
    expect(fake.reports.filter((r) => r.sessionId === 'user-readonly')).toHaveLength(0)

    // Bot A's main chat finishes its summary turn -> H1 completes with the real final conclusion.
    fake.repliesBySession.set(
      mainA,
      'Bot B located the failure: NullPointerException in AuthFilter.java:88.',
    )
    await manager.onLocalSessionUpdate({
      sessionId: mainA,
      status: 'ready',
      permissionCount: 0,
    })
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
      status: 'completed',
      summary: 'Bot B located the failure: NullPointerException in AuthFilter.java:88.',
    })
    const rootReports = fake.reports.filter((r) => r.sessionId === 'user-readonly')
    expect(rootReports).toHaveLength(1)
    expect(rootReports[0]!.from.handoff).toMatchObject({
      botId: botA.id,
      status: 'completed',
      result: 'Bot B located the failure: NullPointerException in AuthFilter.java:88.',
    })
  })

  it('keeps a main-chat handoff open under its caller ceiling when its nested job is reassigned', async () => {
    const manager = makeManager({ personalAgentV1: true })
    await manager.load()
    const botA = await createBot(manager, 'Bot A', 'bot-a', 'full')
    const botB = await createBot(manager, 'Bot B', 'bot-b', 'full')
    const botC = await createBot(manager, 'Bot C', 'bot-c', 'full')

    // A read-only user session asks @bot-a, whose full-access main chat hands the job to Bot B.
    fake.starterRanks.set('user-readonly', 1)
    const h1 = await manager.handoff({
      byUser: true,
      botId: botA.id,
      sessionId: 'user-readonly',
      text: 'Inspect production logs',
      title: 'Inspect logs',
    })
    const mainA = h1.botSessionId
    fake.starterRanks.set(mainA, 4)
    const h2 = await manager.handoff({
      botId: botB.id,
      sessionId: mainA,
      text: 'Read error trace from logs',
      title: 'Read trace',
    })
    fake.repliesBySession.set(mainA, 'Handed the trace to Bot B.')
    await manager.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })

    // The user moves the job to Bot C, then to Bot A itself. H1 waits on each replacement in turn.
    const toBot = await manager.reassign({
      requestId: h2.requestId!,
      target: { kind: 'bot', botId: botC.id },
    })
    expect((await manager.workOf(botC.id)).map((r) => r.level)).toEqual(['read'])
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)?.status).toBe('sent')

    const toSelf = await manager.reassign({
      handoffId: toBot.handoff!.id,
      target: { kind: 'self' },
    })
    expect(toSelf.request?.level).toBe('read')
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)?.status).toBe('sent')
    expect(fake.reports).toEqual([])

    // Its result wakes Bot A's main chat, whose summary is the answer the user's session gets.
    await finishTurn(manager, toSelf.request!.sessionId!, 'Null pointer in AuthFilter.java:88.')
    await expect
      .poll(() => fake.sent.filter((m) => m.sessionId === mainA && m.kettu).length)
      .toBe(1)
    fake.repliesBySession.set(mainA, 'The logs show a null pointer in AuthFilter.java:88.')
    await manager.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
      status: 'completed',
      summary: 'The logs show a null pointer in AuthFilter.java:88.',
    })
  })

  it('returns a nested job the user reassigns to its own Bot to the work session waiting for it', async () => {
    const manager = makeManager({ personalAgentV1: true })
    await manager.load()
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    fake.starterRanks.set('user-readonly', 1)
    const h1 = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-readonly',
      text: 'Investigate the checkout outage',
      title: 'Checkout outage',
    })
    const wA = h1.botSessionId!
    const h2 = await manager.handoff({
      botId: botB.id,
      sessionId: wA,
      text: 'Inspect payment webhook logs',
      title: 'Inspect payment logs',
    })
    await finishTurn(manager, wA, 'Handed off to Bot B.')

    const { request } = await manager.reassign({
      requestId: h2.requestId!,
      target: { kind: 'self' },
    })
    expect(request).toMatchObject({ parentRequestId: h1.requestId, level: 'read' })
    const waiting = (await manager.workOf(botA.id)).find((r) => r.id === h1.requestId)
    expect(waiting?.status).toBe('running')

    await finishTurn(manager, request!.sessionId!, 'Webhook signature mismatch.')
    expect(fake.reports.map((r) => r.sessionId)).toEqual([wA])
    await startTurn(manager, wA)
    await finishTurn(manager, wA, 'Root cause: webhook signature mismatch.')
    expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
      status: 'completed',
      summary: 'Root cause: webhook signature mismatch.',
    })
  })

  it('reports a reassigned child once to the retried parent work session', async () => {
    const manager = makeManager({ personalAgentV1: true })
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    const botC = await createBot(manager, 'Bot C', 'bot-c')
    const task = {
      botId: botA.id,
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Checkout outage',
      prompt: 'Investigate the checkout outage',
    }
    const first = await manager.dispatch(task)
    if (first.sessionId === null) throw new Error('First attempt did not start')
    await failTurn(manager, first.sessionId, 'Logs unavailable')
    const retry = await manager.dispatch({ ...task, retryOf: first.id })
    expect(retry.attempt).toBe(2)
    const sessionId = retry.sessionId
    if (sessionId === null) throw new Error('Retry did not start')

    const child = await manager.handoff({
      botId: botB.id,
      sessionId,
      text: 'Inspect payment logs',
    })
    if (child.handoffId === undefined) throw new Error('Missing child handoff')
    await finishTurn(manager, sessionId, 'Waiting for payment logs.')
    await manager.reassign({
      handoffId: child.handoffId,
      target: { kind: 'bot', botId: botC.id },
    })
    const [replacement] = await manager.workOf(botC.id)
    if (replacement?.sessionId == null) throw new Error('Replacement did not start')
    await finishTurn(manager, replacement.sessionId, 'Found a payment timeout.')
    expect(fake.reports.filter((report) => report.from.handoff)).toMatchObject([
      {
        sessionId,
        from: {
          handoff: { botId: botC.id, status: 'completed', result: 'Found a payment timeout.' },
        },
      },
    ])
  })

  it('takes a job that is done before its dispatch returns as done, and one that cannot start as failed', async () => {
    const manager = makeManager()
    await manager.load()
    const bot = await createBot(manager, 'Bot A', 'bot-a')

    finishNextWorkAtOnce('It is 42.')
    const started = await manager.handoff({
      botId: bot.id,
      sessionId: 'user-root',
      text: 'What is the answer?',
      title: 'Quick question',
    })
    expect(started.status).toBe('delivered')
    expect(fake.handoffEntries).toMatchObject([
      { entryId: started.entryId, status: 'completed', summary: 'It is 42.' },
    ])
    expect(fake.reports.map((r) => r.from.handoff)).toMatchObject([
      { status: 'completed', result: 'It is 42.' },
    ])
    expect((await manager.get(bot.id)).handoffs).toMatchObject([{ status: 'completed' }])

    vi.mocked(fake.bridge.createWorkSession).mockRejectedValueOnce(new Error('agent offline'))
    await expect(
      manager.handoff({ botId: bot.id, sessionId: 'user-root', text: 'And the question?' }),
    ).rejects.toMatchObject({
      message: 'Bot A could not start the work: agent offline',
      data: { reason: 'bot_start_failed' },
    })
    expect(fake.handoffEntries[1]).toMatchObject({ status: 'failed', summary: 'agent offline' })
  })

  it('checks the selected worker quota before reassigning a job', async () => {
    const codex = fakeAgent('codex', 'Codex')
    const manager = makeManager({
      personalAgentV1: true,
      agents: () => [
        fakeAgent('claude-code', 'Claude Code'),
        {
          ...codex,
          limits: [
            {
              window: 'five_hour',
              label: '5-hour',
              usedPercent: 100,
              resetsAt: clock + 3600000,
              state: 'ok',
              observedAt: clock,
            },
          ],
        },
      ],
    })
    await loadAndRecover(manager)
    const a = await createBot(manager, 'Bot A', 'bot-a')
    const b = await createBot(manager, 'Bot B', 'bot-b')
    await manager.update(b.id, { work: { agentId: 'codex', model: 'gpt-b', effort: 'low' } })
    const original = await manager.dispatch({
      botId: a.id,
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Review',
      prompt: 'Review changes',
    })
    await expect(
      manager.reassign({
        requestId: original.id,
        target: { kind: 'bot', botId: b.id },
      }),
    ).rejects.toMatchObject({ data: { reason: 'plan_used' } })
    expect(await manager.workOf(b.id)).toHaveLength(0)
  })

  it('reassigns a job whose replacement is done before its dispatch returns', async () => {
    const manager = makeManager({ personalAgentV1: true })
    await manager.load()
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await createBot(manager, 'Bot B', 'bot-b')
    const original = await manager.dispatch({
      botId: botA.id,
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Weekly report',
      prompt: 'Compile the weekly report',
    })

    finishNextWorkAtOnce('Bot B compiled it.')
    const toBot = await manager.reassign({
      requestId: original.id,
      target: { kind: 'bot', botId: botB.id },
    })
    expect(toBot.handoff).toMatchObject({ toBotId: botB.id, status: 'completed' })
    expect((await manager.workOf(botA.id)).find((r) => r.id === original.id)).toMatchObject({
      status: 'cancelled',
      reassignedTo: { kind: 'bot', botId: botB.id, handoffId: toBot.handoff!.id },
    })

    finishNextWorkAtOnce('Bot A compiled it.')
    const toSelf = await manager.reassign({
      handoffId: toBot.handoff!.id,
      target: { kind: 'self' },
    })
    expect(toSelf.request).toMatchObject({
      botId: botA.id,
      status: 'delivered',
      summary: 'Bot A compiled it.',
      reassignedFrom: { kind: 'bot', botId: botB.id },
    })
  })

  it.each([true, false])(
    'keeps on work whether a channel asked for it once the hand-off has ended (%s)',
    async (channel) => {
      const manager = makeManager()
      await loadAndRecover(manager)
      const botA = await createBot(manager, 'Bot A', 'bot-a', 'full')
      const botB = await createBot(manager, 'Bot B', 'bot-b', 'full')
      const came = (id: string): boolean => {
        if (id === 'user-session') return channel
        const start = manager.sessionStart(id)
        return start.channel || start.from.some(came)
      }
      fake.bridge.cameThroughChannel = came
      fake.starterRanks.set('user-session', 4)
      const h1 = await manager.handoff({
        byUser: true,
        botId: botA.id,
        sessionId: 'user-session',
        text: 'Look into it',
        title: 'Look',
      })
      const mainA = h1.botSessionId!
      fake.starterRanks.set(mainA, 4)
      const h2 = await manager.handoff({
        botId: botB.id,
        sessionId: mainA,
        text: 'Read the log',
        title: 'Read',
      })
      expect(came(h2.botSessionId!)).toBe(channel)

      await manager.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })
      await finishTurn(manager, h2.botSessionId!, 'Found it.')
      await manager.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })
      expect(fake.handoffEntries.find((e) => e.entryId === h1.entryId)?.status).toBe('completed')
      expect(came(mainA)).toBe(false)
      expect(came(h2.botSessionId!)).toBe(channel)

      const again = makeManager()
      await again.load()
      expect(again.sessionStart(h2.botSessionId!).channel).toBe(channel)
    },
  )

  it('preserves permission ceilings, loop guard, and single-hop parity', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a', 'commands')
    const botB = await createBot(manager, 'Bot B', 'bot-b', 'write')
    const botC = await createBot(manager, 'Bot C', 'bot-c', 'full')

    // 1. Nested chain permission ceiling: min(caller, each target grant/level).
    fake.starterRanks.set('user-full', 4)
    const hA = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-full',
      text: 'Start chain',
    })
    const hB = await manager.handoff({
      botId: botB.id,
      sessionId: hA.botSessionId!,
      text: 'Second hop',
    })
    const hC = await manager.handoff({
      botId: botC.id,
      sessionId: hB.botSessionId!,
      text: 'Third hop',
    })
    expect((await manager.workOf(botA.id)).find((r) => r.id === hA.requestId)?.level).toBe(
      'commands',
    )
    expect((await manager.workOf(botB.id)).find((r) => r.id === hB.requestId)?.level).toBe('write')
    expect((await manager.workOf(botC.id)).find((r) => r.id === hC.requestId)?.level).toBe('write')

    // 2. Loop guard rejects returning to any Bot already on the chain.
    await expect(
      manager.handoff({ botId: botA.id, sessionId: hC.botSessionId!, text: 'Loop to A' }),
    ).rejects.toThrow("already on this job's chain")
    await expect(
      manager.handoff({ botId: botB.id, sessionId: hC.botSessionId!, text: 'Loop to B' }),
    ).rejects.toThrow("already on this job's chain")

    // 3. Non-nested single-hop handoff completes immediately on its first turn.
    const single = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-single',
      text: 'Quick question',
      title: 'Quick question',
    })
    await finishTurn(manager, single.botSessionId!, 'Direct single-hop answer.')
    expect(fake.reports.filter((r) => r.sessionId === 'user-single')).toHaveLength(1)
    expect(fake.reports.find((r) => r.sessionId === 'user-single')?.from.handoff).toMatchObject({
      botId: botA.id,
      status: 'completed',
      result: 'Direct single-hop answer.',
    })
  })

  it('takes a job from a plugin at once, held to how far the user lets the plugin go', async () => {
    let ceiling: ModeRank = 3
    const pluginCeiling = vi.fn(async () => ceiling)
    const manager = makeManager({}, { pluginCeiling })
    await loadAndRecover(manager)
    const full = await createBot(manager, 'Bot A', 'bot-a', 'full')
    const reads = await createBot(manager, 'Bot B', 'bot-b', 'read')
    for (const [bot, rank, level] of [
      [full, 1, 'read'],
      [full, 3, 'commands'],
      [full, 4, 'full'],
      [reads, 4, 'read'],
    ] as const) {
      ceiling = rank
      const job = { botId: bot.id, sessionId: 'plugin:p0123456789ab', text: 'Look at it' }
      expect(await manager.handoffAsk(job)).toBeNull()
      const { requestId } = await manager.handoff(job)
      const work = (await manager.workOf(bot.id)).find((item) => item.id === requestId)
      expect(work?.level).toBe(level)
      expect(pluginCeiling).toHaveBeenLastCalledWith('p0123456789ab', bot.agentId)
    }
  })

  describe('work from outside', () => {
    async function outsideWork(manager: BotManager, botId: string): Promise<string> {
      const work = await manager.dispatch({
        botId,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Answer a comment',
        prompt: 'Reply to the comment',
        source: { kind: 'channel', channelKey: 'plugin:gh:issues', chatId: 'acme/app' },
      })
      return work.sessionId!
    }
    const levelOf = async (manager: BotManager, botId: string, requestId?: string) =>
      (await manager.workOf(botId)).find((item) => item.id === requestId)?.level

    it('is handed on at once when it may do more than read, never above its own level', async () => {
      const manager = makeManager()
      await loadAndRecover(manager)
      const botA = await createBot(manager, 'Bot A', 'bot-a', 'full')
      const botB = await createBot(manager, 'Bot B', 'bot-b', 'full')
      const botC = await createBot(manager, 'Bot C', 'bot-c', 'full')
      const secret = await createBot(manager, 'Secret', 'secret', 'full')
      const closed = await createBot(manager, 'Closed', 'closed', 'full')
      await manager.update(secret.id, { collab: { private: true, exceptions: [botA.id] } })
      await manager.update(closed.id, { collab: { acceptHandoffs: false } })
      await manager.update(botA.id, {
        channels: { 'plugin:gh:issues': { enabled: true, maxLevel: 'commands' } },
      })
      const work = await outsideWork(manager, botA.id)
      fake.bridge.turnLevel = (id) => (id === work ? 'write' : null)

      const job = { botId: botB.id, sessionId: work, text: 'Look at it' }
      expect(manager.handoffTrailOf(work).origin).toBe('outside')
      await expect(manager.handoffAsk(job)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoff(job)).rejects.toMatchObject({ code: 'forbidden' })
      for (const target of [botC, secret, closed] as const) {
        const next = { botId: target.id, sessionId: work, text: 'Go on' }
        await expect(manager.handoff(next)).rejects.toThrow()
        await expect(manager.handoffAsk(next)).rejects.toThrow()
      }
      expect(await manager.workOf(botB.id)).toEqual([])
      expect(await manager.workOf(botC.id)).toEqual([])
      expect(await manager.workOf(secret.id)).toEqual([])
      expect(await manager.workOf(closed.id)).toEqual([])
      expect(fake.sent).toEqual([])
      expect(fake.handoffEntries).toEqual([])
      expect(fake.bridge.createMainSession).not.toHaveBeenCalled()
      expect(await levelOf(manager, botA.id, (await manager.workOf(botA.id))[0]?.id)).toBe(
        'commands',
      )
    })

    it('waits for the owner when it may only read, also after a restart', async () => {
      const manager = makeManager()
      await loadAndRecover(manager)
      const botA = await createBot(manager, 'Bot A', 'bot-a', 'full')
      const botB = await createBot(manager, 'Bot B', 'bot-b', 'full')
      const botC = await createBot(manager, 'Bot C', 'bot-c', 'full')
      const work = await outsideWork(manager, botA.id)
      const job = { botId: botB.id, sessionId: work, text: 'Look at it', contextSummary: 'Notes' }

      await expect(manager.handoff(job)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoffAsk(job)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoff({ ...job, allowedByOwner: true })).rejects.toMatchObject({
        code: 'forbidden',
      })
      expect(await manager.workOf(botB.id)).toEqual([])
      expect(fake.sent).toEqual([])
      expect(fake.handoffEntries).toEqual([])
      expect(fake.bridge.createMainSession).not.toHaveBeenCalled()

      const again = makeManager()
      await again.load()
      const next = { botId: botC.id, sessionId: work, text: 'Go on' }
      expect(again.handoffTrailOf(work).origin).toBe('outside')
      await expect(again.handoff(next)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(again.handoffAsk(next)).rejects.toMatchObject({ code: 'forbidden' })
      expect(await again.workOf(botC.id)).toEqual([])
      expect(fake.sent).toEqual([])
    })

    it('refuses outside-origin handoffs from a Bot main chat without turnCeiling, while owner handoffs still succeed', async () => {
      const manager = makeManager()
      await loadAndRecover(manager)
      const botA = await createBot(manager, 'Bot A', 'bot-a', 'full')
      const botB = await createBot(manager, 'Bot B', 'bot-b', 'full')
      const mainSessionId = await manager.ensureMainSession(botA.id)
      const origins = new Map<string, 'owner' | 'outside'>([[mainSessionId, 'outside']])
      fake.bridge.turnOrigin = (id) => origins.get(id)

      const withParam = {
        botId: botB.id,
        sessionId: mainSessionId,
        text: 'Act on outside report',
        turnOrigin: 'outside' as const,
      }
      const fromTurnOnly = {
        botId: botB.id,
        sessionId: mainSessionId,
        text: 'Act on outside report without param',
      }
      await expect(manager.handoffAsk(withParam)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoff(withParam)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoffAsk(fromTurnOnly)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoff(fromTurnOnly)).rejects.toMatchObject({ code: 'forbidden' })
      expect(await manager.workOf(botB.id)).toEqual([])

      // Owner-initiated @handle (byUser) and a fresh owner turn in the same chat still succeed.
      const byOwner = await manager.handoff({
        botId: botB.id,
        sessionId: mainSessionId,
        text: 'Owner typed @bot-b',
        byUser: true,
      })
      expect(byOwner.botSessionId).toBeTruthy()
      origins.set(mainSessionId, 'owner')
      const ownerTurn = await manager.handoff({
        botId: botB.id,
        sessionId: mainSessionId,
        text: 'Owner asked Bot A to delegate',
      })
      expect(ownerTurn.requestId).toBeTruthy()
      expect(await manager.workOf(botB.id)).toHaveLength(1)
    })

    it('traces turnOrigin outside up through parent requests without turnCeiling, while clean owner work still hands off', async () => {
      const manager = makeManager()
      await loadAndRecover(manager)
      const botA = await createBot(manager, 'Bot A', 'bot-a', 'full')
      const botB = await createBot(manager, 'Bot B', 'bot-b', 'full')

      const taintedParent = await manager.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '',
        workspace: true,
        title: 'Owner work tainted by outside report',
        prompt: 'Check report',
        source: { kind: 'main' },
        turnOrigin: 'outside',
      })
      const childFromTainted = await manager.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Child of tainted work',
        prompt: 'Follow up',
        parentSessionId: taintedParent.sessionId!,
      })
      // Even when the current turn origin is back to owner and no turnCeiling was set, the trail stays outside.
      fake.bridge.turnOrigin = () => 'owner'

      expect(manager.handoffTrailOf(taintedParent.sessionId!).origin).toBe('outside')
      expect(manager.handoffTrailOf(childFromTainted.sessionId!).origin).toBe('outside')
      for (const sessionId of [taintedParent.sessionId!, childFromTainted.sessionId!]) {
        await expect(
          manager.handoffAsk({ botId: botB.id, sessionId, text: 'Forward tainted work' }),
        ).rejects.toMatchObject({ code: 'forbidden' })
        await expect(
          manager.handoff({ botId: botB.id, sessionId, text: 'Forward tainted work' }),
        ).rejects.toMatchObject({ code: 'forbidden' })
      }
      expect(await manager.workOf(botB.id)).toEqual([])

      // Clean owner-origin work can still hand off to Bot B.
      const cleanWork = await manager.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Clean owner work',
        prompt: 'Do owner work',
        source: { kind: 'main' },
        turnOrigin: 'owner',
      })
      expect(manager.handoffTrailOf(cleanWork.sessionId!).origin).toBe('owner')
      const ok = await manager.handoff({
        botId: botB.id,
        sessionId: cleanWork.sessionId!,
        text: 'Delegate clean work',
      })
      expect(ok.requestId).toBeTruthy()
      expect(await manager.workOf(botB.id)).toHaveLength(1)
    })

    it('refuses outside-origin handoffs from a regular user session without turnCeiling, while owner handoffs still succeed', async () => {
      const manager = makeManager()
      await loadAndRecover(manager)
      const botB = await createBot(manager, 'Bot B', 'bot-b', 'full')
      const origins = new Map<string, 'owner' | 'outside'>([
        ['user-outside', 'outside'],
        ['user-owner', 'owner'],
      ])
      fake.bridge.turnOrigin = (id) => origins.get(id)

      const withParam = {
        botId: botB.id,
        sessionId: 'user-outside',
        text: 'From outside turn',
        turnOrigin: 'outside' as const,
      }
      const fromTurnOnly = {
        botId: botB.id,
        sessionId: 'user-outside',
        text: 'From outside turn without param',
      }
      await expect(manager.handoffAsk(withParam)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoff(withParam)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoffAsk(fromTurnOnly)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(manager.handoff(fromTurnOnly)).rejects.toMatchObject({ code: 'forbidden' })
      expect(await manager.workOf(botB.id)).toEqual([])

      // User's own @bot-b in that session (byUser) and owner-origin sessions still hand off.
      const byOwner = await manager.handoff({
        botId: botB.id,
        sessionId: 'user-outside',
        text: 'Owner manually mentions @bot-b',
        byUser: true,
      })
      expect(byOwner.botSessionId).toBeTruthy()
      const fromOwner = await manager.handoff({
        botId: botB.id,
        sessionId: 'user-owner',
        text: 'Owner asks agent to hand off',
      })
      expect(fromOwner.requestId).toBeTruthy()
      expect(await manager.workOf(botB.id)).toHaveLength(1)
    })
  })

  it('reports the reply when the Bot is looked at while that reply is still being read', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const bot = await createBot(manager, 'Bot A', 'bot-a')
    const handoff = await manager.handoff({
      botId: bot.id,
      sessionId: 'user-looking',
      text: 'Check the headers',
    })
    let reading!: () => void
    const started = new Promise<void>((resolve) => (reading = resolve))
    let read!: (reply: string) => void
    vi.mocked(fake.bridge.readLatestReply).mockImplementationOnce(() => {
      reading()
      return new Promise((resolve) => (read = resolve))
    })
    const finished = finishTurn(manager, handoff.botSessionId!, 'All headers are valid.')
    await started
    await manager.get(bot.id)
    expect(fake.reports).toEqual([])

    read('All headers are valid.')
    await finished
    expect(fake.reports.map((r) => r.from.handoff)).toEqual([
      expect.objectContaining({ status: 'completed', result: 'All headers are valid.' }),
    ])
  })

  it('guards parent work during child settlement awaits, queued child handoffs, and downstream Bot deletion', async () => {
    const manager = makeManager()
    await loadAndRecover(manager)
    const botA = await createBot(manager, 'Bot A', 'bot-a')
    const botB = await manager.create({
      name: 'Bot B',
      handle: 'bot-b',
      agentId: 'claude-code',
      chatLevel: 'commands',
      grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'commands' }],
      limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 1 },
    })

    // 1. Queued child handoff (Bot B at maxConcurrent=1) still holds parent open until dequeued and done.
    const blocker = await manager.dispatch({
      botId: botB.id,
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Busy task',
      prompt: 'Occupy Bot B slot',
    })
    const hQueued = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-queued-child',
      text: 'Wait on busy Bot B',
    })
    const wA = hQueued.botSessionId!
    const hChildQueued = await manager.handoff({
      botId: botB.id,
      sessionId: wA,
      text: 'Queued work on Bot B',
    })
    expect(hChildQueued.status).toBe('queued')
    expect(hChildQueued.botSessionId).toBeNull()
    await finishTurn(manager, wA, 'Queued handoff on Bot B.')
    expect((await manager.workOf(botA.id)).find((r) => r.id === hQueued.requestId)?.status).toBe(
      'running',
    )
    expect(fake.reports.filter((r) => r.sessionId === 'user-queued-child')).toHaveLength(0)

    // Release Bot B's slot -> queued child handoff launches.
    await finishTurn(manager, blocker.sessionId!, 'Blocker finished.')
    await vi.waitFor(async () => {
      const reqB = (await manager.workOf(botB.id)).find((r) => r.id === hChildQueued.requestId)
      expect(reqB?.status).toBe('running')
      expect(reqB?.sessionId).toBeTruthy()
    })
    const wB = (await manager.workOf(botB.id)).find(
      (r) => r.id === hChildQueued.requestId,
    )!.sessionId!

    // 2. Concurrent reconciliation while H2 is mid-settlement (inside updateHandoffEntry await)
    //    must NOT prematurely settle W_A with its stale turn 1 acceptance text.
    let releaseEntryUpdate!: () => void
    const entryUpdateGate = new Promise<void>((resolve) => {
      releaseEntryUpdate = resolve
    })
    let enteredGate!: () => void
    const enteredGatePromise = new Promise<void>((resolve) => {
      enteredGate = resolve
    })
    const origUpdate = vi.mocked(fake.bridge.updateHandoffEntry).getMockImplementation()!
    vi.mocked(fake.bridge.updateHandoffEntry).mockImplementationOnce(
      async (sessionId, entryId, changes) => {
        origUpdate(sessionId, entryId, changes)
        enteredGate()
        await entryUpdateGate
      },
    )

    const finishChildPromise = finishTurn(manager, wB, 'Queued Bot B task succeeded.')
    await enteredGatePromise
    // Trigger reconcileLocalActiveWork while H2 is deleted from `handoffs` but still settling.
    await manager.get(botA.id)
    expect((await manager.workOf(botA.id)).find((r) => r.id === hQueued.requestId)?.status).toBe(
      'running',
    )
    expect(fake.reports.filter((r) => r.sessionId === 'user-queued-child')).toHaveLength(0)

    releaseEntryUpdate()
    await finishChildPromise
    await startTurn(manager, wA)
    await finishTurn(manager, wA, 'Final result after queued Bot B finished.')
    expect(
      fake.reports.find((r) => r.sessionId === 'user-queued-child')?.from.handoff,
    ).toMatchObject({
      status: 'completed',
      result: 'Final result after queued Bot B finished.',
    })

    // 3. Deleting downstream Bot B mid-chain propagates failure up to the root handoff.
    const hDel = await manager.handoff({
      botId: botA.id,
      sessionId: 'user-bot-deleted',
      text: 'Delegate to Bot B before deletion',
    })
    const wADel = hDel.botSessionId!
    await manager.handoff({
      botId: botB.id,
      sessionId: wADel,
      text: 'Work on soon-to-be-deleted Bot B',
    })
    await finishTurn(manager, wADel, 'Handed off to Bot B.')

    await manager.delete(botB.id)
    expect(fake.reports.find((r) => r.sessionId === wADel)?.from.handoff).toMatchObject({
      status: 'failed',
      result: 'Bot was deleted before completing the handoff.',
    })
    await startTurn(manager, wADel)
    await finishTurn(manager, wADel, 'Could not complete because Bot B was deleted.')
    expect(
      fake.reports.find((r) => r.sessionId === 'user-bot-deleted')?.from.handoff,
    ).toMatchObject({
      status: 'failed',
      result: 'Could not complete because Bot B was deleted.',
    })
  })
})
