import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Patch, SessionSnapshot, ThreadEntry, UserContent } from '@shared/thread'

const hostMock = vi.hoisted(() => vi.fn())

vi.mock('@renderer/lib/host', () => ({
  host: hostMock,
  errorCode: (error: { code?: string }) => error.code,
  errorMessage: (error: Error) => error.message,
  isAnswerLost: (error: { code?: string }) => error.code === 'host_offline',
  sessionHost: () => 'mac',
}))

const SESSION = 's1'
const NOW = 1_700_000_000_000
const text = (value: string): UserContent[] => [{ type: 'text', text: value }]
const lost = Object.assign(new Error('gone'), { code: 'host_offline' })
const busy = Object.assign(new Error('busy'), { code: 'busy' })

function sentEntry(id: string, value: string, at: number): ThreadEntry {
  return { kind: 'user', id, content: text(value), at, device: { id: 'd1', name: 'Laptop' } }
}

function snapshot(
  seq: number,
  entries: ThreadEntry[],
  queue: SessionSnapshot['session']['queue'] = [],
): SessionSnapshot {
  return {
    session: {
      id: SESSION,
      agentId: 'claude-code',
      projectPath: '/project',
      acpSessionId: null,
      status: 'ready',
      title: 'Session',
      config: [],
      commands: [],
      usage: null,
      error: null,
      turnStartedAt: null,
      turnStartUsed: null,
      createdAt: 1,
      updatedAt: seq,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue,
      queuePaused: false,
      suggestion: null,
    },
    entries,
    seq,
    older: null,
    plan: null,
  }
}

describe('messages over a connection that loses answers', () => {
  const before = sentEntry('u1', 'go on', NOW - 60_000)
  let held: SessionSnapshot

  const open = async () => {
    const threads = await import('./threads')
    const { followMessage, useSentMessagesStore } = await import('./sent-messages')
    threads.keepWatched([SESSION])
    await threads.focusSession(SESSION)
    return {
      followMessage,
      ids: () => threads.useThreadsStore.getState().replicas[SESSION]?.state?.order,
      looksFor: () => SESSION in useSentMessagesStore.getState().unanswered,
      patch: (seq: number, patches: Patch[]) => {
        threads.receiveBatch({ sessionId: SESSION, seq, patches })
        vi.runAllTimers()
      },
      /** The connection is back, with the thread as the host has it now. */
      reconnect: async (now: SessionSnapshot) => {
        held = now
        threads.rewatchAll()
        await vi.advanceTimersByTimeAsync(0)
      },
    }
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    vi.resetModules()
    vi.stubGlobal('window', { kettu: { client: 'desktop' } })
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(run, 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    held = snapshot(1, [before])
    hostMock.mockImplementation((method: string) =>
      Promise.resolve(
        method === 'sessions.open' || method === 'sessions.snapshot' ? held : undefined,
      ),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('does not put back a message the thread shows before its answer is lost', async () => {
    const session = await open()
    const arrived = vi.fn()
    const message = session.followMessage(SESSION, text('go on'), { shown: true, arrived })
    expect(session.ids()).toEqual(['u1', expect.stringMatching(/^sending-/)])
    expect(arrived).not.toHaveBeenCalled()

    session.patch(2, [{ op: 'entry.add', entry: sentEntry('u2', 'go on', NOW + 1_000) }])
    expect(session.ids()).toEqual(['u1', 'u2'])
    expect(arrived.mock.calls).toEqual([[false]])

    expect(message.failed(lost)).toBe(false)
    expect(arrived).toHaveBeenCalledTimes(1)
  })

  it('finds a message put back without an answer once the thread is read again', async () => {
    const session = await open()
    const arrived = vi.fn()
    const message = session.followMessage(SESSION, text('go on'), { shown: true, arrived })
    expect(message.failed(lost)).toBe(true)
    expect(session.ids()).toEqual(['u1'])
    expect(session.looksFor()).toBe(true)

    // The same words from before the send are not it.
    await session.reconnect(snapshot(1, [before]))
    expect(arrived).not.toHaveBeenCalled()

    await session.reconnect(snapshot(4, [before, sentEntry('u2', 'go on', NOW + 1_000)]))
    expect(arrived.mock.calls).toEqual([[true]])
    expect(session.looksFor()).toBe(false)
  })

  it('finds one that a refresh of the latest page alone leaves out (#1104)', async () => {
    const session = await open()
    const arrived = vi.fn()
    const message = session.followMessage(SESSION, text('go on'), { shown: true, arrived })
    expect(message.failed(lost)).toBe(true)

    // The session went on for more than a page since.
    const later = (id: string): ThreadEntry => sentEntry(id, 'something else', NOW + 60_000)
    hostMock.mockImplementation((method: string, params: unknown) => {
      if (method === 'sessions.entry') return Promise.resolve(before)
      if (method !== 'sessions.pageWindow') return Promise.resolve(held)
      expect(params).toMatchObject({ from: 1, before: 90 })
      const entries = [sentEntry('u2', 'go on', NOW + 1_000), later('u3')]
      return Promise.resolve({ entries, older: null, newer: 60 })
    })
    await session.reconnect({ ...snapshot(90, [later('u90')]), older: 90 })
    expect(session.ids()).toEqual(['u1', 'u2', 'u3', 'u90'])
    expect(arrived.mock.calls).toEqual([[true]])
    expect(session.looksFor()).toBe(false)
  })

  async function keepPage() {
    const { useThreadsStore } = await import('./threads')
    useThreadsStore.setState(({ replicas }) => ({
      replicas: { [SESSION]: { ...replicas[SESSION]!, kept: true, status: 'loading' } },
    }))
  }

  async function identifyLaptop() {
    const { useHostsStore } = await import('./hosts')
    useHostsStore.setState({
      status: {
        self: { name: 'Laptop', deviceId: 'd1', platform: 'darwin', version: '1', model: '' },
        hosts: null,
        plainTextKey: false,
        keyFailed: false,
      },
    })
  }

  it.each(['queue', 'kept page', 'live patch'])(
    'recognizes a send on a host one second behind via a %s',
    async (source) => {
      const hostNow = NOW - 1_000
      held = { ...snapshot(1, [before]), hostNow }
      if (source === 'live patch') vi.stubGlobal('window', { kettu: { client: 'web' } })
      const session = await open()
      if (source !== 'live patch') await identifyLaptop()
      if (source === 'kept page') await keepPage()
      const message = session.followMessage(SESSION, text('go on'), { shown: source !== 'queue' })
      const ours = sentEntry('ours', 'go on', hostNow)
      if (source === 'queue') {
        const item = {
          id: 'q1',
          content: text('go on'),
          device: { id: 'd1', name: 'Laptop' },
          at: hostNow,
        }
        await session.reconnect({ ...snapshot(2, [before], [item]), hostNow })
      } else {
        if (source === 'live patch') session.patch(2, [{ op: 'entry.add', entry: ours }])
        else await session.reconnect({ ...snapshot(2, [before, ours]), hostNow })
        expect(session.ids()).toEqual(['u1', 'ours'])
      }
      expect(message.failed(lost)).toBe(false)
    },
  )

  it.each(['kept', 'ready'])('rejects a recent pre-send echo on a %s page', async (page) => {
    const session = await open()
    if (page === 'kept') await keepPage()
    const message = session.followMessage(SESSION, text('go on'), { shown: true })
    await session.reconnect(snapshot(2, [before, sentEntry('phone', 'go on', NOW - 3_000)]))
    expect(message.failed(lost)).toBe(true)
    expect(session.ids()).toEqual(['u1', 'phone'])
  })

  it('excludes entries and queue items already present at dispatch despite clock skew', async () => {
    const existing = sentEntry('recent', 'go on', NOW + 1_000)
    const queued = {
      id: 'q1',
      content: text('queued'),
      device: { id: 'd1', name: 'Laptop' },
      at: NOW + 1_000,
    }
    held = snapshot(1, [existing, before], [queued])
    const session = await open()
    const first = session.followMessage(SESSION, text('go on'), { shown: true })
    const second = session.followMessage(SESSION, text('queued'), { shown: false })
    // The tail used as the send point was taken back.
    await session.reconnect(snapshot(2, [existing], [queued]))
    expect(first.failed(lost)).toBe(true)
    expect(second.failed(lost)).toBe(true)
  })

  it('ignores another device until this computer sends the same words', async () => {
    const session = await open()
    await identifyLaptop()
    const arrived = vi.fn()
    const message = session.followMessage(SESSION, text('go on'), { shown: true, arrived })
    const device = { id: 'd2', name: 'Phone' }
    const phone = { ...sentEntry('other', 'go on', NOW - 1_000), device }
    session.patch(2, [{ op: 'entry.add', entry: phone }])
    expect(session.ids()?.at(-1)).toMatch(/^sending-/)
    await session.reconnect(
      snapshot(3, [before, phone], [{ id: 'q2', content: text('go on'), at: NOW, device }]),
    )
    expect(message.failed(lost)).toBe(true)
    expect(arrived).not.toHaveBeenCalled()
    await session.reconnect(snapshot(4, [before, phone, sentEntry('ours', 'go on', NOW + 2)]))
    expect(arrived.mock.calls).toEqual([[true]])
  })

  it('does not mistake an old kept-page message for a send after the page', async () => {
    const session = await open()
    const threads = await import('./threads')
    const arrived = vi.fn()
    threads.useThreadsStore.setState(({ replicas }) => ({
      replicas: {
        ...replicas,
        [SESSION]: { ...replicas[SESSION]!, kept: true, status: 'loading' },
      },
    }))
    const message = session.followMessage(SESSION, text('go on'), { shown: true, arrived })

    await session.reconnect(snapshot(2, [before, sentEntry('old-phone', 'go on', NOW - 60_000)]))

    expect(message.failed(lost)).toBe(true)
    expect(session.looksFor()).toBe(true)
    expect(arrived).not.toHaveBeenCalled()
  })

  it('does not treat an old message as a send when the kept page was empty', async () => {
    const session = await open()
    const threads = await import('./threads')
    const arrived = vi.fn()
    threads.useThreadsStore.setState(({ replicas }) => ({
      replicas: {
        ...replicas,
        [SESSION]: {
          ...replicas[SESSION]!,
          state: { ...replicas[SESSION]!.state!, order: [], byId: {} },
          kept: true,
          status: 'loading',
        },
      },
    }))
    const message = session.followMessage(SESSION, text('go on'), { shown: true, arrived })

    await session.reconnect(snapshot(2, [sentEntry('old-phone', 'go on', NOW - 60_000)]))

    expect(message.failed(lost)).toBe(true)
    expect(session.looksFor()).toBe(true)
    expect(arrived).not.toHaveBeenCalled()
  })

  it('finds a message that waits in the queue', async () => {
    const session = await open()
    const arrived = vi.fn()
    const message = session.followMessage(SESSION, text('then this'), { shown: false, arrived })
    expect(message.failed(lost)).toBe(true)

    const item = {
      id: 'q1',
      content: text('then this'),
      at: NOW,
      device: { id: 'd1', name: 'Mac' },
    }
    await session.reconnect(snapshot(2, [before], [item]))
    expect(arrived.mock.calls).toEqual([[true]])
  })

  it('stops looking once the draft goes again', async () => {
    const session = await open()
    const first = vi.fn()
    session.followMessage(SESSION, text('go on'), { shown: true, arrived: first }).failed(lost)
    const second = vi.fn()
    session.followMessage(SESSION, text('go on'), { shown: true, arrived: second })

    session.patch(2, [{ op: 'entry.add', entry: sentEntry('u2', 'go on', NOW + 1_000) }])
    expect(first).not.toHaveBeenCalled()
    expect(second.mock.calls).toEqual([[false]])
  })

  it('puts back a message the host refused', async () => {
    const session = await open()
    const arrived = vi.fn()
    const message = session.followMessage(SESSION, text('go on'), { shown: true, arrived })
    expect(message.failed(busy)).toBe(true)
    expect(session.ids()).toEqual(['u1'])
    expect(session.looksFor()).toBe(false)

    session.patch(2, [{ op: 'entry.add', entry: sentEntry('u2', 'go on', NOW + 1_000) }])
    expect(arrived).not.toHaveBeenCalled()
  })
})
