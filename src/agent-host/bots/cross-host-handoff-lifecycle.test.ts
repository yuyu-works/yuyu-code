// Regression tests for cross-host Bot handoff lifecycle, target-host restart reconciliation,
// and parent-request cancel/retry attempt isolation (#13215, #13178, #13179).

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, HostEvent } from '@shared/agent-host'
import {
  DEFAULT_BOT_LIMITS,
  type BotRemoteAnswer,
  type BotRemoteCall,
  type BotWorkSessionState,
} from '@shared/bots'
import type { RemoteAgentHandoffParams, RemoteHostBots } from '@shared/bot-remote-handoff'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { FromSession } from '@shared/thread'
import { Sends } from '../sends'
import { matchesRequestAttempt, resolveParentWorkRequest } from './handoff-delivery'
import { BotManager } from './manager'
import type { BotSessionBridge } from './manager-deps'
import { botRemoteHandoffRpcHandlers } from './remote-handoffs'

function fakeAgent(id: 'codex' | 'claude-code', name: string): AgentStatus {
  return {
    id,
    name,
    state: 'ready',
    disabled: false,
    uninstalled: false,
    kettuServer: { runs: true },
    capabilities: { mcpHttp: true },
  } as unknown as AgentStatus
}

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

interface TrackedHandoffEntry {
  sessionId: string
  entryId: string
  botId: string
  status: 'sent' | 'completed' | 'failed'
  summary: string | null
  endedAt?: number
}

function createFakeBridge(prefix: string) {
  let seq = 1
  const mainSessions = new Map<string, { botId: string; nonEmpty: boolean }>()
  const workStates = new Map<string, BotWorkSessionState>()
  const runningSessions = new Set<string>()
  const repliesBySession = new Map<string, string | null>()
  const botRefs = new Map<string, { botId: string; role: 'work'; requestId: string }>()
  const reports: Array<{ sessionId: string; text: string; from: FromSession }> = []
  const shownReports: Array<{ sessionId: string; text: string; from: FromSession }> = []
  const handoffEntries: TrackedHandoffEntry[] = []
  const createdWork: Array<{ sessionId: string; title: string; prompt: string }> = []
  const stopped: string[] = []

  const bridge: BotSessionBridge = {
    createMainSession: vi.fn(async ({ bot }) => {
      const sessionId = `${prefix}-main-${seq++}`
      mainSessions.set(sessionId, { botId: bot.id, nonEmpty: false })
      return { sessionId }
    }),
    createWorkSession: vi.fn(async (params) => {
      const sessionId = `${prefix}-work-${seq++}`
      runningSessions.add(sessionId)
      workStates.set(sessionId, {
        status: 'running',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: null,
        workPending: false,
      })
      botRefs.set(sessionId, {
        botId: params.bot.botId,
        role: 'work',
        requestId: params.bot.requestId ?? '',
      })
      createdWork.push({ sessionId, title: params.title, prompt: params.prompt })
      return { sessionId, branch: null }
    }),
    sendMessage: vi.fn(async (sessionId) => {
      const main = mainSessions.get(sessionId)
      if (main) main.nonEmpty = true
    }),
    sendFromTool: vi.fn(async () => ({ delivered: 'sent' as const })),
    deliverReport: vi.fn(async (sessionId, text, from) => {
      reports.push({ sessionId, text, from })
      return true
    }),
    showReport: vi.fn(async (sessionId, text, from) => {
      shownReports.push({ sessionId, text, from })
    }),
    readLatestReply: vi.fn(async (sessionId) =>
      repliesBySession.has(sessionId) ? repliesBySession.get(sessionId)! : null,
    ),
    archiveSession: vi.fn(async (sessionId) => {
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
    botRefOf: vi.fn((sessionId) => {
      const ref = botRefs.get(sessionId)
      if (!ref) return null
      return {
        ...ref,
        homeHostId: null,
        botName: 'Bot',
        botHandle: 'bot',
        sourceKind: 'handoff' as const,
      }
    }),
    hasActiveMainSession: vi.fn((sessionId, botId) => mainSessions.get(sessionId)?.botId === botId),
    isBotMainNonEmpty: vi.fn((sessionId) => mainSessions.get(sessionId)?.nonEmpty ?? false),
    countBotWorkSessions: vi.fn(() => 0),
    countBotMainSessions: vi.fn(() => 1),
    countWorkingSessions: vi.fn(() => runningSessions.size),
    starterRank: vi.fn(() => 4 as const),
    sessionTitle: vi.fn(() => `${prefix} Session`),
    upsertReceiptJob: vi.fn(() => {}),
    upsertRequestCard: vi.fn(async () => {}),
    addHandoffEntry: vi.fn((sessionId, entry) => {
      const entryId = `${prefix}-ho-entry-${seq++}`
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
      if (changes.status !== undefined) target.status = changes.status
      if (changes.summary !== undefined) target.summary = changes.summary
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
    reports,
    shownReports,
    handoffEntries,
    createdWork,
    stopped,
  }
}

describe('Cross-host Bot handoff lifecycle, restart reconciliation, and cancel/retry isolation (#13215, #13178, #13179)', () => {
  let tmpA: string
  let tmpB: string
  let clock: number
  let fakeA: ReturnType<typeof createFakeBridge>
  let fakeB: ReturnType<typeof createFakeBridge>
  let eventsB: HostEvent[]
  let currentMgrB: BotManager
  /** Host A's result reads, and what settles each handoff: a started job is read once in the background. */
  let reads: Promise<void>[]
  let settles: Map<string, Promise<void>>
  const managers: BotManager[] = []

  function makeManagerB(): BotManager {
    const mgr = new BotManager({
      userDataPath: tmpB,
      platform: 'darwin',
      hostId: () => 'host-b',
      hostName: () => 'Host B',
      settings: () => makeHostSettings(),
      projects: () => [],
      agents: () => [fakeAgent('claude-code', 'Claude Code')],
      sessions: fakeB.bridge,
      emit: (event) => eventsB.push(event),
      log: () => {},
      now: () => clock,
      reportDebounceMs: 10,
    })
    managers.push(mgr)
    return mgr
  }

  function makeManagerA(
    getTargetB: () => BotManager,
    onRemoteEventsNeeded?: (needed: boolean) => void,
  ): BotManager {
    const remote = async (call: BotRemoteCall): Promise<BotRemoteAnswer> => {
      const targetB = getTargetB()
      if (call.kind === 'list_remote_bots') {
        const list = await targetB.list()
        return {
          ok: true,
          data: [
            {
              hostId: 'host-b',
              hostName: 'Host B',
              platform: 'darwin',
              online: true,
              bots: list.bots,
            } satisfies RemoteHostBots,
          ],
        }
      }
      if (call.kind === 'agent_handoff' && call.hostId === 'host-b') {
        return { ok: true, data: await targetB.acceptRemoteAgentHandoff(call.payload) }
      }
      if (call.kind === 'read_remote_handoff' && call.hostId === 'host-b') {
        return { ok: true, data: await targetB.readRemoteAgentHandoffResult(call.handoffId) }
      }
      if (call.kind === 'agent_handoff_follow_up' && call.hostId === 'host-b') {
        return { ok: true, data: await targetB.followUpRemoteAgentHandoff(call.payload) }
      }
      return { ok: true, data: [] }
    }

    const mgr = new BotManager({
      userDataPath: tmpA,
      platform: 'darwin',
      hostId: () => 'host-a',
      hostName: () => 'Host A',
      settings: () => makeHostSettings(),
      projects: () => [{ path: '/Users/dev/app', name: 'app', missing: false, lastOpenedAt: 0 }],
      agents: () => [fakeAgent('claude-code', 'Claude Code')],
      sessions: fakeA.bridge,
      remote,
      onRemoteEventsNeeded,
      emit: () => {},
      log: () => {},
      now: () => clock,
      reportDebounceMs: 10,
    })
    const handoffs = mgr.remoteHandoffs as unknown as Record<
      'readResult' | 'settleOutbound',
      (record: { id: string }, ...rest: unknown[]) => Promise<void>
    >
    const readResult = handoffs.readResult.bind(handoffs)
    const settleOutbound = handoffs.settleOutbound.bind(handoffs)
    handoffs.readResult = (record, ...rest) => {
      const read = readResult(record, ...rest)
      reads.push(read)
      return read
    }
    handoffs.settleOutbound = (record, ...rest) => {
      const settle = settleOutbound(record, ...rest)
      if (!settles.has(record.id)) settles.set(record.id, settle)
      return settle
    }
    managers.push(mgr)
    return mgr
  }

  async function loadAndRecover(manager: BotManager): Promise<void> {
    const recovery = vi.spyOn(
      manager as unknown as { runStartupRecovery(): Promise<void> },
      'runStartupRecovery',
    )
    await manager.load()
    expect(recovery).toHaveBeenCalledTimes(1)
    await recovery.mock.results[0]!.value
  }

  async function finishWorkTurn(
    manager: BotManager,
    fake: ReturnType<typeof createFakeBridge>,
    sessionId: string,
    reply: string,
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
      lastTurnReason: 'end_turn',
      workPending: false,
    }
    fake.workStates.set(sessionId, state)
    await manager.onLocalSessionUpdate({
      sessionId,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: endedAt,
      lastTurnReason: 'end_turn',
      workPending: false,
    })
    return endedAt
  }

  async function failWorkTurn(
    manager: BotManager,
    fake: ReturnType<typeof createFakeBridge>,
    sessionId: string,
    error: string,
  ): Promise<number> {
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

  async function forwardLatestSettledEvent(mgrA: BotManager): Promise<void> {
    const settled = [...eventsB]
      .reverse()
      .find(
        (event): event is Extract<HostEvent, { type: 'bot.handoffSettled' }> =>
          event.type === 'bot.handoffSettled',
      )
    expect(settled).toBeDefined()
    await mgrA.onRemoteEvent({
      kind: 'handoff_settled',
      hostId: 'host-b',
      handoffId: settled!.handoffId,
      botId: settled!.botId,
      botName: settled!.botName,
      botHandle: settled!.botHandle,
      status: settled!.status,
      summary: settled!.summary,
      endedAt: settled!.endedAt,
      ...(settled!.files ? { files: settled!.files } : {}),
    })
    // On a slow machine the background read can settle the job first; the event then does nothing.
    await settles.get(settled!.handoffId)
  }

  beforeEach(async () => {
    tmpA = await mkdtemp(path.join(os.tmpdir(), 'kettu-cross-lifecycle-a-'))
    tmpB = await mkdtemp(path.join(os.tmpdir(), 'kettu-cross-lifecycle-b-'))
    clock = Date.UTC(2026, 11, 29, 2, 0, 0)
    fakeA = createFakeBridge('a')
    fakeB = createFakeBridge('b')
    eventsB = []
    reads = []
    settles = new Map()
  })

  afterEach(async () => {
    for (const manager of managers.splice(0)) {
      await manager.dispose()
    }
    await Promise.all([
      rm(tmpA, { recursive: true, force: true }),
      rm(tmpB, { recursive: true, force: true }),
    ])
  })

  describe('#13215: Bot main-session cross-host child handoff transitions to awaiting_summary and queues summary', () => {
    it('transitions waiting_requests parent handoff to awaiting_summary, queues summary turn, and settles root handoff', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botA = await mgrA.create({
        name: 'Coordinator A',
        handle: 'coord-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })

      // 1. User hands off to Bot A's main chat (H1).
      const h1 = await mgrA.handoff({
        byUser: true,
        botId: botA.id,
        sessionId: 'user-root-13215',
        text: 'Collect remote diagnostics from Host B',
        title: 'Remote diagnostics',
      })
      const mainA = h1.botSessionId!

      // 2. During Bot A's initial main turn, Bot A hands off cross-host to Worker B on Host B.
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: mainA,
        text: 'Inspect Host B health metrics',
        title: 'Host B health',
      })

      // 3. Bot A finishes its initial main turn -> H1 moves to waiting_requests without prematurely settling.
      fakeA.repliesBySession.set(mainA, 'Handed off diagnostics to Worker B on Host B.')
      await mgrA.onLocalSessionUpdate({
        sessionId: mainA,
        status: 'ready',
        permissionCount: 0,
      })
      expect(fakeA.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
        status: 'sent',
        summary: null,
      })
      expect(fakeA.reports.filter((r) => r.sessionId === 'user-root-13215')).toHaveLength(0)

      // 4. Worker B finishes on Host B -> settled event arrives on Host A.
      const workSessionB = fakeB.createdWork[0]!.sessionId
      await finishWorkTurn(currentMgrB, fakeB, workSessionB, 'Host B CPU 18%, memory 42%, healthy.')
      await forwardLatestSettledEvent(mgrA)

      // Verify H1 transitioned to awaiting_summary on disk, mainA received the report, and root waits for summary.
      const ledgerAfterChild = JSON.parse(
        await readFile(path.join(tmpA, 'state', 'bots-handoffs.json'), 'utf8'),
      ) as { handoffs: Array<{ id: string; phase: string; childHandoffs?: unknown[] }> }
      expect(ledgerAfterChild.handoffs).toHaveLength(1)
      expect(ledgerAfterChild.handoffs[0]!.phase).toBe('awaiting_summary')
      expect(ledgerAfterChild.handoffs[0]!.childHandoffs).toHaveLength(1)
      expect(fakeA.reports.filter((r) => r.sessionId === mainA)).toHaveLength(1)
      expect(fakeA.reports.filter((r) => r.sessionId === 'user-root-13215')).toHaveLength(0)

      // 5. Bot A completes its woken summary turn -> H1 completes and delivers final summary to user.
      fakeA.repliesBySession.set(
        mainA,
        'Diagnostics complete: Host B is healthy (CPU 18%, memory 42%).',
      )
      await mgrA.onLocalSessionUpdate({
        sessionId: mainA,
        status: 'ready',
        permissionCount: 0,
      })
      expect(fakeA.handoffEntries.find((e) => e.entryId === h1.entryId)).toMatchObject({
        status: 'completed',
        summary: 'Diagnostics complete: Host B is healthy (CPU 18%, memory 42%).',
      })
      const rootReports = fakeA.reports.filter((r) => r.sessionId === 'user-root-13215')
      expect(rootReports).toHaveLength(1)
      expect(rootReports[0]!.from.handoff).toMatchObject({
        botId: botA.id,
        status: 'completed',
        result: 'Diagnostics complete: Host B is healthy (CPU 18%, memory 42%).',
      })
    })

    it('queues one summary when two child settlements overlap during persistence', async () => {
      currentMgrB = makeManagerB()
      const eventsNeeded = vi.fn()
      const mgrA = makeManagerA(() => currentMgrB, eventsNeeded)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])
      const botA = await mgrA.create({
        name: 'Coordinator A',
        handle: 'coord-a',
        agentId: 'claude-code',
        chatLevel: 'full',
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!
      const root = await mgrA.handoff({
        byUser: true,
        botId: botA.id,
        sessionId: 'user-overlap',
        text: 'Run two checks',
      })
      const sessionId = root.botSessionId!
      for (const text of ['Check one', 'Check two']) {
        await mgrA.remoteHandoffs.startRemoteHandoff({
          target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
          sessionId,
          text,
        })
      }
      expect(eventsNeeded).toHaveBeenLastCalledWith(true)
      fakeA.repliesBySession.set(sessionId, 'Both checks dispatched.')
      await mgrA.onLocalSessionUpdate({ sessionId, status: 'ready', permissionCount: 0 })
      await finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[0]!.sessionId, 'First passed')

      // Let the second report through while the first is waiting for the ledger write.
      const ledger = mgrA as unknown as { persistHandoffs(): Promise<void> }
      const persist = ledger.persistHandoffs.bind(ledger)
      const writing = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      vi.spyOn(ledger, 'persistHandoffs').mockImplementationOnce(async () => {
        writing.resolve()
        await resume.promise
        await persist()
      })
      const first = forwardLatestSettledEvent(mgrA)
      try {
        await writing.promise
        await finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[1]!.sessionId, 'Second passed')
        await forwardLatestSettledEvent(mgrA)
      } finally {
        resume.resolve()
        await first
      }
      const saved = JSON.parse(
        await readFile(path.join(tmpA, 'state', 'bots-handoffs.json'), 'utf8'),
      ) as { handoffs: Array<{ phase: string; childHandoffs?: unknown[] }> }
      expect(eventsNeeded).toHaveBeenLastCalledWith(false)
      expect(saved.handoffs[0]!.phase).toBe('awaiting_summary')
      expect(saved.handoffs[0]!.childHandoffs).toHaveLength(2)
      fakeA.repliesBySession.set(sessionId, 'Both checks passed.')
      await mgrA.onLocalSessionUpdate({ sessionId, status: 'ready', permissionCount: 0 })
      expect(fakeA.reports.filter((r) => r.sessionId === 'user-overlap')).toMatchObject([
        { from: { handoff: { status: 'completed', result: 'Both checks passed.' } } },
      ])
    })

    it('waits for parallel cross-host children, propagates child failure, and settles cleanly if main report delivery is dropped', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botA = await mgrA.create({
        name: 'Coordinator A',
        handle: 'coord-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      // Case A: two parallel cross-host children -> awaiting_summary only after the second settles.
      const hParallel = await mgrA.handoff({
        byUser: true,
        botId: botA.id,
        sessionId: 'user-parallel-13215',
        text: 'Run two remote checks',
        title: 'Two checks',
      })
      const mainA = hParallel.botSessionId!
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: mainA,
        text: 'Check 1',
      })
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: mainA,
        text: 'Check 2',
      })
      fakeA.repliesBySession.set(mainA, 'Dispatched both checks.')
      await mgrA.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })

      // First child completes -> parent stays waiting_requests; main turn processes it as 'other'.
      await finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[0]!.sessionId, 'Check 1 ok')
      await forwardLatestSettledEvent(mgrA)
      fakeA.repliesBySession.set(mainA, 'Got check 1; waiting on check 2.')
      await mgrA.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })
      expect(fakeA.reports.filter((r) => r.sessionId === 'user-parallel-13215')).toHaveLength(0)

      // Second child completes -> transitions to awaiting_summary -> main summarizes -> root completes.
      await finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[1]!.sessionId, 'Check 2 ok')
      await forwardLatestSettledEvent(mgrA)
      fakeA.repliesBySession.set(mainA, 'Both remote checks passed.')
      await mgrA.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })
      expect(
        fakeA.reports.find((r) => r.sessionId === 'user-parallel-13215')?.from.handoff,
      ).toMatchObject({
        status: 'completed',
        result: 'Both remote checks passed.',
      })

      // Case B: deliverReport to mainA returns false -> rolls back awaiting_summary and settles from child outcome.
      const hDropped = await mgrA.handoff({
        byUser: true,
        botId: botA.id,
        sessionId: 'user-dropped-13215',
        text: 'Fetch remote version',
        title: 'Remote version',
      })
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: mainA,
        text: 'Read version on Host B',
      })
      fakeA.repliesBySession.set(mainA, 'Delegated version check.')
      await mgrA.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })

      vi.mocked(fakeA.bridge.deliverReport!).mockImplementationOnce(async () => false)
      await finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[2]!.sessionId, 'v2.4.1')
      await forwardLatestSettledEvent(mgrA)

      expect(fakeA.shownReports.filter((r) => r.sessionId === mainA)).toHaveLength(1)
      expect(fakeA.handoffEntries.find((e) => e.entryId === hDropped.entryId)).toMatchObject({
        status: 'completed',
        summary: 'v2.4.1',
      })
      expect(
        fakeA.reports.find((r) => r.sessionId === 'user-dropped-13215')?.from.handoff,
      ).toMatchObject({
        status: 'completed',
        result: 'v2.4.1',
      })

      // Case C: failed cross-host child handoff -> awaiting_summary -> main summarizes -> root fails.
      const hFail = await mgrA.handoff({
        byUser: true,
        botId: botA.id,
        sessionId: 'user-fail-13215',
        text: 'Deploy on Host B',
        title: 'Deploy Host B',
      })
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: mainA,
        text: 'Run deploy script on Host B',
      })
      fakeA.repliesBySession.set(mainA, 'Handed deploy to Worker B.')
      await mgrA.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })

      await failWorkTurn(
        currentMgrB,
        fakeB,
        fakeB.createdWork[3]!.sessionId,
        'Deploy script exited 1',
      )
      await forwardLatestSettledEvent(mgrA)

      fakeA.repliesBySession.set(mainA, 'Deploy failed on Host B: script exited 1.')
      await mgrA.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })

      expect(fakeA.handoffEntries.find((e) => e.entryId === hFail.entryId)).toMatchObject({
        status: 'failed',
        summary: 'Deploy failed on Host B: script exited 1.',
      })
      expect(
        fakeA.reports.find((r) => r.sessionId === 'user-fail-13215')?.from.handoff,
      ).toMatchObject({
        status: 'failed',
        result: 'Deploy failed on Host B: script exited 1.',
      })
    })
  })

  it.each(['before acknowledgement', 'during registration', 'during the result read'])(
    'reports a child that finishes %s exactly once without reconnecting',
    async (timing) => {
      currentMgrB = makeManagerB()
      const eventsNeeded = vi.fn()
      const mgrA = makeManagerA(() => currentMgrB, eventsNeeded)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])
      const botA = await mgrA.create({
        name: 'Coordinator A',
        handle: 'coord-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
      })
      const bot = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
      })
      const parent = await mgrA.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Check release',
        prompt: 'Check release',
      })
      const sessionId = parent.sessionId!
      const finish = () =>
        finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[0]!.sessionId, 'Ready')
      const accept = currentMgrB.acceptRemoteAgentHandoff.bind(currentMgrB)
      const read = currentMgrB.readRemoteAgentHandoffResult.bind(currentMgrB)
      const reads = vi.spyOn(currentMgrB, 'readRemoteAgentHandoffResult')
      vi.spyOn(currentMgrB, 'acceptRemoteAgentHandoff').mockImplementationOnce(async (input) => {
        const started = await accept(input)
        if (timing === 'before acknowledgement') {
          await finish()
          await forwardLatestSettledEvent(mgrA)
        } else if (timing === 'during registration') {
          const ledger = mgrA.remoteHandoffs as unknown as { persist(): Promise<void> }
          const persist = ledger.persist.bind(ledger)
          vi.spyOn(ledger, 'persist').mockImplementationOnce(async () => {
            await persist()
            await finish()
            await forwardLatestSettledEvent(mgrA)
          })
        } else {
          reads.mockImplementationOnce(async (id) => {
            await finish()
            const result = await read(id)
            await forwardLatestSettledEvent(mgrA)
            return result
          })
        }
        return started
      })
      const receipt = await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot },
        sessionId,
        text: 'Check remote status',
      })
      await vi.waitFor(() => expect(fakeA.reports).toHaveLength(1))
      if (timing !== 'during registration') {
        expect(eventsNeeded).toHaveBeenCalledWith(true)
        expect(reads).toHaveBeenCalledWith(receipt.handoffId)
      }
      await forwardLatestSettledEvent(mgrA)
      expect(fakeA.reports).toMatchObject([
        { sessionId, from: { handoff: { status: 'completed', result: 'Ready' } } },
      ])
      expect(fakeA.handoffEntries).toMatchObject([
        { entryId: receipt.entryId, status: 'completed', summary: 'Ready' },
      ])
      expect(fakeB.createdWork).toHaveLength(1)
      expect(mgrA.remoteHandoffs.hasOpenOutboundForRequest(parent.id)).toBe(false)
      await finishWorkTurn(mgrA, fakeA, sessionId, 'Checked')
      const completed = (await mgrA.workOf(botA.id)).find((r) => r.id === parent.id)
      expect(completed?.status).toBe('delivered')
    },
  )

  describe('#13178: Cross-host reconnect reconciliation preserves completed results after target host restarts', () => {
    it('recovers a caller restart while the receipt is in flight without another online event', async () => {
      currentMgrB = makeManagerB()
      const original = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(original), loadAndRecover(currentMgrB)])
      const bot = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
      })
      const rpc = botRemoteHandoffRpcHandlers(currentMgrB, new Sends(null))
      let sent!: RemoteAgentHandoffParams
      const remote = original['deps'].remote!
      original['deps'].remote = async (call) => {
        if (call.kind !== 'agent_handoff') return remote(call)
        sent = call.payload
        const data = await rpc['bots.agentHandoff'](sent)
        await original.dispose()
        return { ok: true, data }
      }
      await original.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot },
        sessionId: 'caller',
        text: 'Check release',
      })
      await finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[0]!.sessionId, 'Ready')
      const restarted = makeManagerA(() => currentMgrB)
      const calls = vi.fn(async (call: BotRemoteCall): Promise<BotRemoteAnswer> => {
        if (call.kind !== 'read_remote_handoff') return remote(call)
        return { ok: true, data: await rpc['bots.agentHandoffResult'](call) }
      })
      restarted['deps'].remote = calls
      await loadAndRecover(restarted)
      await vi.waitFor(() => expect(fakeA.reports).toHaveLength(1))
      expect(calls).toHaveBeenCalledWith({
        kind: 'read_remote_handoff',
        hostId: 'host-b',
        handoffId: sent.requestId,
        requestBotId: bot.id,
      })
      await forwardLatestSettledEvent(restarted)
      expect(fakeA.reports).toMatchObject([
        { sessionId: 'caller', from: { handoff: { status: 'completed', result: 'Ready' } } },
      ])
      expect(fakeB.createdWork).toHaveLength(1)
      expect(restarted.remoteHandoffs.hasActiveOutbound()).toBe(false)
    })

    it.each(['running', 'completed'])(
      'recovers a lost receipt when B restarts with the job %s and no send cache',
      async (state) => {
        currentMgrB = makeManagerB()
        const mgrA = makeManagerA(() => currentMgrB)
        await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])
        const bot = await currentMgrB.create({
          name: 'Worker B',
          handle: 'worker-b',
          agentId: 'claude-code',
        })
        let rpc = botRemoteHandoffRpcHandlers(currentMgrB, new Sends(null))
        let sent!: RemoteAgentHandoffParams
        let handoffId!: string
        let offline = true
        const remote = mgrA['deps'].remote!
        mgrA['deps'].remote = async (call) => {
          if (call.kind === 'agent_handoff') {
            sent = call.payload
            handoffId = (await rpc['bots.agentHandoff'](sent)).handoffId
            return { ok: false, code: 'offline', message: 'Lost acknowledgement' }
          }
          if (call.kind === 'read_remote_handoff') {
            if (offline) return { ok: false, code: 'offline', message: 'Disconnected' }
            return { ok: true, data: await rpc['bots.agentHandoffResult'](call) }
          }
          return remote(call)
        }
        const receipt = await mgrA.remoteHandoffs.startRemoteHandoff({
          target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot },
          sessionId: 'caller',
          text: 'Check release',
        })
        expect(receipt.awaitingReceipt).toBe(true)
        const sessionId = fakeB.createdWork[0]!.sessionId
        if (state === 'completed') await finishWorkTurn(currentMgrB, fakeB, sessionId, 'Ready')

        // B recorded the handoff before the debounced send cache reached disk.
        await currentMgrB.dispose()
        currentMgrB = makeManagerB()
        await loadAndRecover(currentMgrB)
        rpc = botRemoteHandoffRpcHandlers(currentMgrB, new Sends(null))
        offline = false
        await mgrA.onRemoteEvent({ kind: 'host_online', hostId: 'host-b', hostName: 'Renamed B' })
        expect(fakeA.bridge.updateHandoffEntry).toHaveBeenCalledWith(
          'caller',
          receipt.entryId,
          expect.objectContaining({ handoffId, botSessionId: sessionId }),
        )
        expect(fakeA.reports).toHaveLength(state === 'completed' ? 1 : 0)
        expect(await rpc['bots.agentHandoff'](sent)).toMatchObject({ handoffId })
        if (state === 'running') await finishWorkTurn(currentMgrB, fakeB, sessionId, 'Ready')
        await forwardLatestSettledEvent(mgrA)
        expect(fakeA.reports).toMatchObject([
          { sessionId: 'caller', from: { handoff: { status: 'completed', result: 'Ready' } } },
        ])
        expect(fakeB.createdWork).toHaveLength(1)
        expect(mgrA.remoteHandoffs.hasActiveOutbound()).toBe(false)
      },
    )

    it.each(['active', 'cancelled', 'archived', 'offline', 'running', 'unpaired'])(
      'retries only the result read after reconnect (%s)',
      async (state) => {
        currentMgrB = makeManagerB()
        const mgrA = makeManagerA(() => currentMgrB)
        await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])
        const botA = await mgrA.create({
          name: 'Bot A',
          handle: 'bot-a',
          agentId: 'claude-code',
          chatLevel: 'full',
          grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
        })
        const bot = await currentMgrB.create({
          name: 'Worker B',
          handle: 'worker-b',
          agentId: 'claude-code',
          chatLevel: 'full',
        })
        const parent = await mgrA.dispatch({
          botId: botA.id,
          targetHostId: null,
          projectPath: '/Users/dev/app',
          title: 'Read',
          prompt: 'Read',
        })
        const sessionId = parent.sessionId!
        await mgrA.remoteHandoffs.startRemoteHandoff({
          target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot },
          sessionId,
          text: 'Check',
        })
        await Promise.all(reads)
        await finishWorkTurn(mgrA, fakeA, sessionId, 'Waiting')
        await finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[0]!.sessionId, 'Completed')
        if (state === 'archived') {
          const stop = { callerSessionId: 'owner', targetHostId: null, cascade: false }
          const stopId = mgrA.beginSessionStop({ ...stop, sessionId })
          await mgrA.finishSessionStop({ ...stop, stopId, sessionIds: [sessionId] })
          const work = fakeA.workStates.get(sessionId)
          if (!work) throw new Error('Missing parent work session')
          fakeA.workStates.set(sessionId, { ...work, archivedAt: ++clock })
          expect((await mgrA.archiveRequest(parent.id)).status).toBe('paused')
        }
        const remote = mgrA['deps'].remote!
        let retried = 0
        mgrA['deps'].remote = async (call) => {
          if (call.kind === 'read_remote_handoff' && ++retried === 1) {
            if (state === 'running') return { ok: true, data: { found: true, status: 'running' } }
            if (state === 'offline' || state === 'unpaired') {
              return {
                ok: false,
                code: 'offline',
                message: 'Disconnected',
                ...(state === 'unpaired' ? { unpaired: true as const } : {}),
              }
            }
            return { ok: false, code: 'timeout', message: 'Bridge timed out' }
          }
          return remote(call)
        }
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          await mgrA.onRemoteEvent({ kind: 'host_online', hostId: 'host-b', hostName: 'Host B' })
          expect(retried).toBe(1)
          if (state === 'cancelled') await mgrA.cancelRequest(parent.id)
          await vi.advanceTimersByTimeAsync(120_000)
          // yuyu: An archived pause still needs its result read, but must never wake.
          expect(retried).toBe(state === 'cancelled' || state === 'unpaired' ? 1 : 2)
        } finally {
          vi.useRealTimers()
        }
        const reports = () => fakeA.reports.filter((report) => report.sessionId === sessionId)
        const receives = state !== 'cancelled' && state !== 'archived'
        if (receives) await vi.waitFor(() => expect(reports()).toHaveLength(1))
        if (state === 'archived') {
          await vi.waitFor(() => {
            expect(mgrA.hasUnfinishedRequestForWorkSession(sessionId)).toBe(false)
          })
        }
        await forwardLatestSettledEvent(mgrA)
        expect(reports()).toHaveLength(receives ? 1 : 0)
        if (state === 'unpaired') expect(reports()[0]?.from.handoff?.status).toBe('failed')
        expect(fakeB.createdWork).toHaveLength(1)
        expect(mgrA.remoteHandoffs.hasOpenOutboundForRequest(parent.id)).toBe(false)
      },
    )

    it('recovers completed summary and files after Host B restarts and keeps follow-up conflict error', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      const started = await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: 'user-restart-13178',
        text: 'Generate build artifact summary',
        title: 'Build summary',
      })
      expect(started.botSessionId).toBeTruthy()
      const workSessionB = fakeB.createdWork[0]!.sessionId

      // Save an output file into the receiving handoff's files directory before completion.
      const diskB = JSON.parse(
        await readFile(path.join(tmpB, 'state', 'bots-handoffs.json'), 'utf8'),
      ) as { handoffs: Array<{ id: string }> }
      const handoffId = diskB.handoffs[0]!.id
      const filesDir = path.join(tmpB, 'bots', botB.id, 'workspace', 'notes', 'handoffs', handoffId)
      const expectedFilePath = `notes/handoffs/${handoffId}/report.txt`
      await mkdir(filesDir, { recursive: true })
      await writeFile(path.join(filesDir, 'report.txt'), 'release-ok\n', 'utf8')

      // Host B finishes while Host A is offline (do NOT forward bot.handoffSettled).
      await finishWorkTurn(
        currentMgrB,
        fakeB,
        workSessionB,
        'Build succeeded cleanly with zero warnings.',
      )

      // Host B restarts completely with a fresh BotManager reading the same userDataPath.
      await currentMgrB.dispose()
      currentMgrB = makeManagerB()
      await loadAndRecover(currentMgrB)

      // Direct inbound read after Host B restart returns the persisted completed result & files.
      const polled = await currentMgrB.readRemoteAgentHandoffResult(handoffId)
      expect(polled).toMatchObject({
        found: true,
        status: 'completed',
        summary: 'Build succeeded cleanly with zero warnings.',
        files: [{ name: 'report.txt', path: expectedFilePath, bytes: 11 }],
      })

      // Follow-up after Host B restart must still report conflict, not not_found.
      await expect(
        currentMgrB.followUpRemoteAgentHandoff({
          handoffId,
          sourceSessionId: 'user-restart-13178',
          text: 'One more check',
        }),
      ).rejects.toMatchObject({
        code: 'conflict',
        message: expect.stringMatching(/already sent this job's answer back/i),
      })

      // Host A reconnects -> host_online reconciles outbound and delivers completed summary + files.
      await mgrA.onRemoteEvent({ kind: 'host_online', hostId: 'host-b', hostName: 'Host B' })

      expect(fakeA.handoffEntries.find((e) => e.entryId === started.entryId)).toMatchObject({
        status: 'completed',
        summary: 'Build succeeded cleanly with zero warnings.',
      })
      const reports = fakeA.reports.filter((r) => r.sessionId === 'user-restart-13178')
      expect(reports).toHaveLength(1)
      expect(reports[0]!.text).toContain('Build succeeded cleanly with zero warnings.')
      expect(reports[0]!.text).toContain('report.txt')
      expect(reports[0]!.from.handoff).toMatchObject({
        status: 'completed',
        result: 'Build succeeded cleanly with zero warnings.',
        files: [{ name: 'report.txt', path: expectedFilePath, bytes: 11 }],
      })
    })

    it('falls back to persisted handoffHistory when settledInbound is absent, and reconciles main-chat parents across Host B restart', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botA = await mgrA.create({
        name: 'Coordinator A',
        handle: 'coord-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      // Combined #13178 + #13215: Bot A main chat hands off to Host B, Host B completes & restarts,
      // and settledInbound is cleared on disk to also prove handoffHistory fallback avoids false failure.
      const h1 = await mgrA.handoff({
        byUser: true,
        botId: botA.id,
        sessionId: 'user-combo-13178-13215',
        text: 'Verify Host B migration',
        title: 'Verify migration',
      })
      const mainA = h1.botSessionId!
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: mainA,
        text: 'Run migration verification on Host B',
      })
      fakeA.repliesBySession.set(mainA, 'Handed off migration check to Host B.')
      await mgrA.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })

      const diskB = JSON.parse(
        await readFile(path.join(tmpB, 'state', 'bots-handoffs.json'), 'utf8'),
      ) as { handoffs: Array<{ id: string }> }
      const handoffId = diskB.handoffs[0]!.id
      await finishWorkTurn(currentMgrB, fakeB, fakeB.createdWork[0]!.sessionId, 'Migration passed.')

      await currentMgrB.dispose()
      // Simulate upgrading from an older Host B that did not persist settledInbound yet.
      const remoteFile = path.join(tmpB, 'state', 'bots-remote-handoffs.json')
      await rm(remoteFile, { force: true })
      currentMgrB = makeManagerB()
      await loadAndRecover(currentMgrB)

      expect(await currentMgrB.readRemoteAgentHandoffResult(handoffId)).toMatchObject({
        found: true,
        status: 'completed',
      })
      // A damaged remote ledger must not hide the separately saved completed handoff.
      await currentMgrB.dispose()
      await writeFile(remoteFile, '{')
      currentMgrB = makeManagerB()
      await loadAndRecover(currentMgrB)
      expect(await currentMgrB.readRemoteAgentHandoffResult(handoffId)).toMatchObject({
        found: true,
        status: 'completed',
      })
      expect(await readFile(remoteFile, 'utf8')).toBe('{')
      await expect(
        currentMgrB.followUpRemoteAgentHandoff({
          handoffId,
          sourceSessionId: mainA,
          text: 'Late follow-up',
        }),
      ).rejects.toMatchObject({ code: 'conflict' })

      // Host A reconnects -> completes child -> wakes mainA for awaiting_summary -> root completes.
      await mgrA.onRemoteEvent({ kind: 'host_online', hostId: 'host-b', hostName: 'Host B' })
      fakeA.repliesBySession.set(mainA, 'Host B migration verified successfully.')
      await mgrA.onLocalSessionUpdate({ sessionId: mainA, status: 'ready', permissionCount: 0 })

      expect(
        fakeA.reports.find((r) => r.sessionId === 'user-combo-13178-13215')?.from.handoff,
      ).toMatchObject({
        status: 'completed',
        result: 'Host B migration verified successfully.',
      })
    })

    it('keeps mid-settlement inbound handoffs visible as running during async file reads and still fails truly unknown handoffs', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: 'user-midsettle-13178',
        text: 'Complete with slow file scan',
      })
      const diskB = JSON.parse(
        await readFile(path.join(tmpB, 'state', 'bots-handoffs.json'), 'utf8'),
      ) as { handoffs: Array<{ id: string }> }
      const handoffId = diskB.handoffs[0]!.id
      const workSessionB = fakeB.createdWork[0]!.sessionId

      // Pause Host B's settleHandoff inside storage.listHandoffFiles before noteSettledInbound runs.
      const storageB = (
        currentMgrB as unknown as {
          storage: { listHandoffFiles: (...args: unknown[]) => Promise<unknown[]> }
        }
      ).storage
      let releaseFiles!: () => void
      const filesGate = new Promise<void>((resolve) => {
        releaseFiles = resolve
      })
      let enteredFiles!: () => void
      const enteredFilesPromise = new Promise<void>((resolve) => {
        enteredFiles = resolve
      })
      const origListFiles = storageB.listHandoffFiles.bind(storageB)
      vi.spyOn(storageB, 'listHandoffFiles').mockImplementationOnce(async (...args: unknown[]) => {
        enteredFiles()
        await filesGate
        return origListFiles(...args)
      })

      const finishingB = finishWorkTurn(currentMgrB, fakeB, workSessionB, 'Mid-settlement done.')
      await enteredFilesPromise

      // Polling during the settleHandoff async gap must see running (never found: false).
      expect(await currentMgrB.readRemoteAgentHandoffResult(handoffId)).toMatchObject({
        found: true,
        status: 'running',
      })
      // Host A reconnecting during that gap must NOT prematurely fail the outbound handoff.
      await mgrA.onRemoteEvent({ kind: 'host_online', hostId: 'host-b', hostName: 'Host B' })
      expect(fakeA.reports.filter((r) => r.sessionId === 'user-midsettle-13178')).toHaveLength(0)

      releaseFiles()
      await finishingB

      // Subsequent reconnect reconciles the completed result cleanly.
      await mgrA.onRemoteEvent({ kind: 'host_online', hostId: 'host-b', hostName: 'Host B' })
      expect(
        fakeA.reports.find((r) => r.sessionId === 'user-midsettle-13178')?.from.handoff,
      ).toMatchObject({
        status: 'completed',
        result: 'Mid-settlement done.',
      })

      // Truly unknown handoff IDs still return found: false.
      expect(await currentMgrB.readRemoteAgentHandoffResult('ho-never-existed')).toEqual({
        found: false,
        status: 'failed',
      })
    })
  })

  describe('#13179: Stale cross-host child failure after cancel and retry cannot overwrite the new retry', () => {
    it('does not reattach a cancelled attempt when the remote start acknowledgement arrives late', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botA = await mgrA.create({
        name: 'Bot A',
        handle: 'bot-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      const parentReq = await mgrA.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Run release verification',
        prompt: 'Verify release',
      })
      const s1 = parentReq.sessionId!
      const accept = currentMgrB.acceptRemoteAgentHandoff.bind(currentMgrB)
      vi.spyOn(currentMgrB, 'acceptRemoteAgentHandoff').mockImplementationOnce(async (input) => {
        const result = await accept(input)
        await mgrA.cancelRequest(parentReq.id)
        await mgrA.retryPending(parentReq.id)
        return result
      })
      const receipt = await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: s1,
        text: 'Run the old check on Host B',
      })
      expect(receipt.handoffId).toBeDefined()
      expect(mgrA.remoteHandoffs.hasActiveOutbound()).toBe(false)
      expect(fakeA.handoffEntries.some((entry) => entry.entryId === receipt.entryId)).toBe(false)
      await failWorkTurn(currentMgrB, fakeB, fakeB.createdWork[0]!.sessionId, 'Old failure')
      await forwardLatestSettledEvent(mgrA)
      const retry = (await mgrA.workOf(botA.id)).find((r) => r.id === parentReq.id)!
      expect(retry.sessionId).not.toBe(s1)
      expect(retry.status).toBe('running')
      expect(fakeA.reports.some((r) => r.sessionId === retry.sessionId)).toBe(false)
    })

    it('detaches old outbound handoff on cancelRequest so late remote failure cannot overwrite retried S2 success', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botA = await mgrA.create({
        name: 'Bot A',
        handle: 'bot-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      // 1. Start parent work request p in session S1 and spawn a cross-host child handoff on Host B.
      const parentReq = await mgrA.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Run release verification',
        prompt: 'Verify release',
      })
      const s1 = parentReq.sessionId!
      const startedRemote = await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: s1,
        text: 'Run remote check on Host B',
      })
      const workSessionB = fakeB.createdWork[0]!.sessionId

      // 2. Cancel parent request p (old outbound handoff is detached and marked cancelled on S1).
      await mgrA.cancelRequest(parentReq.id)
      expect(fakeA.handoffEntries.find((e) => e.entryId === startedRemote.entryId)).toMatchObject({
        status: 'failed',
        summary: 'Parent task was cancelled.',
      })

      // 3. Immediately retry parent request p -> launches new work session S2.
      const retried = await mgrA.retryPending(parentReq.id)
      const s2 = retried.sessionId!
      expect(retried.status).toBe('running')
      expect(s2).not.toBe(s1)

      // 4. Old remote handoff fails late on Host B and emits handoff_settled(failed) to Host A.
      await failWorkTurn(currentMgrB, fakeB, workSessionB, 'Host B check failed')
      await forwardLatestSettledEvent(mgrA)

      expect(fakeA.reports.filter((r) => r.sessionId === s1)).toHaveLength(0)
      expect(fakeA.reports.filter((r) => r.sessionId === s2)).toHaveLength(0)

      // 5. S2 finishes independently with 'new success' -> parent request p MUST be delivered, not failed.
      await finishWorkTurn(mgrA, fakeA, s2, 'new success')

      const finalReq = (await mgrA.workOf(botA.id)).find((r) => r.id === parentReq.id)!
      expect(finalReq.status).toBe('delivered')
      expect(finalReq.summary).toBe('new success')
      expect(finalReq.error).toBeNull()
    })

    it('blocks an in-flight settleOutbound race when cancelRequest and retryPending run mid-settlement', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botA = await mgrA.create({
        name: 'Bot A',
        handle: 'bot-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      const parentReq = await mgrA.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Race-guarded task',
        prompt: 'Run guarded work',
      })
      const s1 = parentReq.sessionId!
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: s1,
        text: 'Remote work that fails right during cancel/retry',
      })
      await Promise.all(reads)
      const workSessionB = fakeB.createdWork[0]!.sessionId
      await failWorkTurn(currentMgrB, fakeB, workSessionB, 'Stale remote failure')

      // Hold settleOutbound mid-flight inside updateHandoffEntry while cancel + retry run.
      let releaseGate!: () => void
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve
      })
      let enteredGate!: () => void
      const entered = new Promise<void>((resolve) => {
        enteredGate = resolve
      })
      const origUpdate = vi.mocked(fakeA.bridge.updateHandoffEntry).getMockImplementation()!
      vi.mocked(fakeA.bridge.updateHandoffEntry).mockImplementationOnce(async (sid, eid, ch) => {
        origUpdate(sid, eid, ch)
        enteredGate()
        await gate
      })

      const lateSettlement = forwardLatestSettledEvent(mgrA)
      await entered

      // Cancel p and retry into S2 while old settleOutbound is mid-flight.
      await mgrA.cancelRequest(parentReq.id)
      const retried = await mgrA.retryPending(parentReq.id)
      const s2 = retried.sessionId!
      expect(s2).not.toBe(s1)

      // Release the stale in-flight settlement: generation/session guard must reject it completely.
      releaseGate()
      await lateSettlement

      expect(fakeA.reports.filter((r) => r.sessionId === s1)).toHaveLength(0)
      expect(fakeA.reports.filter((r) => r.sessionId === s2)).toHaveLength(0)

      // S2 finishes normally -> delivered cleanly with 'new success'.
      await finishWorkTurn(mgrA, fakeA, s2, 'new success')
      const finalReq = (await mgrA.workOf(botA.id)).find((r) => r.id === parentReq.id)!
      expect(finalReq.status).toBe('delivered')
      expect(finalReq.summary).toBe('new success')
      expect(finalReq.error).toBeNull()
    })

    it('isolates stale child handoffs when S1 fails without cancel and retryPending S2 starts a fresh cross-host child', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botA = await mgrA.create({
        name: 'Bot A',
        handle: 'bot-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      const parentReq = await mgrA.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Retry after S1 failure',
        prompt: 'Verify retry isolation',
      })
      const s1 = parentReq.sessionId!
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: s1,
        text: 'Old child from failed S1',
      })
      const oldWorkB = fakeB.createdWork[0]!.sessionId

      // S1 fails on its own (without cancelRequest), then user retries into S2.
      await failWorkTurn(mgrA, fakeA, s1, 'S1 crashed')
      const retried = await mgrA.retryPending(parentReq.id)
      const s2 = retried.sessionId!
      expect(s2).not.toBe(s1)

      // S2 launches its own legitimate cross-host child handoff H_new.
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: s2,
        text: 'New child from S2',
      })
      const newWorkB = fakeB.createdWork[1]!.sessionId

      // Old child from S1 fails late -> ignored completely.
      await failWorkTurn(currentMgrB, fakeB, oldWorkB, 'Old S1 child failed')
      await forwardLatestSettledEvent(mgrA)

      // S2 ends turn 1 while H_new is still running -> S2 stays running waiting for H_new.
      await finishWorkTurn(mgrA, fakeA, s2, 'Waiting for H_new on Host B.')
      expect((await mgrA.workOf(botA.id)).find((r) => r.id === parentReq.id)?.status).toBe(
        'running',
      )

      // H_new completes -> wakes S2 -> S2 completes as delivered.
      await finishWorkTurn(currentMgrB, fakeB, newWorkB, 'H_new succeeded')
      await forwardLatestSettledEvent(mgrA)
      expect(fakeA.reports.filter((r) => r.sessionId === s2)).toHaveLength(1)

      await finishWorkTurn(mgrA, fakeA, s2, 'Retry S2 succeeded using H_new.')
      const finalReq = (await mgrA.workOf(botA.id)).find((r) => r.id === parentReq.id)!
      expect(finalReq.status).toBe('delivered')
      expect(finalReq.summary).toBe('Retry S2 succeeded using H_new.')
      expect(finalReq.error).toBeNull()
    })

    it('rejects mismatched session, attempt, or runtime generation in pure parent-request matchers', () => {
      const baseReq = {
        id: 'req-1',
        status: 'running' as const,
        sessionId: 'sess-2',
        targetHostId: null,
        archivedAt: null,
        attempt: 2,
      } as Parameters<typeof matchesRequestAttempt>[1]

      // Exact match passes.
      expect(
        matchesRequestAttempt(
          {
            sourceRequestId: 'req-1',
            sourceSessionId: 'sess-2',
            sourceRequestAttempt: 2,
            sourceRequestGeneration: 3,
          },
          baseReq,
          3,
        ),
      ).toBe(true)

      // Stale sessionId rejected.
      expect(
        matchesRequestAttempt(
          {
            sourceRequestId: 'req-1',
            sourceSessionId: 'sess-1',
            sourceRequestAttempt: 2,
            sourceRequestGeneration: 3,
          },
          baseReq,
          3,
        ),
      ).toBe(false)

      // Stale attempt rejected even if sessionId matches.
      expect(
        matchesRequestAttempt(
          {
            sourceRequestId: 'req-1',
            sourceSessionId: 'sess-2',
            sourceRequestAttempt: 1,
            sourceRequestGeneration: 3,
          },
          baseReq,
          3,
        ),
      ).toBe(false)

      // Stale runtime generation rejected even on same-session rework.
      expect(
        matchesRequestAttempt(
          {
            sourceRequestId: 'req-1',
            sourceSessionId: 'sess-2',
            sourceRequestAttempt: 2,
            sourceRequestGeneration: 2,
          },
          baseReq,
          3,
        ),
      ).toBe(false)

      // resolveParentWorkRequest classifies stale attempt as stale_or_stopped (never active or none).
      const resolved = resolveParentWorkRequest(
        {
          sourceRequestId: 'req-1',
          sourceSessionId: 'sess-1',
          sourceRequestAttempt: 1,
          sourceRequestGeneration: 0,
        },
        {
          requests: new Map([['req-1', baseReq]]),
          requestGenerationOf: () => 3,
          botIdOfChat: () => null,
          findRequestBySession: () => undefined,
          isStoppingSession: () => false,
        },
      )
      expect(resolved.kind).toBe('stale_or_stopped')
    })

    it('detaches outbound remote handoffs on cascaded finishSessionStop so retried work succeeds', async () => {
      currentMgrB = makeManagerB()
      const mgrA = makeManagerA(() => currentMgrB)
      await Promise.all([loadAndRecover(mgrA), loadAndRecover(currentMgrB)])

      const botA = await mgrA.create({
        name: 'Bot A',
        handle: 'bot-a',
        agentId: 'claude-code',
        chatLevel: 'full',
        grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const botB = await currentMgrB.create({
        name: 'Worker B',
        handle: 'worker-b',
        agentId: 'claude-code',
        chatLevel: 'full',
        limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 4 },
      })
      const remoteBots = await mgrA.remoteHandoffs.listRemoteBots()
      const targetB = remoteBots[0]!.bots.find((b) => b.id === botB.id)!

      const parentReq = await mgrA.dispatch({
        botId: botA.id,
        targetHostId: null,
        projectPath: '/Users/dev/app',
        title: 'Cascaded stop retry task',
        prompt: 'Run task',
      })
      const s1 = parentReq.sessionId!
      await mgrA.remoteHandoffs.startRemoteHandoff({
        target: { hostId: 'host-b', hostName: 'Host B', platform: 'darwin', bot: targetB },
        sessionId: s1,
        text: 'Remote child before stop_session',
      })
      const workSessionB = fakeB.createdWork[0]!.sessionId

      const stopId = mgrA.beginSessionStop({
        callerSessionId: 'user-owner',
        targetHostId: null,
        sessionId: s1,
        cascade: true,
      })
      await mgrA.finishSessionStop({
        stopId,
        callerSessionId: 'user-owner',
        targetHostId: null,
        sessionIds: [s1],
        cascade: true,
      })

      const retried = await mgrA.retryPending(parentReq.id)
      const s2 = retried.sessionId!
      expect(s2).not.toBe(s1)

      await failWorkTurn(currentMgrB, fakeB, workSessionB, 'Late failure after stop_session')
      await forwardLatestSettledEvent(mgrA)

      await finishWorkTurn(mgrA, fakeA, s2, 'succeeded after cascaded stop')
      const finalReq = (await mgrA.workOf(botA.id)).find((r) => r.id === parentReq.id)!
      expect(finalReq.status).toBe('delivered')
      expect(finalReq.summary).toBe('succeeded after cascaded stop')
      expect(finalReq.error).toBeNull()
    })
  })
})
