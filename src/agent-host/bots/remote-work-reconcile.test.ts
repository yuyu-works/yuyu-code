// Tests for reconciling remote Bot work requests whose remote sessions no longer exist.

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_BOT_LIMITS,
  type BotRemoteAnswer,
  type BotRemoteCall,
  type BotRequest,
} from '@shared/bots'
import type { AgentId } from '@shared/agents'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { HostError } from '../errors'
import { SessionTools } from '../session-tools'
import type { SessionToolsDeps } from '../session-tools/types'
import { BotManager } from './manager'
import type { BotManagerDeps, BotSessionBridge } from './manager-deps'
import { botStopsFile } from './remote-stop-store'
import { RemoteWorkReconciler } from './remote-work-reconcile'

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
    bots: { maxConcurrent: 6, allowAgentHandoff: true },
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
  } as unknown as ReturnType<BotManagerDeps['agents']>[number]
}

function createFakeBridge(): BotSessionBridge {
  let seq = 1
  const mainSessions = new Map<string, string>()
  return {
    createMainSession: vi.fn(async ({ bot }) => {
      const sessionId = `main-${seq++}`
      mainSessions.set(sessionId, bot.id)
      return { sessionId }
    }),
    createWorkSession: vi.fn(async () => ({ sessionId: `work-${seq++}`, branch: null })),
    sendMessage: vi.fn(async () => {}),
    deliverReport: vi.fn(async () => true),
    readLatestReply: vi.fn(async () => 'Done'),
    archiveSession: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
    stopSession: vi.fn(async () => {}),
    refreshRelease: vi.fn(() => {}),
    sessionHoldReason: vi.fn(() => null),
    isSessionRunning: vi.fn(() => false),
    isSessionWaiting: vi.fn(() => false),
    workState: vi.fn(() => null),
    hasActiveMainSession: vi.fn((sid, botId) => mainSessions.get(sid) === botId),
    isBotMainNonEmpty: vi.fn(() => true),
    countBotWorkSessions: vi.fn(() => 0),
    countBotMainSessions: vi.fn(() => 1),
    countWorkingSessions: vi.fn(() => 0),
    removeBotWorktree: vi.fn(async () => 'gone' as const),
    upsertReceiptJob: vi.fn(() => {}),
    upsertRequestCard: vi.fn(async () => {}),
    addHandoffEntry: vi.fn(() => `h-${seq++}`),
    updateHandoffEntry: vi.fn(() => {}),
    deleteBotSessions: vi.fn(async () => []),
  }
}

let dir = ''
let clock = 1_700_000_000_000
const managers: BotManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-remote-work-reconcile-'))
  clock = 1_700_000_000_000
})

afterEach(async () => {
  for (const m of managers.splice(0)) await m.dispose()
  await rm(dir, { recursive: true, force: true })
})

function setupRemoteBot(
  remoteHandler: (call: BotRemoteCall) => Promise<BotRemoteAnswer>,
  host?: { online: boolean; dispatch: () => Promise<BotRemoteAnswer> },
) {
  let remoteSeq = 1
  const remoteCalls: BotRemoteCall[] = []
  const remote: NonNullable<BotManagerDeps['remote']> = async (call) => {
    remoteCalls.push(call)
    if (call.kind === 'list_targets') {
      return {
        ok: true,
        data: [
          {
            hostId: 'remote-1',
            name: 'Remote PC',
            platform: 'win32',
            online: host?.online ?? true,
            self: false,
            projects: [{ path: 'C:\\repo', name: 'repo' }],
            agents: [{ id: 'claude-code', name: 'Claude Code', ready: true, mcp: true }],
            load: { cpuPct: 10, memPct: 20, workingSessions: 0 },
          },
        ],
      }
    }
    if (call.kind === 'dispatch_session') {
      if (host) return host.dispatch()
      const id = `remote-sess-${remoteSeq++}`
      return {
        ok: true,
        data: { sessionId: id, branch: `bot/${id}`, worktree: true },
      }
    }
    return remoteHandler(call)
  }

  const manager = new BotManager({
    userDataPath: dir,
    platform: 'darwin',
    hostName: () => 'Local Mac',
    projects: () => [],
    agents: () => [fakeAgent('claude-code', 'Claude Code')],
    settings: () => makeHostSettings(),
    sessions: createFakeBridge(),
    remote,
    emit: () => {},
    log: () => {},
    now: () => clock,
    reportDebounceMs: 5,
  })
  managers.push(manager)
  return { manager, remoteCalls }
}

async function dispatchRemoteWork(
  manager: BotManager,
  maxConcurrent = 1,
): Promise<{ botId: string; request: BotRequest }> {
  await manager.load()
  const bot = await manager.create({
    name: 'Ops Bot',
    handle: 'ops',
    agentId: 'claude-code',
    grants: [{ kind: 'project', hostId: 'remote-1', path: 'C:\\repo', level: 'commands' }],
    limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent },
  })
  await manager.sendMain({ botId: bot.id, text: 'Start remote work' })
  const request = await manager.dispatch({
    botId: bot.id,
    targetHostId: 'remote-1',
    projectPath: 'C:\\repo',
    title: 'Remote job 1',
    prompt: 'Do remote job 1',
  })
  return { botId: bot.id, request }
}

async function createBotWithRunningRemoteWork(manager: BotManager, maxConcurrent = 1) {
  const { botId, request } = await dispatchRemoteWork(manager, maxConcurrent)
  expect(request.status).toBe('running')
  expect(request.sessionId).toBe('remote-sess-1')
  return { botId, request }
}

describe('remote work turns', () => {
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
  it.each([
    { via: 'push', archived: false },
    { via: 'probe', archived: false },
    { via: 'push', archived: true },
    { via: 'probe', archived: true },
  ])(
    'settles paused work once on a completed remote turn via $via (archived: $archived)',
    async ({ via, archived }) => {
      const ready = (resumedAt?: number, archivedAt?: number) => ({
        status: 'ready' as const,
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: archivedAt === undefined ? clock : archivedAt - 1,
        lastTurnReason: 'end_turn' as const,
        workPending: false,
        ...(resumedAt !== undefined ? { resumedAt } : {}),
        ...(archivedAt !== undefined ? { archivedAt } : {}),
      })
      let state = ready()
      const { manager, remoteCalls } = setupRemoteBot(async (call) => {
        if (call.kind === 'session_state' && via === 'probe') return { ok: true, data: state }
        return { ok: true, data: call.kind === 'read_session_reply' ? 'New result' : null }
      })
      const { botId, request } = await createBotWithRunningRemoteWork(manager)
      const hostId = 'remote-1'
      const sessionId = request.sessionId!
      const previous = clock
      await manager.onRemoteEvent({
        kind: 'session_update',
        hostId,
        sessionId,
        status: 'running',
        permissionCount: 0,
        lastTurnEndedAt: null,
        resumedAt: previous,
      })
      const stop = { callerSessionId: 'owner', targetHostId: hostId, cascade: false }
      const stopId = manager.beginSessionStop({ ...stop, sessionId })
      await manager.finishSessionStop({ ...stop, stopId, sessionIds: [sessionId] })
      const push = () =>
        manager.onRemoteEvent({ kind: 'session_update', hostId, sessionId, ...state })
      const receive = async (resumedAt?: number, archivedAt?: number) => {
        state = ready(resumedAt, archivedAt)
        if (archivedAt !== undefined) {
          await manager.onRemoteEvent({ kind: 'host_online', hostId, hostName: 'Remote PC' })
        }
        if (via === 'push') await push()
        return (await manager.workOf(botId, request.id))[0]
      }
      const reads = () => remoteCalls.filter((call) => call.kind === 'read_session_reply')
      // A short resumed turn can finish inside the initial registration grace period.
      clock += archived ? 2_000 : 30_000
      for (const marker of [undefined, previous - 1, previous]) {
        expect(await receive(marker)).toMatchObject({
          status: 'paused',
          remoteResumedAt: previous,
        })
      }
      expect(reads()).toHaveLength(0)

      // The runner resumed and finished while its home missed the running update.
      if (archived) await manager.onRemoteEvent({ kind: 'host_offline', hostId })
      const resumedAt = clock + 100
      clock += 1_000
      const archivedAt = archived ? clock : undefined
      expect(await receive(resumedAt, archivedAt)).toMatchObject({
        status: 'delivered',
        summary: 'New result',
        remoteResumedAt: resumedAt,
        archivedAt: archivedAt ?? null,
      })
      await push()
      expect(reads()).toHaveLength(1)
      expect(await manager.workOf(botId, request.id)).toMatchObject([
        { status: 'delivered', archivedAt: archivedAt ?? null },
      ])
    },
  )
=======
  it('remembers the worker when a remote read completes the work', async () => {
    const { manager, remoteCalls } = setupRemoteBot(async (call) => {
      if (call.kind !== 'session_state') return { ok: true, data: null }
      return {
        ok: true,
        data: {
          status: 'ready',
          agentId: 'claude-code',
          permissionCount: 0,
          error: null,
          workPending: false,
          lastTurnEndedAt: clock,
          lastTurnReason: 'end_turn',
        },
      }
    })
    const { botId, request } = await createBotWithRunningRemoteWork(manager)
    clock += 30_000
    expect(await manager.workOf(botId, request.id)).toMatchObject([{ status: 'delivered' }])
    await manager.workOf(botId, request.id)
    expect(remoteCalls.filter((call) => call.kind === 'session_state')).toHaveLength(1)
  })

  it('shares one remote work read and deadline on a slow link', async () => {
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<BotRemoteAnswer>()
    const { manager, remoteCalls } = setupRemoteBot(async (call) => {
      if (call.kind !== 'session_state') return { ok: true, data: null }
      started.resolve()
      return reply.promise
    })
    const { botId, request } = await createBotWithRunningRemoteWork(manager)
    clock += 30_000
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const reading = manager.workOf(botId, request.id)
      await started.promise
      await vi.advanceTimersByTimeAsync(3000)
      expect(remoteCalls.filter((call) => call.kind === 'session_state')).toHaveLength(1)
      expect(await Promise.race([reading, Promise.resolve(null)])).toMatchObject([
        { id: request.id, status: 'running' },
      ])
    } finally {
      reply.resolve({ ok: false, code: 'timeout', message: 'Timed out' })
      vi.useRealTimers()
    }
  })
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac

  it.each(['during', 'before'])('ignores stale results on resume %s a probe', async (when) => {
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<BotRemoteAnswer>()
    const { manager, remoteCalls } = setupRemoteBot(async (call) => {
      if (call.kind === 'session_state') {
        started.resolve()
        return reply.promise
      }
      return { ok: true, data: call.kind === 'read_session_reply' ? 'Previous result' : null }
    })
    const { botId, request } = await createBotWithRunningRemoteWork(manager)
    clock += 30_000
    const resume = () =>
      manager.onRemoteEvent({
        kind: 'session_update',
        hostId: 'remote-1',
        sessionId: request.sessionId!,
        status: 'running',
        permissionCount: 0,
        lastTurnEndedAt: null,
        resumedAt: clock,
      })
    if (when === 'before') await resume()
    const reading = manager.workOf(botId)
    await started.promise
    if (when === 'during') await resume()
    reply.resolve({
      ok: true,
      data: {
        status: 'ready',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: clock - 10,
        lastTurnReason: 'end_turn',
        workPending: false,
        ...(when === 'before' ? { resumedAt: clock - 100 } : {}),
      },
    })
    expect(await reading).toMatchObject([{ status: 'running', remoteResumedAt: clock }])
    expect(remoteCalls.some((call) => call.kind === 'read_session_reply')).toBe(false)
  })
})

describe('remote missing work session reconciliation', () => {
  it('marks a running remote work request failed when the online host confirms not_found, frees its slot, and fails after-dependents', async () => {
    const { manager } = setupRemoteBot(async (call) => {
      if (call.kind === 'session_state' && call.sessionId === 'remote-sess-1') {
        return { ok: false, code: 'not_found', message: 'Session not found.' }
      }
      return { ok: true, data: null }
    })

    const { botId, request } = await createBotWithRunningRemoteWork(manager, 1)

    // Dependent job waiting via `after` and an independent queued job waiting on the concurrency slot.
    const dependent = await manager.dispatch({
      botId,
      targetHostId: 'remote-1',
      projectPath: 'C:\\repo',
      title: 'Dependent job',
      prompt: 'Runs after job 1',
      after: request.id,
    })
    const independent = await manager.dispatch({
      botId,
      targetHostId: 'remote-1',
      projectPath: 'C:\\repo',
      title: 'Independent job',
      prompt: 'Runs once a slot opens',
    })
    expect(dependent.status).toBe('queued')
    expect(independent.status).toBe('queued')

    // Advance past creation grace period so the probe can confirm missing.
    clock += 30_000
    const list = await manager.workOf(botId)
    const first = list.find((r) => r.id === request.id)!
    expect(first.status).toBe('failed')
    expect(first.sessionId).toBeNull()
    expect(first.error).toContain('Work session no longer exists')
    expect(first.error).toContain('Remote PC')

    // Dependent `after` job fails via existing failure rule, and independent queued job acquires the freed slot.
    await vi.waitFor(async () => {
      const updated = await manager.workOf(botId)
      const dep = updated.find((r) => r.id === dependent.id)!
      const ind = updated.find((r) => r.id === independent.id)!
      expect(dep.status).toBe('failed')
      expect(dep.error).toContain(request.title)
      expect(ind.status).toBe('running')
      expect(ind.sessionId).toBe('remote-sess-2')
    })
  })

  it('does not fail a newly created remote request during the creation grace window', async () => {
    const { manager } = setupRemoteBot(async (call) => {
      if (call.kind === 'session_state') {
        return { ok: false, code: 'not_found', message: 'Session not found.' }
      }
      return { ok: true, data: null }
    })

    const { botId, request } = await createBotWithRunningRemoteWork(manager, 2)

    // Only 2 seconds elapsed: still within creation grace window.
    clock += 2_000
    const list = await manager.workOf(botId)
    expect(list.find((r) => r.id === request.id)?.status).toBe('running')
    expect(list.find((r) => r.id === request.id)?.sessionId).toBe('remote-sess-1')
  })

  it.each([
    [
      'offline',
      { ok: false, code: 'offline', message: 'Remote PC is offline.' } as BotRemoteAnswer,
    ],
    ['timeout', { ok: false, code: 'timeout', message: 'Request timed out.' } as BotRemoteAnswer],
    [
      'outdated',
      { ok: false, code: 'outdated', message: 'Remote host needs update.' } as BotRemoteAnswer,
    ],
    [
      'unsupported method',
      {
        ok: false,
        code: 'not_found',
        message: 'Unknown method sessions.summary',
      } as BotRemoteAnswer,
    ],
    [
      'unreadable record',
      {
        ok: false,
        code: 'not_found',
        message: 'Session not found.',
        data: { reason: 'record_damaged' },
      } as BotRemoteAnswer,
    ],
    [
      'ambiguous session error',
      { ok: false, code: 'not_found', message: 'Session not found on host.' } as BotRemoteAnswer,
    ],
    [
      'host not found',
      { ok: false, code: 'not_found', message: 'Host remote-1 not found.' } as BotRemoteAnswer,
    ],
    [
      'permission denied',
      { ok: false, code: 'failed', message: 'Permission denied' } as BotRemoteAnswer,
    ],
  ])('never treats %s as a missing remote session', async (_label, answer) => {
    const { manager } = setupRemoteBot(async (call) => {
      if (call.kind === 'session_state') return answer
      return { ok: true, data: null }
    })

    const { botId, request } = await createBotWithRunningRemoteWork(manager, 2)
    clock += 30_000

    await manager.onRemoteEvent({ kind: 'host_online', hostId: 'remote-1', hostName: 'Remote PC' })
    const list = await manager.workOf(botId)
    expect(list.find((r) => r.id === request.id)?.status).toBe('running')
    expect(list.find((r) => r.id === request.id)?.sessionId).toBe('remote-sess-1')
  })

  it.each(['read', 'timer', 'idle'])('recovers from a reconnect timeout (%s)', async (via) => {
    let probes = 0
    const { manager, remoteCalls } = setupRemoteBot(async (call) => {
      if (call.kind === 'session_state') {
        if (++probes === 1) return { ok: false, code: 'timeout', message: 'Timed out' }
        const idle = via === 'idle' && probes === 2
        return {
          ok: true,
          data: {
            status: 'ready',
            permissionCount: 0,
            error: null,
            lastTurnEndedAt: idle ? null : clock - 1,
            lastTurnReason: idle ? null : 'end_turn',
            workPending: false,
          },
        }
      }
      return { ok: true, data: call.kind === 'read_session_reply' ? 'Done' : null }
    })
    const { botId, request } = await createBotWithRunningRemoteWork(manager)
    clock += 30_000
    await manager.onRemoteEvent({ kind: 'host_offline', hostId: 'remote-1' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await manager.onRemoteEvent({ kind: 'host_online', hostId: 'remote-1', hostName: 'PC' })
      expect(probes).toBe(1)
      clock += 90_000
      if (via === 'timer') {
        await vi.advanceTimersByTimeAsync(90_000)
        expect(probes).toBe(2)
      } else if (via === 'idle') {
        expect((await manager.workOf(botId, request.id))[0].status).toBe('running')
        clock += 90_000
      }
      const [work] = await manager.workOf(botId, request.id)
      expect(work.status).toBe('delivered')
      expect(work.cutAt).toBeUndefined()
      expect(remoteCalls.filter((call) => call.kind === 'dispatch_session')).toHaveLength(1)
      expect(remoteCalls.some((call) => call.kind === 'send_session')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a delayed reconnect reply after another disconnect', async () => {
    const started = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<BotRemoteAnswer>()
    let probes = 0
    const { manager } = setupRemoteBot(async (call) => {
      if (call.kind !== 'session_state') return { ok: true, data: null }
      if (++probes === 1) return { ok: false, code: 'timeout', message: 'Timed out' }
      started.resolve()
      return reply.promise
    })
    const { botId, request } = await createBotWithRunningRemoteWork(manager)
    await manager.onRemoteEvent({ kind: 'host_offline', hostId: 'remote-1' })
    await manager.onRemoteEvent({ kind: 'host_online', hostId: 'remote-1', hostName: 'PC' })
    clock += 90_000
    const reading = manager.workOf(botId, request.id)
    await started.promise
    await manager.onRemoteEvent({
      kind: 'session_update',
      hostId: 'remote-1',
      sessionId: request.sessionId!,
      status: 'running',
      permissionCount: 0,
    })
    await manager.onRemoteEvent({ kind: 'host_offline', hostId: 'remote-1' })
    reply.resolve({
      ok: true,
      data: {
        status: 'ready',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: clock - 1,
        lastTurnReason: 'end_turn',
        workPending: false,
      },
    })
    expect(await reading).toMatchObject([{ status: 'running', cutAt: clock }])
  })

  it('backs off after repeated timeouts and stops probing once a live update arrives', async () => {
    const { manager, remoteCalls } = setupRemoteBot(async () => ({
      ok: false,
      code: 'timeout',
      message: 'Timed out',
    }))
    const { botId, request } = await createBotWithRunningRemoteWork(manager)
    const probes = () => remoteCalls.filter((call) => call.kind === 'session_state')
    const advance = async (ms: number) => {
      clock += ms
      await vi.advanceTimersByTimeAsync(ms)
    }
    clock += 30_000
    await manager.onRemoteEvent({ kind: 'host_offline', hostId: 'remote-1' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await manager.onRemoteEvent({ kind: 'host_online', hostId: 'remote-1', hostName: 'PC' })
      await manager.workOf(botId, request.id)
      expect(probes()).toHaveLength(1)
      await advance(15_000)
      expect(probes()).toHaveLength(2)
      await advance(15_000)
      expect(probes()).toHaveLength(2)
      await advance(15_000)
      expect(probes()).toHaveLength(3)
      await manager.onRemoteEvent({
        kind: 'session_update',
        hostId: 'remote-1',
        sessionId: request.sessionId!,
        status: 'running',
        permissionCount: 0,
      })
      await advance(90_000)
      expect(probes()).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails an active remote work request on remote session_removed event', async () => {
    const { manager } = setupRemoteBot(async () => ({ ok: true, data: null }))
    const { botId, request } = await createBotWithRunningRemoteWork(manager, 2)

    await manager.onRemoteEvent({
      kind: 'session_removed',
      hostId: 'remote-1',
      sessionId: request.sessionId!,
    })

    const updated = (await manager.workOf(botId)).find((r) => r.id === request.id)!
    expect(updated.status).toBe('failed')
    expect(updated.sessionId).toBeNull()
    expect(updated.error).toContain('Work session no longer exists')
  })

  it('reconciles a missing remote session when user archives or cancels the request or calls stop_session / archive_session', async () => {
    const { manager } = setupRemoteBot(async (call) => {
      if (call.kind === 'session_state') {
        return { ok: false, code: 'not_found', message: 'Session not found.' }
      }
      if (call.kind === 'stop_session' || call.kind === 'archive_session') {
        return { ok: false, code: 'not_found', message: 'Session not found.' }
      }
      return { ok: true, data: null }
    })

    const { botId, request: reqArchive } = await createBotWithRunningRemoteWork(manager, 4)
    const reqStop = await manager.dispatch({
      botId,
      targetHostId: 'remote-1',
      projectPath: 'C:\\repo',
      title: 'Remote job 2',
      prompt: 'Do remote job 2',
    })
    const reqToolStop = await manager.dispatch({
      botId,
      targetHostId: 'remote-1',
      projectPath: 'C:\\repo',
      title: 'Remote job 3',
      prompt: 'Do remote job 3',
    })
    const reqToolArchive = await manager.dispatch({
      botId,
      targetHostId: 'remote-1',
      projectPath: 'C:\\repo',
      title: 'Remote job 4',
      prompt: 'Do remote job 4',
    })
    const botView = await manager.get(botId)
    const callerSessionId = botView.mainSessionId!
    expect(reqStop.status).toBe('running')
    expect(reqToolStop.status).toBe('running')
    expect(reqToolArchive.status).toBe('running')
    clock += 30_000

    // 1. UI archiveRequests on a running zombie remote task reconciles it as failed and archives it.
    const { requests: archived } = await manager.archiveRequests([reqArchive.id])
    expect(archived).toHaveLength(1)
    expect(archived[0]!.status).toBe('failed')
    expect(archived[0]!.archivedAt).not.toBeNull()
    expect(archived[0]!.error).toContain('Work session no longer exists')

    // 2. UI cancelRequest on a zombie remote task whose stop_session returns not_found reconciles it as failed.
    const stopped = await manager.cancelRequest(reqStop.id)
    expect(stopped.status).toBe('failed')
    expect(stopped.sessionId).toBeNull()
    expect(stopped.error).toContain('Work session no longer exists')

    // 3. MCP stop_session and archive_session hitting remote not_found reconcile the Bot work ledger instead of leaving it running.
    const tools = new SessionTools({
      info: () => ({
        id: callerSessionId,
        title: 'Ops Bot',
        projectPath: '/bot',
        agentId: 'claude-code',
        status: 'ready',
        archived: false,
        origin: 'bot_main',
        parentId: null,
        startedBy: null,
        botId,
        createdAt: 1,
        updatedAt: 1,
      }),
      list: () => [],
      lastReply: async () => null,
      history: async () => ({ total: 0, turns: [], moreBefore: null }),
      rename: () => {},
      work: () => [],
      archiveAfterTurn: () => {},
      archiveNow: async () => {},
      unarchive: async () => {},
      markRead: () => ({ cleared: false, attention: 'none', when: 'now' }),
      start: async () => 'unused',
      carried: () => ({}),
      agentOptions: () => null,
      readOptions: async () => {},
      choices: async () => ({ model: null, effort: null }),
      held: () => false,
      send: async () => ({ delivered: 'sent' }),
      stop: async () => ({
        stoppedTurn: false,
        clearedQueue: 0,
        stoppedSubagents: [],
        stoppedSessions: [],
        stoppedTasks: [],
        alreadyIdle: true,
      }),
      started: () => [],
      limits: () => ({ working: null, reports: null, unarchived: null }),
      name: () => 'Ops Bot',
      agentName: () => 'Claude Code',
      agentLabel: () => 'Claude Code',
      agents: () => [],
      roles: async () => [],
      role: async () => null,
      mode: async () => null,
      starterRank: () => 4,
      startMode: () => undefined,
      botIdOfSession: (sid) => (sid === callerSessionId ? botId : null),
      isOwnerDirectBot: () => true,
      reconcileMissingRemoteWork: (hostId, sessionId, opts) =>
        manager.reconcileMissingRemoteWork(hostId, sessionId, opts),
      dispatcher: {
        resolveHost: async () => ({
          hostId: 'remote-1',
          name: 'Remote PC',
          platform: 'win32',
          online: true,
          self: false,
        }),
        inspectRemoteSession: async () => {
          throw new HostError('not_found', 'Session not found.')
        },
        stopRemoteSession: async () => {
          throw new HostError('not_found', 'Session not found.')
        },
        archiveRemoteSession: async () => {
          throw new HostError('not_found', 'Session not found.')
        },
        listRemoteSessions: async () => [],
        isRemoteStartedBy: () => false,
      } as never,
    } as SessionToolsDeps)

    const stopRes = await tools.call(
      { sessionId: callerSessionId, project: '/bot' },
      'stop_session',
      { host: 'remote-1', id: reqToolStop.sessionId! },
    )
    expect(stopRes.isError).toBeUndefined()
    const afterToolStop = (await manager.workOf(botId, reqToolStop.id)).find(
      (r) => r.id === reqToolStop.id,
    )!
    expect(afterToolStop.status).toBe('failed')
    expect(afterToolStop.sessionId).toBeNull()

    const archiveRes = await tools.call(
      { sessionId: callerSessionId, project: '/bot' },
      'archive_session',
      { host: 'remote-1', id: reqToolArchive.sessionId! },
    )
    expect(archiveRes.isError).toBeUndefined()
    const afterToolArchive = (await manager.workOf(botId, reqToolArchive.id)).find(
      (r) => r.id === reqToolArchive.id,
    )!
    expect(afterToolArchive.status).toBe('failed')
    expect(afterToolArchive.archivedAt).not.toBeNull()
  })

  it('returns null synchronously from reconcileRemoteActiveWork when there are no remote candidates', () => {
    const reconciler = new RemoteWorkReconciler({
      requests: new Map(),
      reconcilingRequestIds: new Set(),
      disposed: () => false,
      now: () => clock,
      hasRemote: () => false,
      workTurnGuard: () => () => true,
      localWorkState: () => undefined,
      callRemote: async () => ({ ok: false, code: 'offline', message: 'offline' }),
      isProtectedFromMissing: () => false,
      isProtectedFromLocalReconcile: () => false,
      isLocalRunning: () => false,
      isLocalWaiting: () => false,
      hasHandlingWorkPermission: () => false,
      completedAfterReworkOrWake: () => 'none',
      hasOpenChildWork: () => false,
      isStoppingSession: () => false,
      failMissingWork: async () => {},
      applySessionState: async () => {},
      noteWorkerSeen: () => {},
      removeEndedRequestsForSession: async () => [],
      archiveSettledRequest: async () => {},
      remoteStopResolved: async () => {},
      stopFile: botStopsFile(dir, () => {}),
      syncRemoteEvents: () => {},
    })
    expect(reconciler.reconcileRemoteActiveWork()).toBeNull()
  })

  it('does not let launchRequest steal handoff settlement when a queued handoff finishes during launch persistence', async () => {
    const bridge = createFakeBridge()
    const running = new Set<string>()
    const workStates = new Map<
      string,
      {
        status: 'running' | 'ready'
        permissionCount: number
        error: string | null
        lastTurnEndedAt: number | null
        lastTurnReason?: 'end_turn'
        workPending: boolean
      }
    >()
    const entryUpdates: Array<{ status?: string; summary?: string | null }> = []
    let seq = 1
    vi.mocked(bridge.createWorkSession).mockImplementation(async () => {
      const sessionId = `work-${seq++}`
      running.add(sessionId)
      workStates.set(sessionId, {
        status: 'running',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: null,
        workPending: false,
      })
      return { sessionId, branch: null }
    })
    vi.mocked(bridge.isSessionRunning).mockImplementation((sid) => running.has(sid))
    vi.mocked(bridge.workState!).mockImplementation((sid) => workStates.get(sid) ?? null)
    vi.mocked(bridge.updateHandoffEntry).mockImplementation((_sid, _entryId, changes) => {
      entryUpdates.push({ status: changes.status, summary: changes.summary })
    })

    const manager = new BotManager({
      userDataPath: dir,
      hostName: () => 'Local Mac',
      platform: 'darwin',
      projects: () => [{ path: '/Users/dev/app', name: 'app', missing: false, lastOpenedAt: 0 }],
      agents: () => [fakeAgent('claude-code', 'Claude Code')],
      settings: () => makeHostSettings(),
      sessions: bridge,
      emit: () => {},
      log: () => {},
      now: () => clock,
      reportDebounceMs: 10,
    })
    managers.push(manager)
    await manager.load()
    const bot = await manager.create({
      name: 'Race Bot',
      handle: 'race-bot',
      agentId: 'claude-code',
      chatLevel: 'commands',
      grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'commands' }],
      limits: { ...DEFAULT_BOT_LIMITS, maxConcurrent: 1 },
    })

    const blocker = await manager.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: '/Users/dev/app',
      title: 'Blocker',
      prompt: 'Hold slot',
    })
    const queued = await manager.handoff({
      botId: bot.id,
      sessionId: 'caller-session',
      text: 'Queued job',
    })
    expect(queued.status).toBe('queued')

    // Pause the queued launch right after createWorkSession assigns the session, while
    // launchRequest is awaiting emitBotChanged, then finish the turn concurrently.
    let pausedEmit!: () => void
    const emitPaused = new Promise<void>((resolve) => {
      pausedEmit = resolve
    })
    let releaseEmit!: () => void
    const emitGate = new Promise<void>((resolve) => {
      releaseEmit = resolve
    })
    let queuedSessionId: string | null = null
    const origCreate = vi.mocked(bridge.createWorkSession).getMockImplementation()!
    vi.mocked(bridge.createWorkSession).mockImplementationOnce(async (params) => {
      const created = await origCreate(params)
      queuedSessionId = created.sessionId
      const origEmitBotChanged = (
        manager as unknown as { emitBotChanged: (b: unknown) => Promise<void> }
      ).emitBotChanged.bind(manager)
      vi.spyOn(
        manager as unknown as { emitBotChanged: (b: unknown) => Promise<void> },
        'emitBotChanged',
      ).mockImplementationOnce(async (b) => {
        pausedEmit()
        await emitGate
        return origEmitBotChanged(b)
      })
      return created
    })

    clock += 1_000
    running.delete(blocker.sessionId!)
    workStates.set(blocker.sessionId!, {
      status: 'ready',
      permissionCount: 0,
      error: null,
      lastTurnEndedAt: clock,
      lastTurnReason: 'end_turn',
      workPending: false,
    })
    await manager.onLocalSessionUpdate({
      sessionId: blocker.sessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: clock,
      lastTurnReason: 'end_turn',
      workPending: false,
    })

    await emitPaused
    expect(queuedSessionId).toBeTruthy()
    vi.mocked(bridge.readLatestReply).mockResolvedValueOnce('Fast result')

    clock += 1_000
    running.delete(queuedSessionId!)
    workStates.set(queuedSessionId!, {
      status: 'ready',
      permissionCount: 0,
      error: null,
      lastTurnEndedAt: clock,
      lastTurnReason: 'end_turn',
      workPending: false,
    })
    const finishPromise = manager.onLocalSessionUpdate({
      sessionId: queuedSessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: clock,
      lastTurnReason: 'end_turn',
      workPending: false,
    })
    releaseEmit()
    await finishPromise

    // finishRequest settled the handoff itself (not stolen by launchRequest), and launchRequest
    // did not overwrite the settled entry back to 'sent'.
    expect(vi.mocked(bridge.deliverReport)).toHaveBeenCalledWith(
      'caller-session',
      expect.any(String),
      expect.objectContaining({
        handoff: expect.objectContaining({ status: 'completed', result: 'Fast result' }),
      }),
    )
    expect(entryUpdates.at(-1)).toEqual({ status: 'completed', summary: 'Fast result' })
  })
})

describe('cancelling remote work while the host reconnects', () => {
  it.each(['late reply', 'summary', 'reconnect'])(
    'recognizes a cancelled dispatch after timeout from a %s',
    async (via) => {
      const host = {
        online: true,
        dispatch: async (): Promise<BotRemoteAnswer> => ({
          ok: false,
          code: 'timeout',
          message: 'Timed out.',
        }),
      }
      const hostId = 'remote-1'
      const sessionId = 'remote-delayed'
      const state = {
        status: 'running',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: null,
        workPending: false,
      }
      let visible = false
      const { manager, remoteCalls } = setupRemoteBot(async (call) => {
        if (call.kind === 'find_request_session' && visible) {
          return { ok: true, data: { sessionId, createdAt: clock, state } }
        }
        if (call.kind === 'session_state') return { ok: true, data: state }
        return { ok: true, data: null }
      }, host)
      const { botId, request } = await dispatchRemoteWork(manager)
      expect(request.status).toBe('waiting_host')
      await manager.cancelRequest(request.id)
      visible = true
      if (via === 'late reply') {
        await manager.onLateRemoteDispatchResult({
          hostId,
          botId,
          requestId: request.id,
          data: { sessionId },
        })
      } else if (via === 'summary') {
        await manager.onRemoteEvent({
          kind: 'session_update',
          hostId,
          botId,
          botRequestId: request.id,
          sessionId,
          ...state,
        })
      } else {
        await manager.onRemoteEvent({ kind: 'host_online', hostId, hostName: 'Remote PC' })
      }
      expect((await manager.workOf(botId, request.id))[0]?.status).toBe('cancelled')
      expect(remoteCalls.filter((call) => call.kind === 'stop_session')).toMatchObject([
        { hostId, sessionId },
      ])
    },
  )

  it.each(['dispatch', 'lookup after timeout', 'initial lookup'])(
    'stops the new session without reviving the request when %s returns late',
    async (late) => {
      const reply = Promise.withResolvers<void>()
      const waiting = Promise.withResolvers<void>()
      const session = { sessionId: 'remote-late', branch: 'bot/late', worktree: true }
      const state = {
        status: 'running',
        permissionCount: 0,
        error: null,
        lastTurnEndedAt: null,
        workPending: false,
      }
      let dispatched = false
      const host = {
        online: false,
        dispatch: async (): Promise<BotRemoteAnswer> => {
          dispatched = true
          if (late !== 'dispatch') return { ok: false, code: 'timeout', message: 'Timed out.' }
          waiting.resolve()
          await reply.promise
          return { ok: true, data: session }
        },
      }
      const { manager, remoteCalls } = setupRemoteBot(async (call) => {
        if (call.kind === 'find_request_session' && (dispatched || late === 'initial lookup')) {
          waiting.resolve()
          await reply.promise
          return { ok: true, data: { ...session, createdAt: clock, state } }
        }
        if (call.kind === 'session_state') return { ok: true, data: state }
        return { ok: true, data: null }
      }, host)
      const { botId, request } = await dispatchRemoteWork(manager)
      expect(request.status).toBe('waiting_host')
      host.online = true
      const reconnect = manager.onRemoteEvent({
        kind: 'host_online',
        hostId: 'remote-1',
        hostName: 'Remote PC',
      })
      try {
        await waiting.promise
        expect(await manager.cancelRequest(request.id)).toMatchObject({
          status: 'cancelled',
          sessionId: null,
        })
      } finally {
        reply.resolve()
        await reconnect
      }
      expect((await manager.workOf(botId, request.id))[0]?.status).toBe('cancelled')
      expect(remoteCalls.filter((call) => call.kind === 'dispatch_session')).toHaveLength(
        late === 'initial lookup' ? 0 : 1,
      )
      expect(remoteCalls.filter((call) => call.kind === 'stop_session')).toMatchObject([
        { hostId: 'remote-1', sessionId: session.sessionId },
      ])
    },
  )
})

describe('remote stops outlive the cancelled attempt', () => {
  const connected = { kind: 'host_online', hostId: 'remote-1', hostName: 'Remote PC' } as const

  async function cancelOffline() {
    const stopped: string[] = []
    const state = {
      status: 'running',
      permissionCount: 0,
      error: null,
      lastTurnEndedAt: null,
      workPending: false,
    }
    let seq = 0
    const host = {
      online: true,
      paired: true,
      dispatch: async (): Promise<BotRemoteAnswer> => ({
        ok: true,
        data: { sessionId: `remote-sess-${++seq}`, branch: null, worktree: false },
      }),
    }
    const start = () =>
      setupRemoteBot(async (call) => {
        if (!host.paired) {
          return { ok: false, code: 'offline', unpaired: true, message: 'No longer paired.' }
        }
        if (!host.online) return { ok: false, code: 'offline', message: 'Offline.' }
        if (call.kind === 'session_state') return { ok: true, data: state }
        if (call.kind === 'find_request_session') {
          // An older peer may still return the original session during a retry.
          return { ok: true, data: { sessionId: 'remote-sess-1', createdAt: clock, state } }
        }
        if (call.kind === 'stop_session') stopped.push(call.sessionId)
        return { ok: true, data: null }
      }, host).manager
    const manager = start()
    const { botId, request } = await createBotWithRunningRemoteWork(manager)
    host.online = false
    await manager.onRemoteEvent({ kind: 'host_offline', hostId: connected.hostId })
    expect((await manager.cancelRequest(request.id)).status).toBe('cancelled')
    return { manager, botId, id: request.id, host, start, stopped }
  }

  it('archives immediately on cleanup and still stops the session on reconnect', async () => {
    const { manager, id, host, stopped } = await cancelOffline()
    const { requests } = await manager.cleanupRequests([id])
    expect(requests).toMatchObject([{ id, archivedAt: clock }])
    host.online = true
    await manager.onRemoteEvent(connected)
    expect(stopped).toEqual(['remote-sess-1'])
  })

  it('deletes immediately and delivers the stop after a restart without restoring work', async () => {
    const { manager, id, host, start, stopped, botId } = await cancelOffline()
    expect((await manager.deleteRequests([id])).deletedRequestIds).toEqual([id])
    expect(await manager.workOf(botId)).toEqual([])
    await manager.dispose()
    const restored = start()
    await restored.load()
    host.online = true
    await restored.onRemoteEvent(connected)
    await vi.waitFor(() => expect(stopped).toEqual(['remote-sess-1']))
    await restored.onRemoteEvent(connected)
    expect(stopped).toEqual(['remote-sess-1'])
    expect(await restored.workOf(botId)).toEqual([])
  })

  it('queues a retry offline, rejects the old receipt and stops only the old session', async () => {
    const { manager, id, host, stopped, botId } = await cancelOffline()
    expect(await manager.retryPending(id)).toMatchObject({
      status: 'waiting_host',
      sessionId: null,
      ignoredRemoteSessionIds: ['remote-sess-1'],
    })
    await manager.onLateRemoteDispatchResult({
      hostId: connected.hostId,
      botId,
      requestId: id,
      data: { sessionId: 'remote-sess-1' },
    })
    expect((await manager.workOf(botId, id))[0]?.status).toBe('waiting_host')
    host.online = true
    await manager.onRemoteEvent(connected)
    await manager.onRemoteEvent(connected)
    expect((await manager.workOf(botId, id))[0]).toMatchObject({
      status: 'running',
      sessionId: 'remote-sess-2',
    })
    expect(stopped).toEqual(['remote-sess-1'])
  })

  it('keeps a late dispatch receipt after deletion even without a session id at cancel', async () => {
    const host = {
      online: true,
      dispatch: async (): Promise<BotRemoteAnswer> => ({
        ok: false,
        code: 'timeout',
        message: 'Timed out.',
      }),
    }
    const { manager, remoteCalls } = setupRemoteBot(async (call) => {
      if (call.kind === 'session_state') return { ok: true, data: { status: 'running' } }
      return { ok: true, data: null }
    }, host)
    const { botId, request } = await dispatchRemoteWork(manager)
    expect(request.status).toBe('waiting_host')
    await manager.cancelRequest(request.id)
    await manager.deleteRequests([request.id])
    await manager.onLateRemoteDispatchResult({
      hostId: connected.hostId,
      botId,
      requestId: request.id,
      data: { sessionId: 'late' },
    })
    expect(remoteCalls.filter((call) => call.kind === 'stop_session')).toMatchObject([
      { sessionId: 'late' },
    ])
    expect(await manager.workOf(botId)).toEqual([])
  })

  it('stops a timed-out attempt identified only after its replacement started', async () => {
    let attempts = 0
    const host = {
      online: true,
      dispatch: async (): Promise<BotRemoteAnswer> =>
        ++attempts === 1
          ? { ok: false, code: 'timeout', message: 'Timed out.' }
          : { ok: true, data: { sessionId: 'replacement', branch: null, worktree: false } },
    }
    const { manager, remoteCalls } = setupRemoteBot(async (call) => {
      if (!host.online) return { ok: false, code: 'offline', message: 'Offline.' }
      if (call.kind === 'session_state') return { ok: true, data: { status: 'running' } }
      return { ok: true, data: null }
    }, host)
    const { botId, request } = await dispatchRemoteWork(manager)
    host.online = false
    await manager.onRemoteEvent({ kind: 'host_offline', hostId: connected.hostId })
    await manager.cancelRequest(request.id)
    expect((await manager.retryPending(request.id)).status).toBe('waiting_host')
    host.online = true
    await manager.onRemoteEvent(connected)
    const current = () => manager.workOf(botId, request.id)
    expect((await current())[0]?.sessionId).toBe('replacement')
    for (const sessionId of ['replacement', 'original']) {
      await manager.onLateRemoteDispatchResult({
        hostId: connected.hostId,
        botId,
        requestId: request.id,
        data: { sessionId },
      })
    }
    expect(remoteCalls.filter((call) => call.kind === 'stop_session')).toMatchObject([
      { sessionId: 'original' },
    ])
    expect((await current())[0]?.sessionId).toBe('replacement')
  })

  it.each(['unpaired', 'expired'])('retires a stop when %s', async (reason) => {
    const { manager, host, stopped } = await cancelOffline()
    if (reason === 'unpaired') {
      host.paired = false
      await manager.onRemoteEvent(connected)
      host.paired = true
    } else {
      clock += 31 * 24 * 60 * 60 * 1000
    }
    host.online = true
    await manager.onRemoteEvent(connected)
    expect(stopped).toEqual([])
  })
})
