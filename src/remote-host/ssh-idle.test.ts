import { afterEach, describe, expect, it, vi } from 'vitest'
import { SshIdleMonitor, isActiveRemoteSession, isBusyRemoteTerminal } from './ssh-idle'

afterEach(() => {
  vi.useRealTimers()
})

function trackWork() {
  const disconnected = vi.fn()
  const monitor = new SshIdleMonitor({
    timeoutMs: () => 5_000,
    isOnline: () => true,
    hasExternalWork: () => false,
    probeRemoteBusy: async () => ({ sessions: [], terminals: [] }),
    onIdleDisconnect: disconnected,
  })
  monitor.onConnected(false)
  function reply(method: string, params: object, result: unknown): void {
    monitor.observeRequest({ type: 'request', id: 1, method, params })
    monitor.observeIncoming({ type: 'response', id: 1, result })
  }
  return { monitor, reply, disconnected }
}

describe('SshIdleMonitor', () => {
  it('only reconciles terminals covered by the requested project', () => {
    vi.useFakeTimers()
    const { monitor, reply } = trackWork()
    const info = { id: 't', projectPath: '/a', busy: true, exitCode: null }
    monitor.observeIncoming({ type: 'event', event: { type: 'terminal.info', info } })
    reply('terminals.list', { projectPath: '/b' }, [])
    expect(monitor.hasActiveWork()).toBe(true)
    reply('terminals.list', { projectPath: '/a' }, [])
    expect(monitor.hasActiveWork()).toBe(false)

    reply('terminals.list', {}, [{ ...info, signIn: true }])
    reply('terminals.list', { projectPath: '/a' }, [])
    expect(monitor.hasActiveWork()).toBe(true)
    reply('terminals.list', {}, [])
    expect(monitor.hasActiveWork()).toBe(false)
    monitor.stop()
  })

  it('keeps a side chat active through a normal session list until completion or removal', async () => {
    vi.useFakeTimers()
    const { monitor, reply, disconnected } = trackWork()
    function side(status: string): void {
      const summary = { id: 's', status, side: { of: 'main', access: 'read', readAt: null } }
      monitor.observeIncoming({ type: 'event', event: { type: 'session.side', summary } })
    }
    side('awaiting_permission')
    reply('sessions.list', {}, [{ id: 'main', status: 'ready' }])
    expect(monitor.hasActiveWork()).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(disconnected).not.toHaveBeenCalled()
    side('ready')
    expect(monitor.hasActiveWork()).toBe(false)
    side('running')
    expect(monitor.hasActiveWork()).toBe(true)
    monitor.observeIncoming({ type: 'event', event: { type: 'session.removed', sessionId: 's' } })
    expect(monitor.hasActiveWork()).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(disconnected).toHaveBeenCalledOnce()
    monitor.stop()
  })

  it('keeps a pending side chat decision through snapshots that omit the count', () => {
    vi.useFakeTimers()
    const { monitor, reply } = trackWork()
    const session = { id: 's', status: 'ready' }
    reply('sessions.sides', { sessionId: 'main' }, { sides: [{ ...session, permissionCount: 1 }] })
    reply('sessions.open', { sessionId: 's' }, { session })
    reply('sessions.list', {}, [])
    expect(monitor.hasActiveWork()).toBe(true)
    monitor.observeIncoming({
      type: 'event',
      event: { type: 'session.side', summary: { ...session, permissionCount: 0 } },
    })
    expect(monitor.hasActiveWork()).toBe(false)
    monitor.stop()
  })

  it('only clears sessions within the scope of the list', () => {
    vi.useFakeTimers()
    const { monitor, reply } = trackWork()
    const summary = { id: 's', status: 'running', projectPath: '/a' }
    reply('sessions.create', {}, summary)
    reply('sessions.list', { projectPath: '/b' }, [])
    reply('sessions.list', { excludeArchived: true }, [])
    expect(monitor.hasActiveWork()).toBe(true)
    reply('sessions.list', { projectPath: '/a' }, [])
    expect(monitor.hasActiveWork()).toBe(false)
    monitor.stop()
  })

  it('matches an interrupted request to the reply delivered on resume', () => {
    vi.useFakeTimers()
    const { monitor } = trackWork()
    monitor.observeRequest({ type: 'request', id: 7, method: 'sessions.open' })
    monitor.onDisconnected(true)
    monitor.onConnected(true)
    const session = { id: 's', status: 'running' }
    monitor.observeIncoming({ type: 'response', id: 7, result: { session } })
    expect(monitor.hasActiveWork()).toBe(true)
    monitor.stop()
  })

  it.each([
    ['sessions.summary', 'summary'],
    ['sessions.open', 'session'],
    ['sessions.snapshot', 'session'],
  ])('reads the nested session in %s replies', (method, field) => {
    vi.useFakeTimers()
    const { monitor, reply } = trackWork()
    reply(method, { sessionId: 's' }, { [field]: { id: 's', status: 'running' } })
    expect(monitor.hasActiveWork()).toBe(true)
    reply(method, { sessionId: 's' }, { [field]: { id: 's', status: 'ready' } })
    expect(monitor.hasActiveWork()).toBe(false)
    monitor.stop()
  })

  it('ignores passive telemetry polls and disconnects once idle timeout elapses with clean probe', async () => {
    vi.useFakeTimers()
    let now = 1_000
    const disconnected = vi.fn()
    const probe = vi.fn(async () => ({ sessions: [{ id: 's1', status: 'ready' }], terminals: [] }))

    const monitor = new SshIdleMonitor({
      timeoutMs: () => 10_000,
      isOnline: () => true,
      hasExternalWork: () => false,
      probeRemoteBusy: probe,
      onIdleDisconnect: disconnected,
      now: () => now,
    })

    monitor.onConnected(false)

    // Passive host.load polls and events at t=5s and t=8s must not reset the idle clock.
    now = 5_000
    monitor.observeRequest({ type: 'request', id: 1, method: 'host.load.watch', params: {} })
    monitor.observeIncoming({ type: 'event', event: { type: 'host.load', cpu: 0.1 } })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(disconnected).not.toHaveBeenCalled()

    now = 11_000
    await vi.advanceTimersByTimeAsync(6_000)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(disconnected).toHaveBeenCalledTimes(1)
    monitor.stop()
  })

  it('defers idle disconnect while an Agent session or terminal is active and disconnects after it completes', async () => {
    vi.useFakeTimers()
    let now = 0
    const disconnected = vi.fn()
    const probe = vi.fn(async () => ({ sessions: [], terminals: [] }))

    const monitor = new SshIdleMonitor({
      timeoutMs: () => 5_000,
      isOnline: () => true,
      hasExternalWork: () => false,
      probeRemoteBusy: probe,
      onIdleDisconnect: disconnected,
      now: () => now,
    })

    monitor.onConnected(false)
    monitor.observeIncoming({
      type: 'event',
      event: { type: 'session.summary', summary: { id: 's1', status: 'running' } },
    })
    expect(monitor.hasActiveWork()).toBe(true)

    now = 12_000
    await vi.advanceTimersByTimeAsync(12_000)
    expect(disconnected).not.toHaveBeenCalled()

    // Session finishes at t=12s; idle timer now counts 5s from completion.
    monitor.observeIncoming({
      type: 'event',
      event: { type: 'session.summary', summary: { id: 's1', status: 'ready' } },
    })
    expect(monitor.hasActiveWork()).toBe(false)

    now = 15_000
    await vi.advanceTimersByTimeAsync(3_000)
    expect(disconnected).not.toHaveBeenCalled()

    now = 17_000
    await vi.advanceTimersByTimeAsync(2_000)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(disconnected).toHaveBeenCalledTimes(1)
    monitor.stop()
  })

  it('aborts idle disconnect when the pre-disconnect live probe discovers a running session or busy terminal', async () => {
    vi.useFakeTimers()
    let now = 0
    const disconnected = vi.fn()
    let remoteBusy = true
    const probe = vi.fn(async () => ({
      sessions: [],
      terminals: remoteBusy ? [{ id: 't1', busy: true, exitCode: null }] : [],
    }))

    const monitor = new SshIdleMonitor({
      timeoutMs: () => 5_000,
      isOnline: () => true,
      hasExternalWork: () => false,
      probeRemoteBusy: probe,
      onIdleDisconnect: disconnected,
      now: () => now,
    })

    monitor.onConnected(false)
    now = 5_000
    await vi.advanceTimersByTimeAsync(5_000)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(disconnected).not.toHaveBeenCalled()
    expect(monitor.hasActiveWork()).toBe(true)

    // Terminal finishes -> next idle window disconnects cleanly.
    remoteBusy = false
    monitor.observeIncoming({
      type: 'event',
      event: {
        type: 'terminal.info',
        info: { id: 't1', busy: false, exitCode: null, waiting: null, control: { kind: 'idle' } },
      },
    })
    expect(monitor.hasActiveWork()).toBe(false)
    now = 10_000
    await vi.advanceTimersByTimeAsync(5_000)
    expect(disconnected).toHaveBeenCalledTimes(1)
    monitor.stop()
  })

  it.each(['missing', 'sessions', 'terminals', 'exception', 'timeout'])(
    'waits another idle interval after an inconclusive probe (%s)',
    async (failure) => {
      vi.useFakeTimers()
      const disconnected = vi.fn()
      let attempts = 0
      const monitor = new SshIdleMonitor({
        timeoutMs: () => 5_000,
        isOnline: () => true,
        hasExternalWork: () => false,
        probeTimeoutMs: 9,
        probeRemoteBusy: async () => {
          if (++attempts > 1) return { sessions: [], terminals: [] }
          if (failure === 'sessions') return { terminals: [] }
          if (failure === 'terminals') return { sessions: [], terminals: null }
          if (failure === 'exception') throw new Error('unavailable')
          if (failure === 'timeout') return new Promise<null>(() => {})
          return null
        },
        onIdleDisconnect: disconnected,
      })
      monitor.onConnected(false)
      await vi.advanceTimersByTimeAsync(9_999)
      expect(disconnected).not.toHaveBeenCalled()
      expect(attempts).toBe(1)
      await vi.advanceTimersByTimeAsync(10)
      expect(attempts).toBe(2)
      expect(disconnected).toHaveBeenCalledOnce()
      monitor.stop()
    },
  )

  it('classifies active sessions and busy terminals accurately', () => {
    expect(isActiveRemoteSession({ status: 'running' })).toBe(true)
    expect(isActiveRemoteSession({ status: 'awaiting_permission' })).toBe(true)
    expect(isActiveRemoteSession({ status: 'ready', permissionCount: 1 })).toBe(true)
    expect(isActiveRemoteSession({ status: 'ready', permissionCount: 0 })).toBe(false)

    expect(isBusyRemoteTerminal({ busy: true, exitCode: null })).toBe(true)
    expect(isBusyRemoteTerminal({ busy: true, exitCode: 0 })).toBe(false)
    expect(isBusyRemoteTerminal({ busy: false, waiting: 'password', exitCode: null })).toBe(true)
    expect(
      isBusyRemoteTerminal({
        busy: false,
        waiting: null,
        control: { kind: 'agent' },
        exitCode: null,
      }),
    ).toBe(true)
    expect(
      isBusyRemoteTerminal({
        busy: false,
        waiting: null,
        control: { kind: 'idle' },
        exitCode: null,
      }),
    ).toBe(false)
  })
})
