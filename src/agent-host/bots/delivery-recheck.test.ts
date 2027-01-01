import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotRemoteAnswer, BotRemoteCall, BotRequest } from '@shared/bots'
import { botDeliveryMerged } from '@shared/bot-delivery'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { DELIVERY_CLEANUP_MAX_RETRIES } from './delivery-cleanup'
import { BotManager, type BotManagerDeps, type BotSessionBridge } from './manager'
import {
  DELIVERY_KEPT_BACKOFF_MS,
  DELIVERY_NOT_FOUND_BACKOFF_MS,
  DELIVERY_OFFLINE_BACKOFF_MS,
  DELIVERY_PROJECT_RECHECK_COOLDOWN_MS,
  DELIVERY_RESTART_STAGGER_BATCH,
  DELIVERY_SWEEP_EVERY_MS,
} from './manager-timings'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

interface InternalBotManager {
  requests: Map<string, BotRequest>
  deliveryCleanupFailures: Map<string, { failures: number; nextRetryAt: number; stopped: boolean }>
  deliveryRechecks: Map<string, boolean>
  deliveryActions: {
    sweepDeliveries(): Promise<void>
    cleanUpDelivery(
      request: BotRequest,
      options?: { recheckSiblings?: boolean; fresh?: boolean },
    ): Promise<void>
    recheckProjectDeliveries(
      projectPath: string,
      targetHostId: string | null,
      excludeRequestId?: string,
    ): Promise<void>
    rechecks: {
      snapshot(): Record<string, unknown>
    }
  }
  recheckProjectDeliveries(
    projectPath: string,
    targetHostId: string | null,
    excludeRequestId?: string,
  ): Promise<void>
}

function makeDeliveredRequest(
  overrides: Partial<BotRequest> & Pick<BotRequest, 'id' | 'botId' | 'sessionId'>,
  now: number,
): BotRequest {
  return {
    title: overrides.id,
    prompt: 'Do the work',
    source: { kind: 'main' },
    targetHostId: 'host-b',
    targetHostName: 'Host B',
    targetPlatform: 'linux',
    projectPath: '/srv/repo',
    projectName: 'repo',
    agentId: 'codex',
    model: null,
    scope: { level: 'commands', web: true },
    worktree: true,
    branch: `bot/${overrides.id}`,
    status: 'delivered',
    summary: 'done',
    error: null,
    dedupKey: null,
    createdAt: now - 10 * MINUTE,
    updatedAt: now - 5 * MINUTE,
    startedAt: now - 9 * MINUTE,
    endedAt: now - 5 * MINUTE,
    archivedAt: null,
    delivery: {
      summary: 'done',
      checks: [{ name: 'Tests', ok: true }],
      checksMs: 1_000,
      rule: 'Push and open a PR',
      steps: [
        { kind: 'push', state: 'done' },
        { kind: 'pr', state: 'done', pr: 42 },
      ],
      base: 'dev',
      added: 10,
      removed: 2,
      files: 1,
      reportedAt: now - 5 * MINUTE,
    },
    ...overrides,
  }
}

function createTestHarness(dir: string) {
  let clock = Date.UTC(2027, 0, 1, 10, 0, 0)
  const managers: BotManager[] = []
  const remoteCalls: BotRemoteCall[] = []
  let remoteHandler: (call: BotRemoteCall) => Promise<BotRemoteAnswer> | BotRemoteAnswer = () => ({
    ok: true,
    data: { result: 'kept' },
  })

  const bridge: BotSessionBridge = {
    createMainSession: async () => ({ sessionId: 'main-1' }),
    createWorkSession: async () => ({ sessionId: 'work-local-1', branch: 'bot/local' }),
    sendMessage: async () => {},
    addNotice: () => {},
    readLatestReply: async () => 'Done.',
    archiveSession: async () => {},
    stopSession: async () => {},
    deleteSession: async () => {},
    countBotWorkSessions: () => 0,
    isBotMainNonEmpty: () => false,
    hasActiveMainSession: () => true,
    isSessionRunning: () => false,
    upsertReceiptJob: () => {},
    addHandoffEntry: () => null,
    updateHandoffEntry: () => {},
    worktreeState: () => 'active',
    removeBotWorktree: async () => 'kept',
  }

  const makeManager = (overrides: Partial<BotManagerDeps> = {}) => {
    const manager = new BotManager({
      userDataPath: dir,
      platform: 'darwin',
      homeDir: dir,
      hostName: () => 'Host A',
      settings: () => ({
        ...DEFAULT_SETTINGS,
        autoArchiveFinishedBotWork: false,
        bots: { maxConcurrent: 6 },
      }),
      projects: () => [],
      agents: () => [],
      sessions: bridge,
      emit: () => {},
      log: () => {},
      now: () => clock,
      finishedWorkDelayMs: DAY,
      remote: async (call) => {
        remoteCalls.push(call)
        return await remoteHandler(call)
      },
      ...overrides,
    } as BotManagerDeps)
    managers.push(manager)
    return manager
  }

  return {
    now: () => clock,
    advance: (ms: number) => {
      clock += ms
    },
    remoteCalls,
    setRemoteHandler: (fn: typeof remoteHandler) => {
      remoteHandler = fn
    },
    makeManager,
    internal: (manager: BotManager) => manager as unknown as InternalBotManager,
    disposeAll: async () => {
      for (const m of managers.splice(0)) await m.dispose()
    },
  }
}

describe('Bot delivery recheck backoff, coalescing, and restart staggering', () => {
  let tmpDir: string
  let h: ReturnType<typeof createTestHarness>

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-delivery-recheck-'))
    h = createTestHarness(tmpDir)
  })

  afterEach(async () => {
    await h.disposeAll()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('drops remote work_delivery calls for 60 unsettled deliveries across 2 hosts and 20 turn finishes in 1 hour to 60', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Coord', handle: 'coord', agentId: 'codex' })
    const internal = h.internal(manager)

    // 60 delivered uncleaned items split across 2 remote hosts (45 on host-b, 15 on host-c).
    for (let i = 0; i < 60; i++) {
      const hostId = i < 45 ? 'host-b' : 'host-c'
      const projectPath = hostId === 'host-b' ? '/srv/repo-b' : '/srv/repo-c'
      const req = makeDeliveredRequest(
        {
          id: `req-${i}`,
          botId: bot.id,
          sessionId: `sess-${i}`,
          targetHostId: hostId,
          projectPath,
        },
        h.now(),
      )
      internal.requests.set(req.id, req)
      // Each item had its initial check when it finished before the hour started.
      await internal.deliveryActions.cleanUpDelivery(req, { recheckSiblings: false })
    }
    expect(h.remoteCalls.filter((c) => c.kind === 'work_delivery')).toHaveLength(60)
    h.remoteCalls.length = 0

    // Over 1 hour, 20 rounds finish (every 3 minutes: 18 on host-b, 2 on host-c) alongside 4 sweeps.
    // Without backoff/coalescing: 18 * 45 + 2 * 15 + 4 * 60 = 1,080 remote calls.
    for (let round = 1; round <= 20; round++) {
      h.advance(3 * MINUTE)
      const hostId = round <= 18 ? 'host-b' : 'host-c'
      const projectPath = hostId === 'host-b' ? '/srv/repo-b' : '/srv/repo-c'
      await internal.recheckProjectDeliveries(projectPath, hostId, `finished-${round}`)
      if (round % 5 === 0) {
        await internal.deliveryActions.sweepDeliveries()
      }
    }

    const workDeliveryCalls = h.remoteCalls.filter((c) => c.kind === 'work_delivery')
    // Each of the 60 items becomes due once at +15m, then backs off for 1h (past the 60m window).
    expect(workDeliveryCalls).toHaveLength(60)
    expect(workDeliveryCalls.filter((c) => c.hostId === 'host-b')).toHaveLength(45)
    expect(workDeliveryCalls.filter((c) => c.hostId === 'host-c')).toHaveLength(15)
  })

  it('backs off kept deliveries 15m -> 1h -> 4h -> 24h, detects external merge within 15m or 24h, and immediately on fresh/card actions', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'MergeBot', handle: 'mergebot', agentId: 'codex' })
    const internal = h.internal(manager)

    // 1. Freshly delivered work merged elsewhere is found within 15 minutes (1st backoff step).
    const fast = makeDeliveredRequest(
      { id: 'req-fast', botId: bot.id, sessionId: 'sess-fast' },
      h.now(),
    )
    internal.requests.set(fast.id, fast)
    let fastMerged = false
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery' && call.op === 'clean' && call.sessionId === 'sess-fast') {
        return { ok: true, data: { result: fastMerged ? 'removed' : 'kept' } }
      }
      return { ok: true, data: { result: 'kept' } }
    })

    const cleanCalls = () =>
      h.remoteCalls.filter((c) => c.kind === 'work_delivery' && c.op === 'clean')

    await internal.deliveryActions.cleanUpDelivery(fast, { recheckSiblings: false })
    expect(cleanCalls()).toHaveLength(1)

    fastMerged = true
    h.advance(15 * MINUTE - 1)
    await internal.deliveryActions.sweepDeliveries()
    expect(cleanCalls()).toHaveLength(1)
    expect(fast.delivery?.cleanedAt).toBeUndefined()

    h.advance(1)
    await internal.deliveryActions.sweepDeliveries()
    expect(cleanCalls()).toHaveLength(2)
    expect(fast.delivery?.cleanedAt).toBe(h.now())
    expect(botDeliveryMerged(fast.delivery)).toBe(true)

    // 2. Unchanged delivery walks 15m -> 1h -> 4h -> 24h and detects merge at most 24h later.
    h.remoteCalls.length = 0
    const slow = makeDeliveredRequest(
      { id: 'req-slow', botId: bot.id, sessionId: 'sess-slow' },
      h.now(),
    )
    internal.requests.set(slow.id, slow)
    let slowMerged = false
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery' && call.op === 'clean' && call.sessionId === 'sess-slow') {
        return { ok: true, data: { result: slowMerged ? 'removed' : 'kept' } }
      }
      return { ok: true, data: { result: 'kept' } }
    })

    await internal.deliveryActions.cleanUpDelivery(slow, { recheckSiblings: false })
    expect(cleanCalls()).toHaveLength(1)

    for (const [index, waitMs] of DELIVERY_KEPT_BACKOFF_MS.slice(0, 3).entries()) {
      h.advance(waitMs - 1)
      await internal.deliveryActions.sweepDeliveries()
      expect(cleanCalls()).toHaveLength(index + 1)
      h.advance(1)
      await internal.deliveryActions.sweepDeliveries()
      expect(cleanCalls()).toHaveLength(index + 2)
    }
    // Now on 4th kept -> 24h backoff.
    slowMerged = true
    h.advance(24 * HOUR - 1)
    await internal.deliveryActions.sweepDeliveries()
    expect(cleanCalls()).toHaveLength(4)
    expect(slow.delivery?.cleanedAt).toBeUndefined()

    h.advance(1)
    await internal.deliveryActions.sweepDeliveries()
    expect(cleanCalls()).toHaveLength(5)
    expect(slow.delivery?.cleanedAt).toBe(h.now())

    // 3. Even when backed off to 24h, opening/refreshing the card (`recheckDelivery`) or clicking
    // Merge (`deliveryAction(..., 'merge')`) checks immediately with `fresh: true`.
    for (const mode of ['recheckDelivery', 'mergeAction'] as const) {
      h.remoteCalls.length = 0
      const req = makeDeliveredRequest(
        {
          id: `req-${mode}`,
          botId: bot.id,
          sessionId: `sess-${mode}`,
          delivery: {
            summary: 'ready',
            checks: [{ name: 'Tests', ok: true }],
            checksMs: 500,
            rule: null,
            steps: [],
            base: 'dev',
            added: 5,
            removed: 1,
            files: 1,
            reportedAt: h.now(),
          },
        },
        h.now(),
      )
      internal.requests.set(req.id, req)
      let merged = false
      h.setRemoteHandler((call) => {
        if (call.kind === 'work_delivery' && call.op === 'clean') {
          const fresh = 'fresh' in call && call.fresh === true
          return { ok: true, data: { result: merged && fresh ? 'removed' : 'kept' } }
        }
        return { ok: true, data: {} }
      })
      // Walk to 24h backoff.
      await internal.deliveryActions.cleanUpDelivery(req, { recheckSiblings: false })
      for (const waitMs of DELIVERY_KEPT_BACKOFF_MS.slice(0, 3)) {
        h.advance(waitMs)
        await internal.deliveryActions.sweepDeliveries()
      }
      expect(
        h.remoteCalls.filter((c) => c.kind === 'work_delivery' && c.op === 'clean'),
      ).toHaveLength(4)

      // 1 minute into the 24h backoff, merge elsewhere and trigger immediate check.
      merged = true
      h.advance(MINUTE)
      h.remoteCalls.length = 0
      if (mode === 'recheckDelivery') {
        await manager.recheckDelivery(req.id)
      } else {
        await manager.deliveryAction(req.id, 'merge')
      }
      const cleans = h.remoteCalls.filter((c) => c.kind === 'work_delivery' && c.op === 'clean')
      expect(cleans).toHaveLength(1)
      expect(cleans[0]).toMatchObject({ op: 'clean', why: 'merged', fresh: true })
      expect(req.delivery?.cleanedAt).toBe(h.now())
    }
  })

  it('resets backoff to the shortest interval when delivery state changes', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'ResetBot', handle: 'resetbot', agentId: 'codex' })
    const internal = h.internal(manager)
    const req = makeDeliveredRequest(
      { id: 'req-change', botId: bot.id, sessionId: 'sess-change' },
      h.now(),
    )
    internal.requests.set(req.id, req)

    // Reach 4h backoff (kept #1 -> 15m, #2 -> 1h, #3 -> 4h).
    await internal.deliveryActions.cleanUpDelivery(req, { recheckSiblings: false })
    h.advance(15 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    h.advance(HOUR)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.remoteCalls).toHaveLength(3)

    // Update PR status on the delivery card -> state changed -> checks immediately and restarts at 15m.
    req.delivery = {
      ...req.delivery!,
      steps: [
        { kind: 'push', state: 'done' },
        { kind: 'pr', state: 'done', pr: 99 },
      ],
    }
    h.advance(MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.remoteCalls).toHaveLength(4)

    // Next wait is back to 15m, not 24h.
    h.advance(15 * MINUTE - 1)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.remoteCalls).toHaveLength(4)
    h.advance(1)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.remoteCalls).toHaveLength(5)
  })

  it('keeps separate non-interfering backoff tracks for kept, error, offline, and not_found', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'TracksBot', handle: 'tracksbot', agentId: 'codex' })
    const internal = h.internal(manager)

    // 1. Four independent requests follow their own schedules without affecting each other.
    const responses = new Map<string, BotRemoteAnswer>([
      ['sess-kept', { ok: true, data: { result: 'kept' } }],
      ['sess-error', { ok: false, code: 'failed', message: 'git status: timed out' }],
      ['sess-offline', { ok: false, code: 'offline', message: 'Host host-b is offline.' }],
      ['sess-missing', { ok: false, code: 'not_found', message: 'Session not found.' }],
    ])
    const counts = new Map<string, number>()
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery') {
        counts.set(call.sessionId, (counts.get(call.sessionId) ?? 0) + 1)
        return responses.get(call.sessionId) ?? { ok: true, data: { result: 'kept' } }
      }
      return { ok: true, data: {} }
    })

    for (const key of ['kept', 'error', 'offline', 'missing']) {
      internal.requests.set(
        `req-${key}`,
        makeDeliveredRequest(
          { id: `req-${key}`, botId: bot.id, sessionId: `sess-${key}` },
          h.now(),
        ),
      )
    }

    await internal.deliveryActions.sweepDeliveries()
    expect(Object.fromEntries(counts)).toEqual({
      'sess-kept': 1,
      'sess-error': 1,
      'sess-offline': 1,
      'sess-missing': 1,
    })

    // +5m: only offline (5m) is due.
    h.advance(DELIVERY_OFFLINE_BACKOFF_MS[0])
    await internal.deliveryActions.sweepDeliveries()
    expect(Object.fromEntries(counts)).toEqual({
      'sess-kept': 1,
      'sess-error': 1,
      'sess-offline': 2,
      'sess-missing': 1,
    })

    // +10m (15m total): kept (15m) is due; offline (next at 5m+15m=20m), error (30m), not_found (60m) are not.
    h.advance(10 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(Object.fromEntries(counts)).toEqual({
      'sess-kept': 2,
      'sess-error': 1,
      'sess-offline': 2,
      'sess-missing': 1,
    })

    // +15m (30m total): offline (20m) and error (30m) are due; kept (15m+60m=75m) and not_found (60m) are not.
    h.advance(15 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(Object.fromEntries(counts)).toEqual({
      'sess-kept': 2,
      'sess-error': 2,
      'sess-offline': 3,
      'sess-missing': 1,
    })

    // +30m (60m total): not_found (60m) is due; kept (75m), error (30m+60m=90m), offline (30m+60m=90m) are not.
    h.advance(30 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(Object.fromEntries(counts)).toEqual({
      'sess-kept': 2,
      'sess-error': 2,
      'sess-offline': 3,
      'sess-missing': 2,
    })

    // Offline never permanently stops after DELIVERY_CLEANUP_MAX_RETRIES, unlike error.
    for (let i = 0; i < DELIVERY_CLEANUP_MAX_RETRIES + 3; i++) {
      h.advance(24 * HOUR)
      await internal.deliveryActions.sweepDeliveries()
    }
    expect(counts.get('sess-error')).toBe(DELIVERY_CLEANUP_MAX_RETRIES)
    expect(counts.get('sess-offline')!).toBeGreaterThan(DELIVERY_CLEANUP_MAX_RETRIES + 2)

    // 2. On a single request, offline/error/not_found transitions do not corrupt kept's step count.
    internal.requests.clear()
    const mixed = makeDeliveredRequest(
      { id: 'req-mixed', botId: bot.id, sessionId: 'sess-mixed' },
      h.now(),
    )
    internal.requests.set(mixed.id, mixed)
    let nextAnswer: BotRemoteAnswer = { ok: true, data: { result: 'kept' } }
    let mixedCalls = 0
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery' && call.sessionId === 'sess-mixed') {
        mixedCalls += 1
        return nextAnswer
      }
      return { ok: true, data: { result: 'kept' } }
    })

    // kept #1 -> 15m.
    await internal.deliveryActions.sweepDeliveries()
    expect(mixedCalls).toBe(1)

    // At +15m: peer is offline -> offline #1 (5m), kept stays at count 1.
    nextAnswer = { ok: false, code: 'offline', message: 'offline' }
    h.advance(15 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(mixedCalls).toBe(2)

    // At +5m: transient error -> error #1 (30m), kept stays at count 1.
    nextAnswer = { ok: false, code: 'failed', message: 'git status: timed out' }
    h.advance(DELIVERY_OFFLINE_BACKOFF_MS[0])
    await internal.deliveryActions.sweepDeliveries()
    expect(mixedCalls).toBe(3)

    // At +30m: peer returns kept -> error clears, kept advances from 1 -> 2 (1h, NOT 4h or 15m).
    nextAnswer = { ok: true, data: { result: 'kept' } }
    h.advance(30 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(mixedCalls).toBe(4)

    h.advance(HOUR - 1)
    await internal.deliveryActions.sweepDeliveries()
    expect(mixedCalls).toBe(4)
    h.advance(1)
    nextAnswer = { ok: false, code: 'not_found', message: 'missing' }
    await internal.deliveryActions.sweepDeliveries()
    expect(mixedCalls).toBe(5)

    // not_found #1 waits 1h on its own track.
    h.advance(DELIVERY_NOT_FOUND_BACKOFF_MS[0] - 1)
    await internal.deliveryActions.sweepDeliveries()
    expect(mixedCalls).toBe(5)
    h.advance(1)
    await internal.deliveryActions.sweepDeliveries()
    expect(mixedCalls).toBe(6)
  })

  it('coalesces concurrent project rechecks and enforces per-(host, project) cooldown without blocking other projects or hosts', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Coalesce', handle: 'coalesce', agentId: 'codex' })
    const internal = h.internal(manager)

    const reqA = makeDeliveredRequest(
      {
        id: 'req-a',
        botId: bot.id,
        sessionId: 'sess-a',
        targetHostId: 'host-b',
        projectPath: '/srv/repo-1',
      },
      h.now(),
    )
    const reqB = makeDeliveredRequest(
      {
        id: 'req-b',
        botId: bot.id,
        sessionId: 'sess-b',
        targetHostId: 'host-b',
        projectPath: '/srv/repo-1',
      },
      h.now(),
    )
    const reqOtherHost = makeDeliveredRequest(
      {
        id: 'req-c',
        botId: bot.id,
        sessionId: 'sess-c',
        targetHostId: 'host-c',
        projectPath: '/srv/repo-1',
      },
      h.now(),
    )
    internal.requests.set(reqA.id, reqA)
    internal.requests.set(reqB.id, reqB)
    internal.requests.set(reqOtherHost.id, reqOtherHost)

    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const seen: string[] = []
    h.setRemoteHandler(async (call) => {
      if (call.kind === 'work_delivery') {
        seen.push(call.sessionId)
        if (call.sessionId === 'sess-a') await gate
      }
      return { ok: true, data: { result: 'kept' } }
    })

    // 3 concurrent calls for (host-b, /srv/repo-1) coalesce into a single pass (no immediate 2nd pass).
    const p1 = internal.recheckProjectDeliveries('/srv/repo-1', 'host-b')
    const p2 = internal.recheckProjectDeliveries('/srv/repo-1', 'host-b')
    const p3 = internal.recheckProjectDeliveries('/srv/repo-1', 'host-b')
    await vi.waitFor(() => expect(seen).toEqual(['sess-a']))
    release()
    await Promise.all([p1, p2, p3])
    expect(seen).toEqual(['sess-a', 'sess-b'])

    // Add a fresh due item in the same (host-b, /srv/repo-1): suppressed until cooldown elapses.
    const reqD = makeDeliveredRequest(
      {
        id: 'req-d',
        botId: bot.id,
        sessionId: 'sess-d',
        targetHostId: 'host-b',
        projectPath: '/srv/repo-1',
      },
      h.now(),
    )
    internal.requests.set(reqD.id, reqD)

    h.advance(DELIVERY_PROJECT_RECHECK_COOLDOWN_MS - 1)
    await internal.recheckProjectDeliveries('/srv/repo-1', 'host-b')
    expect(seen).toEqual(['sess-a', 'sess-b'])

    // A different host with the same project path is not blocked by host-b's cooldown.
    await internal.recheckProjectDeliveries('/srv/repo-1', 'host-c')
    expect(seen).toEqual(['sess-a', 'sess-b', 'sess-c'])

    // Once cooldown expires, only the newly due item (sess-d) is checked; sess-a and sess-b stay backed off.
    h.advance(1)
    await internal.recheckProjectDeliveries('/srv/repo-1', 'host-b')
    expect(seen).toEqual(['sess-a', 'sess-b', 'sess-c', 'sess-d'])
  })

  it('persists backoff schedules across normal restart and staggers untracked/overdue deliveries on cold start', async () => {
    // 1. Normal restart preserves persisted backoff schedules without bursting.
    const first = h.makeManager()
    await first.load()
    const bot = await first.create({ name: 'RestartBot', handle: 'restartbot', agentId: 'codex' })
    const firstInternal = h.internal(first)

    for (let i = 0; i < 10; i++) {
      const req = makeDeliveredRequest(
        { id: `req-saved-${i}`, botId: bot.id, sessionId: `sess-saved-${i}` },
        h.now(),
      )
      firstInternal.requests.set(req.id, req)
    }
    await firstInternal.deliveryActions.sweepDeliveries()
    h.advance(15 * MINUTE)
    await firstInternal.deliveryActions.sweepDeliveries()
    // Now all 10 are backed off for 1 hour.
    expect(h.remoteCalls).toHaveLength(20)
    await (first as unknown as { persistRequests(): Promise<void> }).persistRequests()
    await first.dispose()

    h.remoteCalls.length = 0
    h.advance(2 * MINUTE)
    const second = h.makeManager()
    await second.load()
    const secondInternal = h.internal(second)
    // Right after restart (and 20m later), none of the 10 are due yet.
    await secondInternal.deliveryActions.sweepDeliveries()
    expect(h.remoteCalls).toHaveLength(0)
    h.advance(20 * MINUTE)
    await secondInternal.deliveryActions.sweepDeliveries()
    expect(h.remoteCalls).toHaveLength(0)
    // Once the saved 1h deadline passes, all 10 resume checking.
    h.advance(40 * MINUTE)
    await secondInternal.deliveryActions.sweepDeliveries()
    expect(h.remoteCalls).toHaveLength(10)
    await second.dispose()

    // 2. Cold start / upgrade with 15 untracked deliveries staggers them in batches of 5.
    const coldDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-delivery-cold-'))
    const cold = createTestHarness(coldDir)
    try {
      const seed = cold.makeManager()
      await seed.load()
      const coldBot = await seed.create({ name: 'ColdBot', handle: 'coldbot', agentId: 'codex' })
      const seedInternal = cold.internal(seed)
      for (let i = 0; i < 15; i++) {
        const req = makeDeliveredRequest(
          {
            id: `req-cold-${i}`,
            botId: coldBot.id,
            sessionId: `sess-cold-${i}`,
            endedAt: cold.now() - (15 - i) * MINUTE,
            updatedAt: cold.now() - (15 - i) * MINUTE,
          },
          cold.now(),
        )
        seedInternal.requests.set(req.id, req)
      }
      await (seed as unknown as { persistRequests(): Promise<void> }).persistRequests()
      await seed.dispose()

      const restarted = cold.makeManager()
      await restarted.load()
      const restartedInternal = cold.internal(restarted)

      await restartedInternal.deliveryActions.sweepDeliveries()
      expect(cold.remoteCalls).toHaveLength(DELIVERY_RESTART_STAGGER_BATCH)

      // +15m: batch 0 (5 items) are now due again after 15m kept + batch 1 (5 items) become due.
      cold.remoteCalls.length = 0
      cold.advance(DELIVERY_SWEEP_EVERY_MS)
      await restartedInternal.deliveryActions.sweepDeliveries()
      expect(cold.remoteCalls).toHaveLength(DELIVERY_RESTART_STAGGER_BATCH * 2)

      // +15m: batch 0 is on 1h backoff, batch 1 is due for its 2nd check, batch 2 (5 items) runs its 1st.
      cold.remoteCalls.length = 0
      cold.advance(DELIVERY_SWEEP_EVERY_MS)
      await restartedInternal.deliveryActions.sweepDeliveries()
      expect(cold.remoteCalls).toHaveLength(DELIVERY_RESTART_STAGGER_BATCH * 2)
    } finally {
      await cold.disposeAll()
      await rm(coldDir, { recursive: true, force: true })
    }
  })

  it('handles concurrent re-entry, Bot deletion mid-cleanup, and host disposal mid-sweep safely', async () => {
    const manager = h.makeManager()
    await manager.load()
    const botA = await manager.create({ name: 'BotA', handle: 'bota', agentId: 'codex' })
    const botB = await manager.create({ name: 'BotB', handle: 'botb', agentId: 'codex' })
    const internal = h.internal(manager)

    // 1. Concurrent cleanUpDelivery on the same request deduplicates non-fresh calls, and runs a
    // trailing fresh check if requested mid-flight.
    const req1 = makeDeliveredRequest(
      { id: 'req-race', botId: botA.id, sessionId: 'sess-race' },
      h.now(),
    )
    internal.requests.set(req1.id, req1)
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let raceCalls = 0
    h.setRemoteHandler(async (call) => {
      if (call.kind === 'work_delivery' && call.op === 'clean' && call.sessionId === 'sess-race') {
        raceCalls += 1
        if (raceCalls === 1) {
          await firstGate
          return { ok: true, data: { result: 'kept' } }
        }
        return { ok: true, data: { result: 'removed' } }
      }
      return { ok: true, data: {} }
    })

    const firstClean = internal.deliveryActions.cleanUpDelivery(req1, { recheckSiblings: false })
    await vi.waitFor(() => expect(raceCalls).toBe(1))
    // Duplicate non-fresh call is dropped while in flight.
    await internal.deliveryActions.cleanUpDelivery(req1, { recheckSiblings: false })
    expect(raceCalls).toBe(1)
    // A fresh request arriving mid-flight waits and runs immediately after, cleaning the delivery.
    const freshCheck = manager.recheckDelivery(req1.id)
    releaseFirst()
    await Promise.all([firstClean, freshCheck])
    expect(raceCalls).toBe(2)
    expect(req1.delivery?.cleanedAt).toBe(h.now())

    // 2. Deleting a Bot mid-cleanup drops its recheck state and prevents reviving entries.
    const reqDel = makeDeliveredRequest(
      { id: 'req-del', botId: botA.id, sessionId: 'sess-del' },
      h.now(),
    )
    internal.requests.set(reqDel.id, reqDel)
    let releaseDel!: () => void
    const delGate = new Promise<void>((resolve) => {
      releaseDel = resolve
    })
    h.setRemoteHandler(async (call) => {
      if (call.kind === 'work_delivery' && call.sessionId === 'sess-del') {
        await delGate
        return { ok: true, data: { result: 'kept' } }
      }
      return { ok: true, data: { result: 'kept' } }
    })

    const delClean = internal.deliveryActions.cleanUpDelivery(reqDel, { recheckSiblings: false })
    await vi.waitFor(() =>
      expect(
        h.remoteCalls.some((c) => c.kind === 'work_delivery' && c.sessionId === 'sess-del'),
      ).toBe(true),
    )
    await manager.delete(botA.id)
    releaseDel()
    await delClean
    expect(internal.deliveryActions.rechecks.snapshot()).not.toHaveProperty('req-del')
    expect(internal.deliveryCleanupFailures.has('req-del')).toBe(false)

    // 3. Disposing the manager mid-sweep stops remaining requests immediately.
    const sweepCalls: string[] = []
    let releaseDispose!: () => void
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve
    })
    for (let i = 0; i < 5; i++) {
      internal.requests.set(
        `req-disp-${i}`,
        makeDeliveredRequest(
          { id: `req-disp-${i}`, botId: botB.id, sessionId: `sess-disp-${i}` },
          h.now(),
        ),
      )
    }
    h.setRemoteHandler(async (call) => {
      if (call.kind === 'work_delivery') {
        sweepCalls.push(call.sessionId)
        if (sweepCalls.length === 1) await disposeGate
      }
      return { ok: true, data: { result: 'kept' } }
    })

    const sweep = internal.deliveryActions.sweepDeliveries()
    await vi.waitFor(() => expect(sweepCalls).toHaveLength(1))
    const disposing = manager.dispose()
    releaseDispose()
    await Promise.all([sweep, disposing])
    expect(sweepCalls).toHaveLength(1)
  })

  it('applies the same independent backoff tracks to remote undelivered recheck_gone calls', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Undeliv', handle: 'undeliv', agentId: 'codex' })
    const internal = h.internal(manager)

    const answers = new Map<string, BotRemoteAnswer>([
      ['sess-u-kept', { ok: true, data: { result: 'kept' } }],
      ['sess-u-offline', { ok: false, code: 'offline', message: 'offline' }],
      ['sess-u-missing', { ok: false, code: 'not_found', message: 'missing' }],
      ['sess-u-error', { ok: false, code: 'failed', message: 'timeout' }],
    ])
    const hits = new Map<string, number>()
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery' && call.op === 'recheck_gone') {
        hits.set(call.sessionId, (hits.get(call.sessionId) ?? 0) + 1)
        return answers.get(call.sessionId) ?? { ok: true, data: { result: 'kept' } }
      }
      return { ok: true, data: { result: 'kept' } }
    })

    for (const key of ['kept', 'offline', 'missing', 'error']) {
      const req = makeDeliveredRequest(
        { id: `req-u-${key}`, botId: bot.id, sessionId: `sess-u-${key}` },
        h.now(),
      )
      delete req.delivery
      internal.requests.set(req.id, req)
    }

    await internal.deliveryActions.sweepDeliveries()
    expect(Object.fromEntries(hits)).toEqual({
      'sess-u-kept': 1,
      'sess-u-offline': 1,
      'sess-u-missing': 1,
      'sess-u-error': 1,
    })

    // Immediate sibling recheck skips all 4 backed-off undelivered items.
    await internal.recheckProjectDeliveries('/srv/repo', 'host-b')
    expect(Object.fromEntries(hits)).toEqual({
      'sess-u-kept': 1,
      'sess-u-offline': 1,
      'sess-u-missing': 1,
      'sess-u-error': 1,
    })

    // +5m: only offline retries.
    h.advance(DELIVERY_OFFLINE_BACKOFF_MS[0])
    await internal.deliveryActions.sweepDeliveries()
    expect(Object.fromEntries(hits)).toEqual({
      'sess-u-kept': 1,
      'sess-u-offline': 2,
      'sess-u-missing': 1,
      'sess-u-error': 1,
    })

    // +10m (15m total): kept retries and discovers gone.
    answers.set('sess-u-kept', { ok: true, data: { result: 'gone' } })
    h.advance(10 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(Object.fromEntries(hits)).toEqual({
      'sess-u-kept': 2,
      'sess-u-offline': 2,
      'sess-u-missing': 1,
      'sess-u-error': 1,
    })

    // Once gone, sess-u-kept is never polled again.
    h.advance(24 * HOUR)
    await internal.deliveryActions.sweepDeliveries()
    expect(hits.get('sess-u-kept')).toBe(2)
  })
})
