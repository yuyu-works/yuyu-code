import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostToMain } from '@shared/host-control'
import type { HostBridgeTarget } from '@shared/host-dispatch'
import { APP_PAUSED } from '@shared/host-reach'
import { SessionDispatcher } from '../session-dispatcher'
import { requireReachable } from '../unreachable-host'
import { stillAway } from '../bots/bot-targets'
import { BridgeCalls } from './bridge-calls'
import { mainPausedCheck } from './main-paused'
import { HOST_BRIDGE_CALL_TIMEOUT_MS, HOST_BRIDGE_DISCOVERY_TIMEOUT_MS } from './timings'

const LAPTOP: HostBridgeTarget = {
  hostId: 'laptop',
  name: 'Laptop',
  platform: 'darwin',
  online: true,
  self: false,
  projects: [{ path: '/work/app', name: 'app' }],
  agents: [],
  load: null,
}

// An app's main process as the system reads it, before and after memory ran out.
const RUNNING = 0x1404410
const SUSPENDED = RUNNING | 0x1000

function setUp(main: { flags: number | null } = { flags: RUNNING }) {
  const sent: Extract<HostToMain, { callId: number }>[] = []
  const lateBotTargets = vi.fn()
  const lateDispatch = vi.fn(async () => {})
  const lateHandoff = vi.fn(async () => {})
  const calls = new BridgeCalls({
    send: (message) => sent.push(message as (typeof sent)[number]),
    log: () => {},
    lateDispatch,
    lateHandoff,
    lateBotTargets,
    lateTargets: (data, hostsOnly) => dispatcher.lateTargets(data, hostsOnly),
    mainPaused: mainPausedCheck(
      '/addon.node',
      4321,
      () => {},
      () => ({ flags: (pid) => (pid === 4321 ? main.flags : null) }),
    ),
  })
  const dispatcher: SessionDispatcher = new SessionDispatcher({
    userDataPath: '/nowhere',
    platform: 'linux',
    hostId: () => 'local',
    hostName: () => 'Local',
    projects: () => [],
    agents: () => [],
    localWorkingSessions: () => 0,
    sessionTitle: () => 'Origin',
    recordDelegation: async () => ({ entryId: 'e1' }),
    deliverRemoteReport: async () => {},
    createLocalSession: async () => {
      throw new Error('unexpected local session')
    },
    log: () => {},
    bridge: (call) => calls.callHost(call),
  })
  return { sent, calls, dispatcher, lateBotTargets, lateDispatch, lateHandoff }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('BridgeCalls', () => {
  it.each([false, true])('keeps a single SSH wake out of full lists (late: %s)', async (late) => {
    const { sent, calls, lateBotTargets } = setUp()
    const list = calls.callBots({ kind: 'list_targets' })
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    expect(await list).toMatchObject({ ok: false, code: 'timeout' })
    const wake = calls.callBots({ kind: 'list_targets', retryHostId: 'laptop' })
    await vi.advanceTimersByTimeAsync(
      late ? HOST_BRIDGE_CALL_TIMEOUT_MS : HOST_BRIDGE_DISCOVERY_TIMEOUT_MS,
    )
    const single = { ok: true, data: [LAPTOP] } as const
    calls.botResult(sent[1]!.callId, single)
    expect(await wake).toMatchObject(late ? { ok: false, code: 'timeout' } : single)
    expect(lateBotTargets).not.toHaveBeenCalled()
    calls.botResult(sent[0]!.callId, { ok: true, data: ['all'] })
    expect(lateBotTargets).toHaveBeenCalledWith(['all'])
  })

  it('waits for a cold Bot handoff and adopts a late receipt once by request id', async () => {
    const { sent, calls, lateHandoff, lateDispatch } = setUp()
    const start = (requestId: string) =>
      calls.callBots({
        kind: 'agent_handoff',
        hostId: 'laptop',
        payload: {
          requestId,
          botId: 'bot-helper',
          sourceSessionId: 'caller',
          sourceHostId: 'local',
          text: 'Check',
          callerLevel: 'read',
          origin: 'owner',
          chain: [],
          fromBotId: null,
        },
      })
    const first = start('ho-first')
    await vi.advanceTimersByTimeAsync(46_000)
    const answer = { ok: true, data: { handoffId: 'ho-remote', botId: 'bot-helper' } } as const
    calls.botResult(sent[0]!.callId, answer)
    expect(await first).toEqual(answer)
    expect(lateHandoff).not.toHaveBeenCalled()

    const second = start('ho-second')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await second).toMatchObject({ ok: false, code: 'timeout' })
    calls.botResult(sent[1]!.callId, answer)
    calls.botResult(sent[1]!.callId, answer)
    expect(lateHandoff).toHaveBeenCalledExactlyOnceWith('laptop', 'ho-second', answer.data)
    expect(lateDispatch).not.toHaveBeenCalled()
  })

  it('does not adopt late partial target lists as full results', async () => {
    const { sent, calls, dispatcher, lateBotTargets } = setUp()
    const late = vi.spyOn(dispatcher, 'lateTargets')
    const bot = calls.callBots({ kind: 'list_targets', detail: 'projects' })
    const workflow = calls.callHost({ kind: 'list_targets', detail: 'workflow' })
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    await Promise.all([bot, workflow])
    calls.botResult(sent[0]!.callId, { ok: true, data: [LAPTOP] })
    calls.hostResult(sent[1]!.callId, { ok: true, data: [LAPTOP] })
    expect(lateBotTargets).not.toHaveBeenCalled()
    expect(late).not.toHaveBeenCalled()
  })

  it('keeps an earlier full list eligible after a hosts-only Bot reply', async () => {
    const { sent, calls, lateBotTargets } = setUp()
    const full = calls.callBots({ kind: 'list_targets' })
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    expect(await full).toMatchObject({ ok: false, code: 'timeout' })
    const hosts = calls.callBots({ kind: 'list_targets', detail: 'hosts' })
    calls.botResult(sent[1]!.callId, { ok: true, data: [] })
    expect(await hosts).toEqual({ ok: true, data: [] })
    calls.botResult(sent[0]!.callId, { ok: true, data: [LAPTOP] })
    expect(lateBotTargets).toHaveBeenCalledExactlyOnceWith([LAPTOP])
  })

  it('takes a list that comes after its limit, so computers read right at once', async () => {
    const { sent, calls, dispatcher } = setUp()
    const listing = dispatcher.listTargets()
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    expect(await listing).toHaveLength(1)
    expect(dispatcher.targetsUnanswered).toBe(true)

    calls.hostResult(sent[0]!.callId, { ok: true, data: [LAPTOP] })
    expect(dispatcher.targetsUnanswered).toBe(false)
    // The next question goes unanswered again: what the late answer told is still known.
    const again = dispatcher.resolveHost('Laptop')
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    expect(await again).toMatchObject({ hostId: 'laptop', online: true, stale: true })
  })

  it('drops a late list once a newer one was answered', async () => {
    const { sent, calls, lateBotTargets } = setUp()
    const first = calls.callBots({ kind: 'list_targets' })
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    expect(await first).toMatchObject({ ok: false, code: 'timeout' })
    const second = calls.callBots({ kind: 'list_targets' })
    calls.botResult(sent[1]!.callId, { ok: true, data: ['new'] })
    expect(await second).toEqual({ ok: true, data: ['new'] })
    calls.botResult(sent[0]!.callId, { ok: true, data: ['old'] })
    expect(lateBotTargets).not.toHaveBeenCalled()
  })

  it('says that macOS paused the app once its main process was suspended', async () => {
    const main: { flags: number | null } = { flags: RUNNING }
    const { sent, calls, dispatcher } = setUp(main)
    const known = dispatcher.listTargets()
    calls.hostResult(sent[0]!.callId, { ok: true, data: [LAPTOP] })
    await known

    main.flags = SUSPENDED
    const asked = dispatcher.resolveHost('Laptop')
    const work = calls.callBots({ kind: 'list_targets' })
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    const laptop = await asked
    expect(laptop).toMatchObject({ online: true, stale: true, paused: true })
    expect(() => requireReachable(laptop)).toThrow(APP_PAUSED)
    const answer = await work
    expect(answer).toMatchObject({ ok: false, code: 'timeout', paused: true })
    expect(answer.ok ? '' : stillAway('Laptop', answer.message).message).toMatch(/macOS paused/)

    // It goes on, and only then stops answering for another reason.
    main.flags = RUNNING
    const again = dispatcher.resolveHost('Laptop')
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    expect(await again).toMatchObject({ stale: true })
    expect((await again).paused).toBeUndefined()
  })

  it('says it of a computer it never got to know, too', async () => {
    const { dispatcher } = setUp({ flags: SUSPENDED })
    const asked = expect(dispatcher.resolveHost('Laptop')).rejects.toThrow(APP_PAUSED)
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    await asked
  })

  it('answers as before where the flags cannot be read', async () => {
    const load = vi.fn((): never => {
      throw new Error('no addon')
    })
    const log = vi.fn()
    const check = mainPausedCheck('/addon.node', 4321, log, load)
    expect([check(), check()]).toEqual([false, false])
    expect(load).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledTimes(1)
    expect(mainPausedCheck(null, 4321, log, load)()).toBe(false)
    expect(load).toHaveBeenCalledTimes(1)

    const { calls } = setUp({ flags: null })
    const listing = calls.callBots({ kind: 'list_targets' })
    await vi.advanceTimersByTimeAsync(HOST_BRIDGE_DISCOVERY_TIMEOUT_MS)
    expect(await listing).toEqual({
      ok: false,
      code: 'timeout',
      message: 'Remote Bot bridge timed out after 10000 ms (list_targets).',
    })
  })

  it('answers what still waits when the host stops', async () => {
    const { calls } = setUp()
    const listing = calls.callHost({ kind: 'list_targets' })
    calls.stop()
    expect(await listing).toMatchObject({ ok: false, code: 'offline' })
  })
})
