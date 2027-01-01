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
  DELIVERY_PROJECT_RECHECK_COOLDOWN_MS,
  DELIVERY_RECHECK_BACKOFF_MS,
  DELIVERY_SWEEP_EVERY_MS,
} from './manager-timings'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

interface InternalBotManager {
  requests: Map<string, BotRequest>
  lastWorkTurnEndedAt: Map<string, number>
  deliveryCleanupFailures: Map<string, { failures: number; nextRetryAt: number; stopped: boolean }>
  deliveryActions: {
    sweepDeliveries(): Promise<void>
    cleanUpDelivery(
      request: BotRequest,
      options?: { recheckSiblings?: boolean; fresh?: boolean },
    ): Promise<void>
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
    cleanCalls: () =>
      remoteCalls.filter((call) => call.kind === 'work_delivery' && call.op === 'clean'),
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

describe('Bot delivery recheck backoff and coalescing', () => {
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
      await internal.deliveryActions.cleanUpDelivery(req, { recheckSiblings: false })
    }
    expect(h.cleanCalls()).toHaveLength(60)
    h.remoteCalls.length = 0

    // Over 1 hour, 20 rounds finish (18 on host-b, 2 on host-c) alongside 4 15m sweeps.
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

    const calls = h.cleanCalls()
    expect(calls).toHaveLength(60)
    expect(calls.filter((c) => c.hostId === 'host-b')).toHaveLength(45)
    expect(calls.filter((c) => c.hostId === 'host-c')).toHaveLength(15)

    // In the 2nd hour with all 60 still unchanged, each item is checked once at +1h15m (60 total).
    h.remoteCalls.length = 0
    for (let round = 1; round <= 20; round++) {
      h.advance(3 * MINUTE)
      const hostId = round <= 18 ? 'host-b' : 'host-c'
      const projectPath = hostId === 'host-b' ? '/srv/repo-b' : '/srv/repo-c'
      await internal.recheckProjectDeliveries(projectPath, hostId, `finished-h2-${round}`)
      if (round % 5 === 0) {
        await internal.deliveryActions.sweepDeliveries()
      }
    }
    const hour2Calls = h.cleanCalls()
    expect(hour2Calls).toHaveLength(60)
    expect(hour2Calls.filter((c) => c.hostId === 'host-b')).toHaveLength(45)
    expect(hour2Calls.filter((c) => c.hostId === 'host-c')).toHaveLength(15)
  })

  it('lengthens kept backoff 15m -> 1h (capped at 1h) while fresh: true checks immediately', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Coord', handle: 'coord', agentId: 'codex' })
    const internal = h.internal(manager)

    const req = makeDeliveredRequest(
      { id: 'req-backoff', botId: bot.id, sessionId: 'sess-backoff' },
      h.now(),
    )
    req.delivery!.rule = null
    req.delivery!.steps = []
    internal.requests.set(req.id, req)

    // Initial check -> kept (next due in 15m).
    await internal.deliveryActions.cleanUpDelivery(req, { recheckSiblings: false })
    expect(h.cleanCalls()).toHaveLength(1)

    // Verify 15m -> 1h -> 1h cap (checking outside the 60s due leeway window).
    const steps = [...DELIVERY_RECHECK_BACKOFF_MS, DELIVERY_RECHECK_BACKOFF_MS[1]]
    let expected = 1
    for (const delay of steps) {
      h.advance(delay - 2 * MINUTE)
      await internal.deliveryActions.sweepDeliveries()
      expect(h.cleanCalls()).toHaveLength(expected)

      h.advance(2 * MINUTE)
      await internal.deliveryActions.sweepDeliveries()
      expected += 1
      expect(h.cleanCalls()).toHaveLength(expected)
    }

    // While backed off for 1h, cleanUpDelivery({ fresh: true }) checks immediately.
    h.advance(5 * MINUTE)
    await internal.deliveryActions.cleanUpDelivery(req, { recheckSiblings: false, fresh: true })
    expected += 1
    expect(h.cleanCalls()).toHaveLength(expected)
    expect(h.cleanCalls().at(-1)).toMatchObject({ kind: 'work_delivery', op: 'clean', fresh: true })

    // External merge while backed off: user Merge click uses fresh: true and cleans up right away.
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery' && call.op === 'clean') {
        return { ok: true, data: { result: 'removed' } }
      }
      return { ok: true, data: {} }
    })
    h.advance(2 * MINUTE)
    const merged = await manager.deliveryAction(req.id, 'merge')
    expect(botDeliveryMerged(merged.delivery)).toBe(true)
    expect(merged.delivery?.cleanedAt).toBeDefined()
  })

  it('resets backoff to shortest when the work changes and skips stale writeback on mid-check change', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Coord', handle: 'coord', agentId: 'codex' })
    const internal = h.internal(manager)

    const req = makeDeliveredRequest(
      { id: 'req-change', botId: bot.id, sessionId: 'sess-change' },
      h.now(),
    )
    req.delivery!.rule = null
    req.delivery!.steps = []
    internal.requests.set(req.id, req)

    // Back off to 1h cap (0 -> 15m -> 1h).
    await internal.deliveryActions.cleanUpDelivery(req, { recheckSiblings: false })
    h.advance(15 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    h.advance(HOUR)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(3)

    // 1. Another turn ends -> immediately due, and next kept starts back at 15m.
    h.advance(5 * MINUTE)
    internal.lastWorkTurnEndedAt.set(req.id, h.now())
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(4)
    h.advance(15 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(5)

    // 2. Re-delivery updates reportedAt/steps -> immediately due.
    h.advance(2 * MINUTE)
    req.delivery = {
      ...req.delivery!,
      reportedAt: h.now(),
      steps: [{ kind: 'push', state: 'done' }],
    }
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(6)

    // 3. User action (hold) -> clears backoff so sweep checks immediately once settled again.
    h.advance(2 * MINUTE)
    await manager.deliveryAction(req.id, 'hold')
    req.status = 'delivered'
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(7)

    // 4. Mid-flight fingerprint change -> stale 'kept' result must NOT back off the newer state.
    h.advance(15 * MINUTE)
    let release: (() => void) | undefined
    h.setRemoteHandler(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, data: { result: 'kept' } })
        }),
    )
    const inflight = internal.deliveryActions.sweepDeliveries()
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    h.advance(MINUTE)
    internal.lastWorkTurnEndedAt.set(req.id, h.now())
    release!()
    await inflight
    expect(h.cleanCalls()).toHaveLength(8)

    h.setRemoteHandler(() => ({ ok: true, data: { result: 'kept' } }))
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(9)
  })

  it('backs off offline, error, and missing-session peers without clearing failure history and recovers once online', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Coord', handle: 'coord', agentId: 'codex' })
    const internal = h.internal(manager)

    const reqOffline = makeDeliveredRequest(
      { id: 'req-offline', botId: bot.id, sessionId: 'sess-offline' },
      h.now(),
    )
    internal.requests.set(reqOffline.id, reqOffline)

    // Seed a prior failure record; offline / failed / not_found must NOT wipe it.
    internal.deliveryCleanupFailures.set(reqOffline.id, {
      failures: 2,
      nextRetryAt: h.now(),
      stopped: false,
    })

    const codes = ['offline', 'failed', 'not_found'] as const
    let phase = 0
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery' && call.op === 'clean') {
        if (phase < codes.length) {
          const code = codes[phase++]!
          return { ok: false, code, message: code }
        }
        return { ok: true, data: { result: 'removed' } }
      }
      return { ok: true, data: {} }
    })

    // Step 0 (offline) -> 15m backoff; prior failure count kept intact.
    await internal.deliveryActions.cleanUpDelivery(reqOffline, { recheckSiblings: false })
    expect(h.cleanCalls()).toHaveLength(1)
    expect(internal.deliveryCleanupFailures.get(reqOffline.id)?.failures).toBe(2)

    // Not retried before 15m.
    h.advance(10 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(1)

    // Step 1 (failed) at +15m -> 1h backoff; failure count still kept.
    h.advance(5 * MINUTE)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(2)
    expect(internal.deliveryCleanupFailures.get(reqOffline.id)?.failures).toBe(2)

    // Step 2 (not_found) at +1h -> stays capped at 1h backoff; failure count still kept.
    h.advance(HOUR)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(3)
    expect(internal.deliveryCleanupFailures.get(reqOffline.id)?.failures).toBe(2)

    // Peer recovers at +1h -> removed, card converges, failure history cleared.
    h.advance(HOUR)
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(4)
    expect(reqOffline.delivery?.cleanedAt).toBeDefined()
    expect(internal.deliveryCleanupFailures.has(reqOffline.id)).toBe(false)

    // Existing thrown-error stop-after-max-failures behavior stays unchanged.
    const throwingManager = h.makeManager({
      sessions: {
        createMainSession: async () => ({ sessionId: 'main-2' }),
        createWorkSession: async () => ({ sessionId: 'work-local-2', branch: 'bot/local' }),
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
        removeBotWorktree: async () => {
          throw new Error('git worktree busy')
        },
      },
    })
    await throwingManager.load()
    const bot2 = await throwingManager.create({ name: 'Local', handle: 'local', agentId: 'codex' })
    const internal2 = h.internal(throwingManager)
    const failing = makeDeliveredRequest(
      { id: 'req-throw', botId: bot2.id, sessionId: 'sess-throw', targetHostId: null },
      h.now(),
    )
    internal2.requests.set(failing.id, failing)
    for (let i = 0; i < DELIVERY_CLEANUP_MAX_RETRIES; i++) {
      await internal2.deliveryActions.cleanUpDelivery(failing, { recheckSiblings: false })
    }
    expect(internal2.deliveryCleanupFailures.get(failing.id)?.stopped).toBe(true)
  })

  it('coalesces concurrent rechecks into one pass and applies the 5m cooldown while checking the finished item itself', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Coord', handle: 'coord', agentId: 'codex' })
    const internal = h.internal(manager)

    const siblingA = makeDeliveredRequest(
      { id: 'req-a', botId: bot.id, sessionId: 'sess-a', projectPath: '/srv/repo' },
      h.now(),
    )
    const siblingB = makeDeliveredRequest(
      { id: 'req-b', botId: bot.id, sessionId: 'sess-b', projectPath: '/srv/repo' },
      h.now(),
    )
    const justFinished = makeDeliveredRequest(
      { id: 'req-just-finished', botId: bot.id, sessionId: 'sess-fin', projectPath: '/srv/repo' },
      h.now(),
    )
    const otherHost = makeDeliveredRequest(
      {
        id: 'req-other-host',
        botId: bot.id,
        sessionId: 'sess-c',
        targetHostId: 'host-c',
        projectPath: '/srv/repo',
      },
      h.now(),
    )
    internal.requests.set(siblingA.id, siblingA)
    internal.requests.set(siblingB.id, siblingB)
    internal.requests.set(otherHost.id, otherHost)

    // Delay the first remote call so overlapping project rechecks and cleanUpDelivery collide.
    let releaseFirst: (() => void) | undefined
    let seenFirst = false
    h.setRemoteHandler(
      () =>
        new Promise((resolve) => {
          if (!seenFirst) {
            seenFirst = true
            releaseFirst = () => resolve({ ok: true, data: { result: 'kept' } })
            return
          }
          resolve({ ok: true, data: { result: 'kept' } })
        }),
    )

    // Three concurrent recheckProjectDeliveries + one overlapping cleanUpDelivery -> single pass.
    const p1 = internal.recheckProjectDeliveries('/srv/repo', 'host-b', 'trigger-1')
    const p2 = internal.recheckProjectDeliveries('/srv/repo', 'host-b', 'trigger-2')
    const p3 = internal.recheckProjectDeliveries('/srv/repo', 'host-b', 'trigger-3')
    const pDup = internal.deliveryActions.cleanUpDelivery(siblingA, { recheckSiblings: false })
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf('function'))
    releaseFirst!()
    await Promise.all([p1, p2, p3, pDup])
    expect(h.cleanCalls().map((c) => c.sessionId)).toEqual(['sess-a', 'sess-b'])

    // Within the 5m cooldown: another due sibling on (host-b, /srv/repo) waits, while the
    // just-finished item itself AND another host still check immediately.
    h.remoteCalls.length = 0
    h.advance(DELIVERY_PROJECT_RECHECK_COOLDOWN_MS - MINUTE)
    const newlyDue = makeDeliveredRequest(
      { id: 'req-due', botId: bot.id, sessionId: 'sess-due', projectPath: '/srv/repo' },
      h.now(),
    )
    internal.requests.set(newlyDue.id, newlyDue)
    internal.requests.set(justFinished.id, justFinished)

    await internal.deliveryActions.cleanUpDelivery(justFinished, { recheckSiblings: false })
    await internal.recheckProjectDeliveries('/srv/repo', 'host-b', justFinished.id)
    await internal.recheckProjectDeliveries('/srv/repo', 'host-c', 'trigger-c')
    expect(h.cleanCalls().map((c) => c.sessionId)).toEqual(['sess-fin', 'sess-c'])

    // Once the 5m cooldown expires, the due sibling on (host-b, /srv/repo) is checked.
    h.advance(MINUTE)
    await internal.recheckProjectDeliveries('/srv/repo', 'host-b', justFinished.id)
    expect(h.cleanCalls().map((c) => c.sessionId)).toEqual(['sess-fin', 'sess-c', 'sess-due'])

    // Make sure DELIVERY_SWEEP_EVERY_MS stays consistent with the first backoff step.
    expect(DELIVERY_RECHECK_BACKOFF_MS[0]).toBe(DELIVERY_SWEEP_EVERY_MS)
  })

  it('keeps settled intervals within 60m on fixed 15m sweeps even when each remote check takes 2s', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Coord', handle: 'coord', agentId: 'codex' })
    const internal = h.internal(manager)

    const CHECK_DURATION_MS = 2_000
    const origin = h.now()
    const seenAt = new Map<string, number[]>()
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery' && call.op === 'clean') {
        const list = seenAt.get(call.sessionId) ?? []
        list.push(h.now())
        seenAt.set(call.sessionId, list)
        h.advance(CHECK_DURATION_MS)
      }
      return { ok: true, data: { result: 'kept' } }
    })

    // 60 unsettled deliveries across 2 hosts; each check advances the clock by 2s (120s per batch).
    for (let i = 0; i < 60; i++) {
      const hostId = i < 45 ? 'host-b' : 'host-c'
      const projectPath = hostId === 'host-b' ? '/srv/repo-b' : '/srv/repo-c'
      const req = makeDeliveredRequest(
        {
          id: `req-slow-${i}`,
          botId: bot.id,
          sessionId: `sess-slow-${i}`,
          targetHostId: hostId,
          projectPath,
        },
        origin,
      )
      internal.requests.set(req.id, req)
    }

    // Initial sweep at t = 0 checks all 60 (clock moves to +2m).
    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(60)
    h.remoteCalls.length = 0

    // Fixed 15-minute sweeps over 3 hours: 15m..60m (hour 1), 75m..120m (hour 2), 135m..180m (hour 3).
    const countsByHour: number[] = []
    for (let hour = 1; hour <= 3; hour++) {
      h.remoteCalls.length = 0
      for (let quarter = 1; quarter <= 4; quarter++) {
        const scheduledAt = origin + ((hour - 1) * 4 + quarter) * DELIVERY_SWEEP_EVERY_MS
        h.advance(scheduledAt - h.now())
        await internal.deliveryActions.sweepDeliveries()
      }
      countsByHour.push(h.cleanCalls().length)
    }

    // Hourly steady-state stays at 60 calls for 60 items, never drifting to 75m.
    expect(countsByHour).toEqual([60, 60, 60])
    for (const timestamps of seenAt.values()) {
      // Checks at t=0, +15m, +75m, +135m -> gaps are <= 15m, <= 60m, <= 60m.
      expect(timestamps).toHaveLength(4)
      expect(timestamps[1]! - timestamps[0]!).toBeLessThanOrEqual(15 * MINUTE)
      expect(timestamps[2]! - timestamps[1]!).toBeLessThanOrEqual(HOUR)
      expect(timestamps[3]! - timestamps[2]!).toBeLessThanOrEqual(HOUR)
    }
  })

  it('keeps settled intervals within 60m and 1 check per hour when each 15m sweep arrives 50ms early', async () => {
    const manager = h.makeManager()
    await manager.load()
    const bot = await manager.create({ name: 'Coord', handle: 'coord', agentId: 'codex' })
    const internal = h.internal(manager)

    const seenAt = new Map<string, number[]>()
    h.setRemoteHandler((call) => {
      if (call.kind === 'work_delivery' && call.op === 'clean') {
        const list = seenAt.get(call.sessionId) ?? []
        list.push(h.now())
        seenAt.set(call.sessionId, list)
      }
      return { ok: true, data: { result: 'kept' } }
    })

    const count = 10
    for (let i = 0; i < count; i++) {
      const req = makeDeliveredRequest(
        {
          id: `req-drift-${i}`,
          botId: bot.id,
          sessionId: `sess-drift-${i}`,
        },
        h.now(),
      )
      internal.requests.set(req.id, req)
    }

    await internal.deliveryActions.sweepDeliveries()
    expect(h.cleanCalls()).toHaveLength(count)

    const countsByHour: number[] = []
    for (let hour = 1; hour <= 3; hour++) {
      h.remoteCalls.length = 0
      for (let quarter = 1; quarter <= 4; quarter++) {
        h.advance(DELIVERY_SWEEP_EVERY_MS - 50)
        await internal.deliveryActions.sweepDeliveries()
      }
      countsByHour.push(h.cleanCalls().length)
    }

    expect(countsByHour).toEqual([count, count, count])
    for (const timestamps of seenAt.values()) {
      expect(timestamps).toHaveLength(4)
      expect(timestamps[1]! - timestamps[0]!).toBeLessThanOrEqual(15 * MINUTE)
      expect(timestamps[2]! - timestamps[1]!).toBeLessThanOrEqual(HOUR)
      expect(timestamps[3]! - timestamps[2]!).toBeLessThanOrEqual(HOUR)
    }
  })
})
