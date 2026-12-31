import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Patch, SessionSnapshot, ThreadEntry, UserContent } from '@shared/thread'

const hostMock = vi.hoisted(() => vi.fn())
const hostAtMock = vi.hoisted(() => vi.fn())

vi.mock('@renderer/lib/host', () => ({
  host: hostMock,
  hostAt: hostAtMock,
  errorCode: (error: { code?: string }) => error.code,
  errorMessage: (error: Error) => error.message,
  sessionHost: () => 'mac',
}))

const SESSION = 's1'
const NOW = 1_700_000_000_000
const text = (value: string): UserContent[] => [{ type: 'text', text: value }]
const lost = Object.assign(new Error('gone'), { code: 'host_offline' })
const busy = Object.assign(new Error('busy'), { code: 'busy' })

function sentEntry(id: string, value: string, at: number): Extract<ThreadEntry, { kind: 'user' }> {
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
    const { sendMessage } = await import('./sent-messages')
    threads.keepWatched([SESSION])
    await threads.focusSession(SESSION)
    return {
      send(content = text('go on'), optimistic = true, revision?: string | number) {
        const reply = Promise.withResolvers<{ itemId: string | null }>()
        const arrived = vi.fn()
        hostMock.mockReturnValueOnce(reply.promise)
        const result = sendMessage({
          place: 'preview-chat',
          sessionId: SESSION,
          content,
          optimistic,
          revision,
          onArrived: arrived,
        })
        const [method, { requestId }] = hostMock.mock.lastCall!
        expect(method).toBe('sessions.queue')
        expect(requestId).toBeTruthy()
        return {
          requestId,
          arrived,
          async answer(itemId: string | null = null) {
            reply.resolve({ itemId })
            await expect(result).resolves.toEqual({ itemId })
          },
          async fail(reason = lost) {
            reply.reject(reason)
            await expect(result).rejects.toBe(reason)
            expect(arrived).not.toHaveBeenCalled()
          },
        }
      },
      ids: () => threads.useThreadsStore.getState().replicas[SESSION]?.state?.order,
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
    hostMock.mockClear()
    hostAtMock.mockReset().mockResolvedValue({ sent: false })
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

  it('shares repeated file sends only for the same method', async () => {
    await open()
    const { sendMessage } = await import('./sent-messages')
    hostMock.mockClear()
    hostMock.mockResolvedValueOnce({ itemId: 'one' }).mockResolvedValueOnce({ itemId: 'two' })
    const params = {
      place: 'preview-chat' as const,
      sessionId: SESSION,
      content: text('same'),
      optimistic: false,
    }
    const replies = await Promise.all([
      sendMessage(params),
      sendMessage({ ...params, method: 'queue-file' }),
      sendMessage({ ...params, method: 'queue-current' }),
    ])
    expect(replies.map((reply) => reply.itemId)).toEqual(['one', 'one', 'two'])
    expect(hostMock).toHaveBeenCalledTimes(2)
  })

  it('keeps a file note pending until its request receipt arrives', async () => {
    const session = await open()
    const { sendFileSelectionNote } = await import('../features/files/file-note-send')
    const onArrived = vi.fn()
    const reply = Promise.withResolvers<never>()
    hostMock.mockReturnValueOnce(reply.promise)
    const result = sendFileSelectionNote({
      sessionId: SESSION,
      path: 'a.ts',
      passage: { text: 'a', lines: [1, 1] },
      note: 'go on',
      optimistic: true,
      onArrived,
    })
    const [method, { requestId, content }] = hostMock.mock.lastCall!
    expect(method).toBe('sessions.queue')
    expect(requestId).toBeTruthy()
    session.patch(2, [{ op: 'entry.add', entry: { ...sentEntry('other', '', NOW), content } }])
    reply.reject(lost)
    await expect(result).rejects.toBe(lost)
    expect(hostAtMock).toHaveBeenCalledWith('mac', 'sessions.checkSend', {
      scope: SESSION,
      requestId,
    })
    expect(onArrived).not.toHaveBeenCalled()
    hostAtMock.mockResolvedValue({ sent: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(onArrived).toHaveBeenCalledTimes(1)
  })

  it('waits for a receipt even when the patch precedes the lost reply', async () => {
    const session = await open()
    const message = session.send()
    expect(session.ids()).toEqual(['u1', expect.stringMatching(/^sending-/)])
    session.patch(2, [{ op: 'entry.add', entry: sentEntry('u2', 'go on', NOW + 1_000) }])
    expect(session.ids()).toEqual(['u1', 'u2'])
    expect(message.arrived).not.toHaveBeenCalled()
    expect(hostAtMock).not.toHaveBeenCalled()
    await message.fail()
    expect(session.ids()).toEqual(['u1', 'u2'])
    expect(hostAtMock).toHaveBeenCalledWith('mac', 'sessions.checkSend', {
      scope: SESSION,
      requestId: message.requestId,
    })
    hostAtMock.mockResolvedValue({ sent: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(message.arrived).toHaveBeenCalledTimes(1)
  })

  it('keeps checking the receipt even when a reconnect shows the same words', async () => {
    const session = await open()
    const message = session.send()
    await message.fail()
    expect(session.ids()).toEqual(['u1'])
    await session.reconnect(snapshot(1, [before]))
    await session.reconnect(snapshot(4, [before, sentEntry('u2', 'go on', NOW + 1_000)]))
    expect(message.arrived).not.toHaveBeenCalled()
    hostAtMock.mockResolvedValue({ sent: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(message.arrived).toHaveBeenCalledTimes(1)
  })

  it('confirms a send outside the latest page without paging through history', async () => {
    const session = await open()
    const message = session.send()
    await message.fail()
    const later = sentEntry('u90', 'something else', NOW + 60_000)
    hostMock.mockImplementation((method: string) =>
      Promise.resolve(method === 'sessions.entry' ? before : held),
    )
    await session.reconnect({ ...snapshot(90, [later]), older: 90 })
    hostAtMock.mockResolvedValue({ sent: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(message.arrived).toHaveBeenCalledTimes(1)
    expect(hostMock.mock.calls.map(([method]) => method)).not.toContain('sessions.pageWindow')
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

  describe('request receipts and placeholders', () => {
    const laptop = { id: 'd1', name: 'Laptop' }
    const queued = { id: 'q1', content: text('go on'), at: NOW, device: laptop }

    it('keeps a draft when an unidentified client sees the phone one second earlier', async () => {
      const session = await open()
      const message = session.send()
      const device = { id: 'd2', name: 'Phone' }
      const phone = { ...sentEntry('phone', 'go on', NOW - 1_000), device }
      await session.reconnect(snapshot(2, [before, phone]))
      await message.fail()
    })

    it('ignores a message from the same device three minutes earlier', async () => {
      const session = await open()
      await identifyLaptop()
      const message = session.send()
      await session.reconnect(snapshot(2, [before, sentEntry('prior', 'go on', NOW - 180_000)]))
      await message.fail()
    })

    it('does not claim a previous queued message released under a new id', async () => {
      held = snapshot(1, [before], [queued])
      const session = await open()
      await identifyLaptop()
      const message = session.send(text('go on'), false)
      await session.reconnect(snapshot(2, [before, sentEntry('released', 'go on', NOW + 1)]))
      await message.fail()
    })

    it('does not let two requests share one echo', async () => {
      const session = await open()
      const a = session.send(text('go on'), true, 1)
      const b = session.send(text('go on'), true, 2)
      session.patch(2, [{ op: 'entry.add', entry: sentEntry('real', 'go on', NOW) }])
      expect(a.requestId).not.toBe(b.requestId)
      await a.answer()
      await b.fail()
      expect(session.ids()).toEqual(['u1', 'real'])
    })

    it('checks only the unanswered request after an identical send succeeded', async () => {
      const session = await open()
      const first = session.send(text('go on'), true, 1)
      const second = session.send(text('go on'), true, 2)
      await first.answer('q1')
      hostAtMock.mockImplementation(async (_host, _method, { requestId }) => ({
        sent: requestId === first.requestId,
      }))
      await second.fail()
      await session.reconnect(snapshot(2, [before], [queued]))
      await vi.advanceTimersByTimeAsync(2_000)
      expect(hostAtMock).toHaveBeenCalledTimes(2)
      for (const [, , params] of hostAtMock.mock.calls) {
        expect(params).toEqual({ scope: SESSION, requestId: second.requestId })
      }
      expect(second.arrived).not.toHaveBeenCalled()
    })

    it('removes the placeholder but keeps the draft when only the queue echoes', async () => {
      const session = await open()
      const message = session.send()
      await session.reconnect(snapshot(2, [before], [queued]))
      await message.fail()
      expect(session.ids()).toEqual(['u1'])
    })

    it('retires an accepted send from a saved page with a five second clock gap', async () => {
      const session = await open()
      await identifyLaptop()
      await keepPage()
      const message = session.send()
      await message.answer()
      const hostNow = NOW - 5_000
      await session.reconnect({
        ...snapshot(2, [before, sentEntry('ours', 'go on', hostNow)]),
        hostNow,
      })
      expect(session.ids()).toEqual(['u1', 'ours'])
    })

    it('retires an accepted send when the reader loads its ordinary older page', async () => {
      const session = await open()
      await keepPage()
      const message = session.send()
      await session.reconnect({ ...snapshot(3, [sentEntry('later', 'other', NOW + 1)]), older: 2 })
      await message.answer()
      expect(session.ids()?.at(-1)).toMatch(/^sending-/)
      const { loadOlder } = await import('./threads')
      hostMock.mockResolvedValueOnce({
        entries: [before, sentEntry('ours', 'go on', NOW)],
        older: null,
      })
      await loadOlder(SESSION)
      expect(session.ids()).toEqual(['u1', 'ours', 'later'])
    })

    it('retires an accepted row when a plugin rewrites its add in the same batch', async () => {
      const session = await open()
      const message = session.send(text('one'))
      await message.answer()
      expect(session.ids()).toEqual(['u1', expect.stringMatching(/^sending-/)])
      session.patch(2, [
        { op: 'entry.add', entry: sentEntry('ours', 'one', NOW) },
        { op: 'entry.update', id: 'ours', changes: { content: text('one two') } },
      ])
      expect(session.ids()).toEqual(['u1', 'ours'])
      const { useThreadsStore } = await import('./threads')
      expect(useThreadsStore.getState().replicas[SESSION]?.state?.byId.ours).toMatchObject({
        content: text('one two'),
      })
    })

    it('retires an accepted row when a plugin truncates its add in the same batch', async () => {
      const session = await open()
      const message = session.send(text('one'))
      await message.answer()
      expect(session.ids()).toEqual(['u1', expect.stringMatching(/^sending-/)])
      session.patch(2, [
        { op: 'entry.add', entry: sentEntry('ours', 'one', NOW) },
        { op: 'thread.truncate', id: 'ours' },
      ])
      expect(session.ids()).toEqual(['u1'])
      session.patch(3, [{ op: 'session.update', changes: { status: 'ready' } }])
      expect(session.ids()).toEqual(['u1'])
    })

    it('keeps the accepted row when an earlier open finishes before the real patch', async () => {
      const session = await open()
      await keepPage()
      const { reloadSession } = await import('./threads')
      const old = Promise.withResolvers<SessionSnapshot>()
      hostMock.mockResolvedValueOnce(undefined).mockReturnValueOnce(old.promise)
      const reading = reloadSession(SESSION)
      expect(hostMock.mock.lastCall?.[0]).toBe('sessions.open')
      const message = session.send()
      await message.answer()
      old.resolve(snapshot(1, [before]))
      await reading
      expect(session.ids()).toEqual(['u1', expect.stringMatching(/^sending-/)])
      session.patch(2, [{ op: 'entry.add', entry: sentEntry('ours', 'go on', NOW) }])
      expect(session.ids()).toEqual(['u1', 'ours'])
    })

    it('keeps the accepted row when an earlier page has the same words before its patch', async () => {
      held = { ...snapshot(1, [before]), older: 1 }
      const session = await open()
      const { loadOlder } = await import('./threads')
      const old = Promise.withResolvers<{ entries: ThreadEntry[]; older: null }>()
      hostMock.mockReturnValueOnce(old.promise)
      const reading = loadOlder(SESSION)
      const message = session.send()
      await message.answer()
      old.resolve({ entries: [sentEntry('past', 'go on', NOW - 80_000)], older: null })
      await reading
      expect(session.ids()).toEqual(['past', 'u1', expect.stringMatching(/^sending-/)])
      session.patch(2, [{ op: 'entry.add', entry: sentEntry('ours', 'go on', NOW) }])
      expect(session.ids()).toEqual(['past', 'u1', 'ours'])
    })

    it('keeps the accepted row when an unrelated history page arrives', async () => {
      held = { ...snapshot(1, [before]), older: 1 }
      const session = await open()
      const message = session.send()
      await message.answer()
      const { loadOlder } = await import('./threads')
      hostMock.mockResolvedValueOnce({
        entries: [sentEntry('past', 'different', NOW - 80_000)],
        older: null,
      })
      await loadOlder(SESSION)
      expect(session.ids()).toEqual(['past', 'u1', expect.stringMatching(/^sending-/)])
    })

    it('keeps the accepted row until a snapshot advances beyond the send point', async () => {
      const session = await open()
      const message = session.send()
      await message.answer()
      await session.reconnect(snapshot(1, [before]))
      expect(session.ids()).toEqual(['u1', expect.stringMatching(/^sending-/)])
      await session.reconnect(snapshot(2, [before, sentEntry('ours', 'go on', NOW)]))
      expect(session.ids()).toEqual(['u1', 'ours'])
    })

    it('retires only the answered request on a snapshot without a matching entry', async () => {
      const session = await open()
      const first = session.send(text('go on'), true, 1)
      const row = session.ids()?.at(-1)
      const second = session.send(text('go on'), true, 2)
      await second.answer()
      await session.reconnect(snapshot(2, [before, sentEntry('other', 'rewritten', NOW)]))
      expect(session.ids()).toEqual(['u1', 'other', row])
      await first.fail()
    })

    it('matches the answered request first when identical sends finish in reverse order', async () => {
      const session = await open()
      const first = session.send(text('go on'), true, 1)
      const row = session.ids()?.at(-1)
      const second = session.send(text('go on'), true, 2)
      await second.answer()
      session.patch(2, [{ op: 'entry.add', entry: sentEntry('ours', 'go on', NOW - 5_000) }])
      expect(session.ids()).toEqual(['u1', 'ours', row])
      await first.fail()
      expect(session.ids()).toEqual(['u1', 'ours'])
    })

    it('removes just the row for a queued reply', async () => {
      const session = await open()
      const first = session.send(text('go on'), true, 1)
      const row = session.ids()?.at(-1)
      const second = session.send(text('go on'), true, 2)
      await second.answer('q2')
      expect(session.ids()).toEqual(['u1', row])
      await first.fail()
    })

    it('uses a patch preceding both replies for only one accepted row', async () => {
      const session = await open()
      const first = session.send(text('go on'), true, 1)
      const row = session.ids()?.at(-1)
      const second = session.send(text('go on'), true, 2)
      session.patch(2, [{ op: 'entry.add', entry: sentEntry('ours', 'go on', NOW) }])
      expect(session.ids()).toEqual(['u1', 'ours', expect.stringMatching(/^sending-/)])
      await second.answer()
      await first.answer()
      expect(session.ids()).toEqual(['u1', 'ours', row])
      session.patch(3, [{ op: 'entry.add', entry: sentEntry('next', 'go on', NOW) }])
      expect(session.ids()).toEqual(['u1', 'ours', 'next'])
    })

    it('keeps two attachments with distinct ids apart', async () => {
      const session = await open()
      const withFile = (id: string): UserContent[] => [
        {
          type: 'ref',
          ref: {
            kind: 'attachment',
            attachment: {
              id,
              name: 'notes.txt',
              type: 'file',
              mimeType: null,
              uri: null,
              size: 10,
              sent: null,
              thumb: null,
              blob: null,
            },
          },
        },
      ]
      const message = session.send(withFile('a'))
      await message.answer()
      session.patch(2, [
        {
          op: 'entry.add',
          entry: { kind: 'user', id: 'other', content: withFile('b'), at: NOW, device: laptop },
        },
      ])
      expect(session.ids()?.at(-1)).toMatch(/^sending-/)
      session.patch(3, [
        {
          op: 'entry.add',
          entry: { kind: 'user', id: 'ours', content: withFile('a'), at: NOW, device: laptop },
        },
      ])
      expect(session.ids()).toEqual(['u1', 'other', 'ours'])
    })
  })

  it.each(['queue', 'kept page', 'live patch'])(
    'requires a receipt on a host one second behind even with a %s',
    async (source) => {
      const hostNow = NOW - 1_000
      held = { ...snapshot(1, [before]), hostNow }
      if (source === 'live patch') vi.stubGlobal('window', { kettu: { client: 'web' } })
      const session = await open()
      if (source !== 'live patch') await identifyLaptop()
      if (source === 'kept page') await keepPage()
      const message = session.send(text('go on'), source !== 'queue')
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
        expect(message.arrived).not.toHaveBeenCalled()
      }
      await message.fail()
      if (source !== 'queue') expect(session.ids()).toEqual(['u1', 'ours'])
      hostAtMock.mockResolvedValue({ sent: true })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(message.arrived).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['kept', 'ready'])('rejects a recent pre-send echo on a %s page', async (page) => {
    const session = await open()
    if (page === 'kept') await keepPage()
    const message = session.send()
    await session.reconnect(snapshot(2, [before, sentEntry('phone', 'go on', NOW - 3_000)]))
    await message.fail()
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
    const first = session.send()
    const second = session.send(text('queued'), false)
    // The tail used as the send point was taken back.
    await session.reconnect(snapshot(2, [existing], [queued]))
    await first.fail()
    await second.fail()
  })

  it('ignores both devices until the host confirms this request', async () => {
    const session = await open()
    await identifyLaptop()
    const message = session.send()
    const device = { id: 'd2', name: 'Phone' }
    const phone = { ...sentEntry('other', 'go on', NOW - 1_000), device }
    session.patch(2, [{ op: 'entry.add', entry: phone }])
    expect(session.ids()?.at(-1)).toMatch(/^sending-/)
    await session.reconnect(
      snapshot(3, [before, phone], [{ id: 'q2', content: text('go on'), at: NOW, device }]),
    )
    await message.fail()
    expect(message.arrived).not.toHaveBeenCalled()
    await session.reconnect(snapshot(4, [before, phone, sentEntry('ours', 'go on', NOW + 2)]))
    expect(message.arrived).not.toHaveBeenCalled()
    hostAtMock.mockResolvedValue({ sent: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(message.arrived).toHaveBeenCalledTimes(1)
  })

  it('does not mistake an old kept-page message for a send after the page', async () => {
    const session = await open()
    const threads = await import('./threads')
    threads.useThreadsStore.setState(({ replicas }) => ({
      replicas: {
        ...replicas,
        [SESSION]: { ...replicas[SESSION]!, kept: true, status: 'loading' },
      },
    }))
    const message = session.send()

    await session.reconnect(snapshot(2, [before, sentEntry('old-phone', 'go on', NOW - 60_000)]))

    await message.fail()
    expect(message.arrived).not.toHaveBeenCalled()
  })

  it('does not treat an old message as a send when the kept page was empty', async () => {
    const session = await open()
    const threads = await import('./threads')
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
    const message = session.send()

    await session.reconnect(snapshot(2, [sentEntry('old-phone', 'go on', NOW - 60_000)]))

    await message.fail()
    expect(message.arrived).not.toHaveBeenCalled()
  })

  it('waits for a receipt even if the message appears in the queue', async () => {
    const session = await open()
    const message = session.send(text('then this'), false)
    await message.fail()

    const item = {
      id: 'q1',
      content: text('then this'),
      at: NOW,
      device: { id: 'd1', name: 'Mac' },
    }
    await session.reconnect(snapshot(2, [before], [item]))
    expect(message.arrived).not.toHaveBeenCalled()
    hostAtMock.mockResolvedValue({ sent: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(message.arrived).toHaveBeenCalledTimes(1)
  })

  it('retries the same request until answered and then gives a new send its own id', async () => {
    const session = await open()
    const first = session.send()
    await first.fail()
    const retry = session.send()
    expect(retry.requestId).toBe(first.requestId)
    await retry.answer('queued')
    const next = session.send()
    expect(next.requestId).not.toBe(first.requestId)
    await next.fail()
    hostAtMock.mockResolvedValue({ sent: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(first.arrived).not.toHaveBeenCalled()
    expect(next.arrived).toHaveBeenCalledTimes(1)
  })

  it('notifies both original and retried onArrived callbacks when a retry also times out', async () => {
    const session = await open()
    const first = session.send(text('same'), false)
    await first.fail()
    const retry = session.send(text('same'), false)
    expect(retry.requestId).toBe(first.requestId)
    await retry.fail()
    hostAtMock.mockResolvedValue({ sent: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(first.arrived).toHaveBeenCalledTimes(1)
    expect(retry.arrived).toHaveBeenCalledTimes(1)
  })

  it('puts back a message the host refused without checking for a receipt', async () => {
    const session = await open()
    const message = session.send()
    await message.fail(busy)
    expect(session.ids()).toEqual(['u1'])
    session.patch(2, [{ op: 'entry.add', entry: sentEntry('u2', 'go on', NOW + 1_000) }])
    expect(hostAtMock).not.toHaveBeenCalled()
    expect(message.arrived).not.toHaveBeenCalled()
  })
})
