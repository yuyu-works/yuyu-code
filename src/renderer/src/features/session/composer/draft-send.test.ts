import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TIMEOUT = Object.assign(new Error('No answer in time'), { code: 'timeout' })

let stored: Map<string, string>
let arrived: Set<string>
let asked: string[]

/** The modules as a start of the app loads them, over what is stored. */
async function openApp() {
  vi.resetModules()
  const [send, drafts] = await Promise.all([import('./draft-send'), import('./drafts')])
  const taken = (prompt: string, draft = 's1') => ({
    prompt,
    quotes: drafts.readDraftQuotes(draft),
    held: [],
    artifacts: [],
    browserAnnotations: [],
    delegateTarget: null,
    pending: drafts.readPendingSend(draft),
  })
  return { ...send, ...drafts, taken }
}

/** A send of `prompt` that timed out, back in its draft. */
async function timedOutSend(prompt: string) {
  const app = await openApp()
  const made = app.draftSend('s1', 's1', app.taken(prompt), ['opus'])
  app.writeDraft('s1', prompt)
  app.keepDraftSend('s1', 'other', made, TIMEOUT)
  return { app, requestId: made.pending.requestId }
}

beforeEach(() => {
  vi.useFakeTimers()
  stored = new Map()
  arrived = new Set()
  asked = []
  vi.stubGlobal('localStorage', {
    get length() {
      return stored.size
    },
    key: (index: number) => [...stored.keys()][index] ?? null,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
  vi.stubGlobal('window', {
    addEventListener: () => {},
    removeEventListener: () => {},
    kettu: {
      agents: {
        request: async (method: string, params: { requestId: string }) => {
          expect(method).toBe('sessions.checkSend')
          asked.push(params.requestId)
          return { sent: arrived.has(params.requestId) }
        },
      },
      hosts: {
        request: async (_hostId: string, method: string, params: { requestId: string }) => {
          expect(method).toBe('sessions.checkSend')
          asked.push(params.requestId)
          return { sent: arrived.has(params.requestId) }
        },
      },
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('retries a failed SSH wake only for a new computer mention', async () => {
  await openApp()
  const { addDraftHostMention, restoreDraftHostMentions } = await import('./host-mentions')
  const { useHostsStore } = await import('@renderer/stores/hosts')
  const reconnect = vi.fn(async () => ({ ok: true }))
  Object.assign(window.kettu.hosts, { reconnect })
  const host = {
    id: 'builder',
    name: 'Builder',
    platform: 'linux',
    lastOnlineAt: null,
    ssh: { startup: 'on_demand', target: 'dev@builder', port: 47821 },
    connection: { state: 'offline', sshFailure: { problem: 'failed' } },
  } as const
  useHostsStore.setState({ kept: [host] })
  const ref = {
    hostId: null,
    clientHostId: host.id,
    name: host.name,
    platform: host.platform,
    status: 'standby',
  } as const
  restoreDraftHostMentions('s1', [{ kind: 'host', id: 'h1', ...ref }])
  expect(reconnect).not.toHaveBeenCalled()
  expect(addDraftHostMention('s2', '', ref)).not.toBeNull()
  expect(reconnect).toHaveBeenCalledWith(host.id)
  await vi.advanceTimersByTimeAsync(0)
  useHostsStore.setState({
    kept: [{ ...host, connection: { ...host.connection, disconnected: true } }],
  })
  addDraftHostMention('s3', '', ref)
  expect(reconnect).toHaveBeenCalledOnce()
})

describe('a draft whose send timed out', () => {
  it('keeps a disconnected send visible as unconfirmed with the original request id', async () => {
    const app = await openApp()
    const made = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    app.writeDraft('s1', 'Ship it')
    app.keepDraftSend('s1', 'other', made, { code: 'host_offline' })
    expect(app.pendingSendStateOf('s1')).toBe('checking')
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(app.pendingSendStateOf('s1')).toBe('unconfirmed')
    expect(app.readDraft('s1')).toBe('Ship it')
    const retry = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    expect(retry.pending.requestId).toBe(made.pending.requestId)
  })

  it('is cleared once the host has the message, if it was not touched', async () => {
    const { app, requestId } = await timedOutSend('Ship it')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toEqual([requestId])
    expect(app.readDraft('s1')).toBe('Ship it')

    arrived.add(requestId)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(app.readDraft('s1')).toBe('')
    expect(app.readPendingSend('s1')).toBeNull()
    // Sent on purpose after that, the same words are a message of their own.
    expect(app.draftSend('s1', 's1', app.taken('Ship it'), ['opus']).pending.requestId).not.toBe(
      requestId,
    )
  })

  it('is cleared too for a message that went elsewhere, whose retry kept its id', async () => {
    const app = await openApp()
    const { sendOnce } = await import('@renderer/lib/send-once')
    const ids: string[] = []
    const send = (prompt: string) =>
      sendOnce({
        place: 'bot-handoff',
        hostId: 'other',
        scope: 'bot-1',
        sent: prompt,
        send: (requestId) => {
          ids.push(requestId)
          return Promise.reject(TIMEOUT)
        },
        onArrived: () => app.clearArrived('s1', app.taken(prompt)),
      }).catch(() => app.writeDraft('s1', prompt))
    await send('@dev Ship it')
    await send('@dev Ship it')
    expect(ids[1]).toBe(ids[0])
    arrived.add(ids[0]!)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(app.readDraft('s1')).toBe('')

    await send('@dev Ship it')
    expect(ids[2]).not.toBe(ids[0])
    app.writeDraft('s1', '@dev Ship it, then rest')
    arrived.add(ids[2]!)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(app.readDraft('s1')).toBe('@dev Ship it, then rest')
  })

  it('keeps every character of one the user changed, in the draft or still in its box', async () => {
    const { app, requestId } = await timedOutSend('Ship it')
    app.writeDraft('s1', 'Ship it, then rest')
    arrived.add(requestId)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(app.readDraft('s1')).toBe('Ship it, then rest')
    expect(app.readPendingSend('s1')).toBeNull()

    const second = await timedOutSend('Ship it')
    second.app.showsDraft('s1', () => 'Ship it now')
    arrived.add(second.requestId)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(second.app.readDraft('s1')).toBe('Ship it')
  })

  it.each(['', '\n\nAlso check the logs'])(
    'keeps the full side chat when the summary arrives late (added text %j)',
    async (suffix) => {
      const app = await openApp()
      const { setDraftQuotes, switchSideQuote } = await import('./draft-quotes')
      const prompt = 'Check [[quote:q1]]'
      const send = () => app.draftSend('s1', 's1', app.taken(prompt), ['opus'])
      app.writeDraft('s1', prompt)
      setDraftQuotes('s1', [
        {
          id: 'q1',
          text: 'Summary',
          side: { sessionId: 's2', name: 'Review', what: 'summary', other: 'Full chat' },
        },
      ])
      // The composer takes the quotes out of the draft before sending and restores them on failure.
      const taken = app.taken(prompt)
      setDraftQuotes('s1', [])
      const made = app.draftSend('s1', 's1', taken, ['opus'])
      const { requestId } = made.pending
      setDraftQuotes('s1', taken.quotes)
      app.keepDraftSend('s1', 'other', made, TIMEOUT)
      expect(send()).toMatchObject({ again: true, pending: { requestId } })

      switchSideQuote('s1', 'q1')
      const retry = send()
      expect.soft(retry.again).toBe(false)
      expect.soft(retry.pending.requestId).not.toBe(requestId)
      app.writeDraft('s1', prompt + suffix)
      arrived.add(requestId)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(app.readPendingSend('s1')).toBeNull()
      expect.soft(app.readDraft('s1')).toBe(prompt + suffix)
      expect(app.readDraftQuotes('s1')).toMatchObject([
        { id: 'q1', text: 'Full chat', side: { what: 'whole', other: 'Summary' } },
      ])
    },
  )

  it('is sent again under its id after a restart, and under a new one when anything changed', async () => {
    const { requestId } = await timedOutSend('Ship it')
    const app = await openApp()
    const idOf = (prompt: string, options: unknown) =>
      app.draftSend('s1', 's1', app.taken(prompt), options)
    expect(idOf('Ship it', ['opus'])).toMatchObject({ again: true, pending: { requestId } })
    for (const made of [idOf('Ship it!', ['opus']), idOf('Ship it', ['sonnet'])]) {
      expect(made.again).toBe(false)
      expect(made.pending.requestId).not.toBe(requestId)
    }

    arrived.add(requestId)
    app.watchDraftSend('s1', 'other')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(app.readDraft('s1')).toBe('')
  })

  it('is another message once one of the thread was edited in it, until that is put back', async () => {
    const { app, requestId } = await timedOutSend('Ship it')
    const send = (prompt: string) => app.draftSend('s1', 's1', app.taken(prompt), ['opus'])

    // The message had arrived, and is edited from the thread: it goes above what the draft held.
    app.setSendAside('s1', false)
    app.writeDraft('s1', 'Ship it\n\nShip it')
    for (const prompt of ['Ship it\n\nShip it', 'Ship it now', 'Ship it']) {
      const made = send(prompt)
      expect(made.again).toBe(false)
      expect(made.pending.requestId).not.toBe(requestId)
    }

    // An edit from an earlier message meanwhile keeps the first draft for Put back.
    app.setSendAside('s1', true)
    app.writeDraft('s1', 'Ship it')
    app.bringSendBack('s1', 'other')
    expect(send('Ship it')).toMatchObject({ again: true, pending: { requestId } })
  })

  it('keeps no id for a message the host refused', async () => {
    const app = await openApp()
    const made = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    app.writeDraft('s1', 'Ship it')
    app.keepDraftSend(
      's1',
      'other',
      made,
      Object.assign(new Error('No'), { code: 'invalid_params' }),
    )
    expect(app.readPendingSend('s1')).toBeNull()
    expect(asked).toEqual([])
  })

  it('strips only the returned block when the user wrote more text after a blank line', async () => {
    const onArrived = vi.fn()
    const app = await openApp()
    const made = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    app.writeDraft('s1', 'Ship it\n\nAlso check the logs')
    app.keepDraftSend('s1', 'other', made, TIMEOUT, onArrived)

    arrived.add(made.pending.requestId)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(app.readDraft('s1')).toBe('Also check the logs')
    expect(app.readPendingSend('s1')).toBeNull()
    expect(onArrived).toHaveBeenCalledWith(true)
  })

  it('strips the returned block using live box text and preserves newly added attachments', async () => {
    const app = await openApp()
    const attachments = await import('@renderer/stores/attachments')
    const sentTile = {
      key: 'a1',
      name: 'old.png',
      mimeType: 'image/png',
      bytes: 10,
      attachment: { id: 'att-1', mimeType: 'image/png', bytes: 10, name: 'old.png' },
    }
    const newTile = {
      key: 'a2',
      name: 'new.png',
      mimeType: 'image/png',
      bytes: 20,
      attachment: { id: 'att-2', mimeType: 'image/png', bytes: 20, name: 'new.png' },
    }
    const made = app.draftSend('s1', 's1', { ...app.taken('Ship it'), held: [sentTile as never] }, [
      'opus',
    ])
    attachments.setDraftAttachments('s1', [sentTile as never, newTile as never])
    app.writeDraft('s1', 'Ship it')
    app.showsDraft('s1', () => 'Ship it\n\nFollow up')
    app.keepDraftSend('s1', 'other', made, TIMEOUT)

    arrived.add(made.pending.requestId)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(app.readDraft('s1')).toBe('Follow up')
    expect(attachments.draftAttachments('s1').map((item) => item.key)).toEqual(['a2'])
  })

  it('stops polling and leaves the draft intact when an older host rejects sessions.checkSend', async () => {
    const app = await openApp()
    let calls = 0
    vi.stubGlobal('window', {
      addEventListener: () => {},
      removeEventListener: () => {},
      kettu: {
        hosts: {
          request: async () => {
            calls += 1
            throw Object.assign(new Error('Unknown method'), { code: 'unknown_method' })
          },
        },
      },
    })
    const made = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    app.writeDraft('s1', 'Ship it')
    app.keepDraftSend('s1', 'other', made, TIMEOUT)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toBe(1)
    expect(app.readDraft('s1')).toBe('Ship it')
    expect(app.readPendingSend('s1')?.requestId).toBe(made.pending.requestId)
  })

  it('checks a slow local send in the background and removes only the original block', async () => {
    const app = await openApp()
    const start = Date.now()
    const request = vi.fn(async () =>
      Date.now() - start >= 30_000 ? { sent: true } : { sent: false, pending: true },
    )
    vi.stubGlobal('window', { ...window, kettu: { ...window.kettu, agents: { request } } })
    const made = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    const onArrived = vi.fn()
    app.writeDraft('s1', 'Ship it')
    app.keepDraftSend('s1', null, made, TIMEOUT, onArrived)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(request).toHaveBeenCalledTimes(4)
    expect(app.pendingSendStateOf('s1')).toBe('unconfirmed')
    app.writeDraft('s1', 'Ship it\n\nNext message')

    await vi.advanceTimersByTimeAsync(90_000)
    expect(app.readDraft('s1')).toBe('Next message')
    expect(app.readPendingSend('s1')).toBeNull()
    expect(onArrived).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledTimes(5)
    const { requestId } = made.pending
    for (const call of request.mock.calls) {
      expect(call).toEqual(['sessions.checkSend', { scope: 's1', requestId }])
    }
  })

  it.each([
    ['Ship it', 'Ship it'],
    ['Ship it\n\nUpdated notes', 'Updated notes'],
  ])('tracks only the block returned above a newer draft: %s', async (next, expected) => {
    const app = await openApp()
    const made = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    app.writeDraft('s1', 'Ship it\n\nNotes')
    app.keepDraftSend('s1', 'other', made, TIMEOUT)
    if (next === 'Ship it') app.writeDraft('s1', '')
    app.writeDraft('s1', next)
    arrived.add(made.pending.requestId)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(app.readPendingSend('s1')).toBeNull()
    expect(app.readDraft('s1')).toBe(expected)
  })

  it('keeps retyped words between the first check after restart and a reconnect', async () => {
    const { requestId } = await timedOutSend('Ship it')
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    const app = await openApp()
    app.watchDraftSend('s1', 'other')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(app.pendingSendStateOf('s1')).toBe('unconfirmed')
    app.writeDraft('s1', '')
    app.writeDraft('s1', 'Ship it')
    arrived.add(requestId)
    app.watchDraftSend('s1', 'other')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(app.readPendingSend('s1')).toBeNull()
    expect(app.readDraft('s1')).toBe('Ship it')
  })

  it('keeps a replacement typed before closing the app even when its words match', async () => {
    const { app, requestId } = await timedOutSend('Ship it')
    app.writeDraft('s1', '')
    app.writeDraft('s1', 'Ship it')
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    const reopened = await openApp()
    expect(reopened.readPendingSend('s1')?.requestId).toBe(requestId)
    arrived.add(requestId)
    reopened.watchDraftSend('s1', 'other')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reopened.readPendingSend('s1')).toBeNull()
    expect(reopened.readDraft('s1')).toBe('Ship it')
  })

  it('restarts an exhausted receipt check on retry and joins concurrent checks', async () => {
    const app = await openApp()
    const { sendOnce } = await import('@renderer/lib/send-once')
    const ids: string[] = []
    const prompt = 'Ship it'
    app.writeDraft('s1', prompt)
    const original = app.taken(prompt)
    const clear = vi.fn(() => app.clearArrived('s1', original))
    const notify = vi.fn()
    const retry = (onArrived: () => void) =>
      sendOnce({
        place: 'preview',
        hostId: null,
        scope: 's1',
        sent: prompt,
        send: (id) => {
          ids.push(id)
          return Promise.reject(TIMEOUT)
        },
        onArrived,
      })
    await expect(retry(clear)).rejects.toBe(TIMEOUT)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(asked).toHaveLength(4)
    await expect(retry(clear)).rejects.toBe(TIMEOUT)
    await expect(retry(notify)).rejects.toBe(TIMEOUT)
    expect(new Set(ids).size).toBe(1)
    expect(asked).toHaveLength(5)
    arrived.add(ids[0]!)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(asked).toHaveLength(6)
    expect(clear).toHaveBeenCalledOnce()
    expect(notify).toHaveBeenCalledOnce()
    expect(app.readDraft('s1')).toBe('')
  })

  it('does not poll a definite send failure or a successful send', async () => {
    await openApp()
    const { sendOnce } = await import('@renderer/lib/send-once')
    const options = { place: 'preview', hostId: null, scope: 's1', sent: 'Ship it' }
    await expect(
      sendOnce({
        ...options,
        send: async () => {
          throw new Error('failed')
        },
      }),
    ).rejects.toThrow('failed')
    await sendOnce({ ...options, send: async () => true })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(asked).toEqual([])
  })

  it('keeps the short local check window for sends without a tracked draft', async () => {
    const app = await openApp()
    const { sendOnce } = await import('@renderer/lib/send-once')
    const start = Date.now()
    const request = vi.fn(async () =>
      Date.now() - start >= 30_000 ? { sent: true } : { sent: false, pending: true },
    )
    vi.stubGlobal('window', { ...window, kettu: { ...window.kettu, agents: { request } } })
    await expect(
      sendOnce({
        place: 'bot-handoff',
        hostId: null,
        scope: 'bot-1',
        sent: 'Ship it',
        send: () => Promise.reject(TIMEOUT),
        onArrived: () => app.clearArrived('s1', app.taken('Ship it')),
      }),
    ).rejects.toBe(TIMEOUT)
    await vi.advanceTimersByTimeAsync(25_000)
    app.writeDraft('s1', 'Ship it')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(app.readDraft('s1')).toBe('Ship it')
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('bounds background receipt checks even when a local send stays pending', async () => {
    const app = await openApp()
    const request = vi.fn(async () => ({ sent: false, pending: true }))
    vi.stubGlobal('window', { ...window, kettu: { ...window.kettu, agents: { request } } })
    const made = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    app.writeDraft('s1', 'Ship it')
    app.keepDraftSend('s1', null, made, TIMEOUT)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    const count = request.mock.calls.length
    expect(count).toBeGreaterThan(4)
    expect(count).toBeLessThanOrEqual(35)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(request).toHaveBeenCalledTimes(count)
    expect(app.readPendingSend('s1')).toMatchObject({
      requestId: made.pending.requestId,
      unconfirmed: true,
    })
  })

  it('stops background checks when the host is no longer processing the send', async () => {
    const app = await openApp()
    const start = Date.now()
    const request = vi.fn(async () => ({ sent: false, pending: Date.now() - start < 30_000 }))
    vi.stubGlobal('window', { ...window, kettu: { ...window.kettu, agents: { request } } })
    const made = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    app.writeDraft('s1', 'Ship it')
    app.keepDraftSend('s1', null, made, TIMEOUT)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(request).toHaveBeenCalledTimes(5)
    expect(app.readDraft('s1')).toBe('Ship it')
    expect(app.pendingSendStateOf('s1')).toBe('unconfirmed')
  })

  it('checks a remote send once on return after polling expired without sending it again', async () => {
    const { app, requestId } = await timedOutSend('Ship it')
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    expect(app.pendingSendStateOf('s1')).toBe('unconfirmed')
    arrived.add(requestId)
    const count = asked.length
    const reopened = await openApp()
    reopened.watchDraftSend('s1', 'other')
    reopened.watchDraftSend('s1', 'other')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asked.slice(count)).toEqual([requestId])
    expect(reopened.readDraft('s1')).toBe('')
    expect(reopened.readPendingSend('s1')).toBeNull()
  })

  it.each(['before', 'during'])(
    'keeps the same words typed again %s a late receipt check',
    async (when) => {
      const { app, requestId } = await timedOutSend('Ship it')
      await vi.advanceTimersByTimeAsync(40 * 60_000)
      arrived.add(requestId)
      if (when === 'during') app.watchDraftSend('s1', 'other')
      app.writeDraft('s1', '')
      app.writeDraft('s1', 'Ship it')
      if (when === 'before') app.watchDraftSend('s1', 'other')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(app.readPendingSend('s1')).toBeNull()
      expect(app.readDraft('s1')).toBe('Ship it')
    },
  )

  it('ignores a late receipt when a new send has replaced the old one', async () => {
    const { app, requestId } = await timedOutSend('Ship it')
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    arrived.add(requestId)
    app.watchDraftSend('s1', 'other')
    app.dismissPendingSend('s1')
    const next = app.draftSend('s1', 's1', app.taken('Ship it'), ['opus'])
    app.keepDraftSend('s1', 'other', next, TIMEOUT)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(app.readPendingSend('s1')?.requestId).toBe(next.pending.requestId)
    expect(app.readDraft('s1')).toBe('Ship it')
  })

  it('stops polling a local host after bounded checks, marks unconfirmed while keeping requestId for safe retry, and lets the user dismiss (#11278)', async () => {
    const app = await openApp()
    const made = app.draftSend('s1', 's1', app.taken('Ship locally'), ['opus'])
    app.writeDraft('s1', 'Ship locally')
    app.keepDraftSend('s1', null, made, TIMEOUT)

    // Bounded local checks finish well under a minute instead of polling for half an hour.
    await vi.advanceTimersByTimeAsync(25_000)
    expect(asked.length).toBeLessThanOrEqual(5)
    expect(asked.length).toBeGreaterThanOrEqual(2)
    expect(app.readDraft('s1')).toBe('Ship locally')
    expect(app.readPendingSend('s1')).toMatchObject({
      requestId: made.pending.requestId,
      unsure: true,
      unconfirmed: true,
    })

    // Retrying the same draft still reuses the original requestId so the host cannot duplicate it.
    const retried = app.draftSend('s1', 's1', app.taken('Ship locally'), ['opus'])
    expect(retried.again).toBe(true)
    expect(retried.pending.requestId).toBe(made.pending.requestId)

    // Reloading asks once without restarting the polling window.
    const countAfterGiveUp = asked.length
    const reloaded = await openApp()
    reloaded.watchDraftSend('s1', null)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(asked.slice(countAfterGiveUp)).toEqual([made.pending.requestId])
    expect(reloaded.readPendingSend('s1')).toMatchObject({
      requestId: made.pending.requestId,
      unconfirmed: true,
    })

    // Dismissing clears the stuck pending state while keeping the user's draft text intact.
    reloaded.dismissPendingSend('s1')
    expect(reloaded.readPendingSend('s1')).toBeNull()
    expect(reloaded.readDraft('s1')).toBe('Ship locally')
  })
})

describe('a timed-out send saved before remote session keys', () => {
  const host = 'a'.repeat(32)
  const other = 'b'.repeat(32)
  const draft = `kettu-host:${host}:same`
  const options = [['queue', ['example', null, []]], null, 'zh-CN']
  // Saved by the bare-ID composer. Keep the original fingerprints independent of draftSend.
  const requestId = 'synthetic-1'
  const legacy = {
    text: 'Ship it',
    attachments: [],
    pendingSend: {
      requestId,
      scope: 'same',
      message: '5d2408a39cfa9101-1c',
      options: '92f7750087f2c780-2c',
      unsure: true,
    },
  }

  async function upgrade(value = JSON.stringify(legacy)) {
    stored.set('hosts.sessions.hosts', JSON.stringify([host]))
    stored.set(`hosts.sessions:${host}`, JSON.stringify({ sessions: [{ id: 'same' }] }))
    stored.set('draft:same', value)
    const app = await openApp()
    const migration = await import('@renderer/lib/session-storage-migration')
    migration.ensureSessionStorageMigrated()
    expect(stored.get('draft:same')).toBe(value)
    expect(stored.get(`draft:${draft}`)).toBe(value)
    return { ...app, ...migration }
  }

  async function lateBotList() {
    stored.set('hosts.sessions.hosts', JSON.stringify([host]))
    stored.set(`hosts.sessions:${host}`, '{"sessions":[{"id":"regular"}]}')
    const app = await openApp()
    const migration = await import('@renderer/lib/session-storage-migration')
    migration.ensureSessionStorageMigrated()
    await migration.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
    expect(stored.get(migration.SESSION_STORAGE_MIGRATION_KEY)).toBe('1')
    expect(stored.has(`draft:${draft}`)).toBe(false)

    const { fromHost, resolveSessionHost } = await import('@renderer/lib/host')
    const chat = { sessionId: 'same' }
    const bot = { id: 'bot', handle: 'helper', chats: [chat] }
    fromHost(host, 'bots.list', { bots: [bot] })
    expect(chat.sessionId).toBe(draft)
    const botSessions = new Set([chat.sessionId])
    const finish = (probe: () => Promise<boolean | null> = async () => false) =>
      migration.finalizeSessionStorageMigration(localStorage, new Set(), probe, () => ({
        byId: {},
        layout: null,
        resolveSessionHost,
        botSessions,
        canRestoreDraft: app.canRestoreDraft,
      }))
    return { ...app, finish, fromHost }
  }

  it.each([false, true])(
    'recovers a remote Bot draft after its chat loads (old marker: %s)',
    async (marked) => {
      const attachment = {
        id: 'f1',
        name: 'file.txt',
        type: 'file',
        size: 3,
        mimeType: 'text/plain',
        sent: null,
        uri: null,
        thumb: null,
        blob: null,
      }
      const saved = { attachment, pixels: null, scaled: null, hostId: host }
      const text = 'x'.repeat(2048)
      stored.set('draft:same', JSON.stringify({ ...legacy, text, attachments: [saved] }))
      if (marked) stored.set('session-keys-migrated:v1', '1')
      const app = await lateBotList()
      const files = await import('./attachments')
      const { draftAttachments } = await import('@renderer/stores/attachments')
      files.hydrateDraftAttachments('same')
      expect(app.draftedIds().has('same')).toBe(true)
      const result = await app.finish()
      app.refreshMigratedDraft('same', draft)
      files.migrateDraftAttachments('same', draft)
      expect(app.draftedIds()).toEqual(new Set([draft]))
      expect(draftAttachments(draft)).toMatchObject([{ hostId: host, attachment }])
      expect(draftAttachments('same')).toEqual([])
      expect(app.readDraft(draft)).toBe(text)
      expect(result.restoredDrafts).toEqual([draft])
      expect(app.readDraftAttachments(draft)).toEqual([saved])
      expect(app.pendingForSend(draft)).toEqual({ ...legacy.pendingSend, scope: draft })
      expect(stored.has('draft:same')).toBe(false)
    },
  )

  it('restores computer chips into a Bot composer already showing the draft', async () => {
    const ref = { kind: 'host', id: 'h1', hostId: other, name: 'Builder', platform: 'linux' }
    const text = 'Check [[host:h1]]'
    stored.set('draft:same', JSON.stringify({ text, attachments: [], hostMentions: [ref] }))
    const app = await lateBotList()
    const { draftHostMentions } = await import('./host-mentions')
    const hide = app.showsDraft(draft, () => '')
    await app.finish()
    app.refreshMigratedDraft('same', draft)
    app.showRestoredDraft(draft, host)
    expect(app.readDraft(draft)).toBe(text)
    expect(draftHostMentions(draft)).toEqual([ref])
    hide()
  })

  it.each(['local', 'unknown', 'second host', 'edit', 'clear', 'live box'])(
    'does not claim a late Bot draft after a conflicting %s',
    async (reason) => {
      stored.set('draft:same', JSON.stringify(legacy))
      const app = await lateBotList()
      const probe = vi.fn(async () => {
        if (reason === 'local') return true
        if (reason === 'unknown') return null
        if (reason === 'live box') {
          app.showsDraft(draft, () => 'Typing')
          return false
        }
        if (reason === 'second host') {
          app.fromHost(other, 'bots.list', {
            bots: [{ id: 'bot', handle: 'other', mainSessionId: 'same' }],
          })
        } else {
          app.writeDraft(draft, 'New text')
          if (reason === 'clear') app.clearDraft(draft)
        }
        return false
      })
      await app.finish(probe)
      expect(probe).toHaveBeenCalledOnce()
      expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
      expect(stored.has(`draft:${draft}`)).toBe(false)
      if (reason === 'clear') await app.finish()
      expect(app.readDraft(draft)).toBe(reason === 'edit' ? 'New text' : '')
    },
  )

  it('does not copy a Bot draft before a fresh local check after restart', async () => {
    stored.set('draft:same', JSON.stringify(legacy))
    const app = await lateBotList()
    stored.delete('session-keys-migrated:v1')
    await app.finish(async () => null)
    const reopened = await openApp()
    expect(reopened.readDraft(draft)).toBe('')
    expect(reopened.readDraft('same')).toBe(legacy.text)
  })

  it('respects a clear before the first Bot list on a computer without a cache', async () => {
    stored.set('draft:same', JSON.stringify(legacy))
    const app = await openApp()
    app.writeDraft(draft, 'edited')
    app.clearDraft(draft)
    const reopened = await lateBotList()
    await reopened.finish()
    expect(reopened.readDraft(draft)).toBe('')
  })

  it('retries the original Bot send after its ownership guard could not be saved', async () => {
    stored.set('draft:same', JSON.stringify(legacy))
    const app = await lateBotList()
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.startsWith('session-keys-unassigned-send:')) throw new Error('Quota exceeded')
      stored.set(key, value)
    })
    await app.finish()
    blocked.mockRestore()
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    await app.finish()
    expect(app.pendingForSend(draft)?.requestId).toBe(requestId)
  })

  it('keeps a Bot attachment on its original host if the chat owner disagrees', async () => {
    const attachments = [{ hostId: other, attachment: { id: 'f1' } }]
    const raw = JSON.stringify({ text: 'Notes', attachments })
    stored.set('draft:same', raw)
    const app = await lateBotList()
    await app.finish()
    expect(app.readDraft(draft)).toBe('')
    expect(stored.get('draft:same')).toBe(raw)
  })

  it.each(['scoped write', 'original removal'])(
    'finishes a migrated send after a restart just after the %s',
    async (cut) => {
      const app = await upgrade()
      let snapshot: Map<string, string> | undefined
      const capture = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
        stored.set(key, value)
        if (cut === 'scoped write' && key === `draft:${draft}`) snapshot ??= new Map(stored)
      })
      const remove = vi.spyOn(localStorage, 'removeItem').mockImplementation((key) => {
        stored.delete(key)
        if (cut === 'original removal' && key === 'draft:same') snapshot ??= new Map(stored)
      })
      await app.finalizeSessionStorageMigration(localStorage, new Set())
      capture.mockRestore()
      remove.mockRestore()
      stored = snapshot!
      const reopened = await openApp()
      const migration = await import('@renderer/lib/session-storage-migration')
      migration.ensureSessionStorageMigrated()
      await migration.finalizeSessionStorageMigration(localStorage, new Set())
      expect(reopened.pendingForSend(draft)?.requestId).toBe(requestId)
      expect(stored.has('draft:same')).toBe(false)
    },
  )

  it('checks the bare scope but only retries the same message on the confirmed host', async () => {
    const app = await upgrade()
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
    expect(stored.has('draft:same')).toBe(false)
    const request = vi.fn(async () => {
      throw Object.assign(new Error('Unknown method'), { code: 'unknown_method' })
    })
    vi.stubGlobal('window', { ...window, kettu: { ...window.kettu, hosts: { request } } })
    app.watchDraftSend(draft, host)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(request.mock.calls).toEqual([[host, 'sessions.checkSend', { scope: 'same', requestId }]])
    expect(app.pendingSendStateOf(draft)).toBe('unconfirmed')

    const reloaded = await openApp()
    const taken = reloaded.taken(reloaded.readDraft(draft), draft)
    const retry = reloaded.draftSend(draft, draft, taken, options)
    expect(retry).toMatchObject({ again: true, pending: { requestId, scope: draft } })
    // A removed quote held for undo does not change the old, plain message.
    const unused = { ...taken, quotes: [{ id: 'q1', text: 'Removed' }] }
    expect(reloaded.draftSend(draft, draft, unused, options).pending.requestId).toBe(requestId)
    const elsewhere = `kettu-host:${other}:same`
    for (const changed of [
      reloaded.draftSend(elsewhere, elsewhere, taken, options),
      reloaded.draftSend(draft, draft, { ...taken, prompt: 'Ship it!' }, options),
      reloaded.draftSend(draft, draft, taken, [options[0], null, 'en']),
    ]) {
      expect(changed.again).toBe(false)
      expect(changed.pending.requestId).not.toBe(requestId)
    }
  })

  it('keeps the request id of a saved message quoting an ordinary passage', async () => {
    const { fingerprint } = await import('@shared/pending-send')
    const text = 'Check [[quote:q1]]'
    const message = fingerprint([text, [], [], [], [], null])
    const app = await upgrade(
      JSON.stringify({
        ...legacy,
        text,
        quotes: [{ id: 'q1', text: 'The original passage' }],
        pendingSend: { ...legacy.pendingSend, message },
      }),
    )
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
    const taken = app.taken(app.readDraft(draft), draft)
    expect(taken.quotes).toHaveLength(1)
    expect(app.draftSend(draft, draft, taken, options).pending.requestId).toBe(requestId)
  })

  it('compares the saved file record, even if its tile got a new key', async () => {
    const attachment = {
      id: 'file-1',
      name: 'memo.txt',
      type: 'file' as const,
      size: 3,
      mimeType: 'text/plain',
      sent: null,
      uri: null,
      thumb: null,
      blob: null,
    }
    const app = await upgrade(
      JSON.stringify({
        ...legacy,
        attachments: [{ attachment, pixels: null, scaled: null, hostId: host }],
        pendingSend: { ...legacy.pendingSend, message: 'f0e51f0f7c75767b-24' },
      }),
    )
    await app.finalizeSessionStorageMigration(localStorage, new Set())
    const { hydrateDraftAttachments } = await import('./attachments')
    const { draftAttachments } = await import('@renderer/stores/attachments')
    hydrateDraftAttachments(draft)
    const [tile] = draftAttachments(draft)
    expect(tile.attachment).toEqual(attachment)
    const taken = app.taken(app.readDraft(draft), draft)
    const same = { ...taken, held: [{ ...tile, key: 'reopened' }] }
    const replacement = { ...attachment, id: 'file-2' }
    const changed = { ...taken, held: [{ ...tile, attachment: replacement }] }
    expect(app.draftSend(draft, draft, same, options).pending.requestId).toBe(requestId)
    expect(app.draftSend(draft, draft, changed, options).pending.requestId).not.toBe(requestId)
  })

  it('does not claim the bare send while local ownership is unknown or shared', async () => {
    const app = await upgrade()
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => null)
    expect(app.readPendingSend(draft)).toBeNull()
    await app.finalizeSessionStorageMigration(localStorage, new Set(['same']))
    app.watchDraftSend(draft, host)
    expect(asked).toEqual([])
    expect(app.readDraft(draft)).toBe(legacy.text)
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    const taken = app.taken(legacy.text, draft)
    expect(app.draftSend(draft, draft, taken, options).pending.requestId).not.toBe(requestId)

    // The original may have come from the remote. A local pane cannot claim it either.
    const local = await openApp()
    arrived.add(requestId)
    local.watchDraftSend('same', null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toEqual([])
    expect(local.readPendingSend('same')).toBeNull()
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    const fresh = local.draftSend('same', 'same', local.taken(legacy.text, 'same'), options)
    expect(fresh.pending.requestId).not.toBe(requestId)
    local.keepDraftSend('same', null, fresh, TIMEOUT)
    const reopened = await openApp()
    const retry = reopened.draftSend('same', 'same', reopened.taken(legacy.text, 'same'), options)
    expect(retry).toMatchObject({ again: true, pending: { requestId: fresh.pending.requestId } })
  })

  it.each(['same', `kettu-host:${other}:same`])(
    'checks live session %s added while waiting for the archived lookup',
    async (id) => {
      const app = await upgrade()
      const byId: Record<string, { id: string }> = { [draft]: { id: draft } }
      await app.finalizeSessionStorageMigration(
        localStorage,
        new Set(),
        async () => {
          byId[id] = { id }
          return false
        },
        () => ({ byId, layout: null, resolveSessionHost: () => host }),
      )
      app.watchDraftSend('same', null)
      app.watchDraftSend(draft, host)
      expect(asked).toEqual([])
      expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
      expect(stored.get(`draft:${draft}`)).toBe(JSON.stringify(legacy))
      expect(app.readPendingSend('same')).toBeNull()
      expect(app.readPendingSend(draft)).toBeNull()
    },
  )

  it('respects a local answer learned before it reaches the session list', async () => {
    const app = await upgrade()
    const { learnLocalSessions, learnSessionHosts, resolveSessionHost } =
      await import('@renderer/lib/host')
    learnSessionHosts(host, ['same'])
    expect(resolveSessionHost('same')).toBe(host)
    await app.finalizeSessionStorageMigration(
      localStorage,
      new Set(),
      async () => {
        learnLocalSessions(['same'])
        return false
      },
      () => ({ byId: { [draft]: { id: draft } }, layout: null, resolveSessionHost }),
    )
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    expect(app.readPendingSend(draft)).toBeNull()
  })

  it.each([false, true])(
    'rejects a conflicting list reply before either host is listed (first host known: %s)',
    async (known) => {
      const app = await upgrade()
      const { learnSessionHosts, resolveSessionHost } = await import('@renderer/lib/host')
      if (known) learnSessionHosts(host, ['same'])
      await app.finalizeSessionStorageMigration(
        localStorage,
        new Set(),
        async () => {
          learnSessionHosts(other, ['same'])
          return false
        },
        () => ({ byId: {}, layout: null, resolveSessionHost }),
      )
      expect(resolveSessionHost('same')).toBe(known ? undefined : other)
      expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
      expect(stored.get(`draft:${draft}`)).toBe(JSON.stringify(legacy))
      expect(app.readPendingSend(draft)).toBeNull()
    },
  )

  it('checks late remote evidence even when local routing wins and the cache was empty', async () => {
    stored.set('hosts.sessions.hosts', '[]')
    stored.set('draft:same', JSON.stringify(legacy))
    const app = await openApp()
    const { learnLocalSessions, learnSessionHosts, resolveSessionHost } =
      await import('@renderer/lib/host')
    expect(app.readPendingSend('same')).toEqual(legacy.pendingSend)
    learnSessionHosts(other, ['same'])
    learnLocalSessions(['same'])
    expect(resolveSessionHost('same')).toBeNull()
    arrived.add(requestId)
    app.watchDraftSend('same', null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toEqual([])
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    const next = app.draftSend('same', 'same', app.taken(legacy.text, 'same'), options)
    expect(next.pending.requestId).not.toBe(requestId)
  })

  it('rechecks a migrated request on reopen before asking for a receipt', async () => {
    const app = await upgrade()
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
    const copy = stored.get(`draft:${draft}`)
    const reopened = await openApp()
    const { learnSessionHosts } = await import('@renderer/lib/host')
    expect(reopened.readPendingSend(draft)?.requestId).toBe(requestId)
    learnSessionHosts(other, ['same'])
    arrived.add(requestId)
    reopened.watchDraftSend(draft, host)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toEqual([])
    expect(stored.get(`draft:${draft}`)).toBe(copy)
    expect(reopened.readPendingSend(draft)?.requestId).toBe(requestId)
    expect(reopened.pendingForSend(draft)).toBeNull()
    expect(reopened.pendingSendStateOf(draft)).toBeNull()
    const next = reopened.draftSend(draft, draft, reopened.taken(legacy.text, draft), options)
    expect(next.pending.requestId).not.toBe(requestId)
    expect((await openApp()).pendingForSend(draft)).toBeNull()
  })

  it('does not turn a retried legacy ID into a local send or clear it on a late reply', async () => {
    stored.set('draft:same', JSON.stringify(legacy))
    const app = await openApp()
    const { learnSessionHosts } = await import('@renderer/lib/host')
    const retry = app.draftSend('same', 'same', app.taken(legacy.text, 'same'), options)
    expect(retry.again).toBe(true)
    arrived.add(requestId)
    app.keepDraftSend('same', null, retry, TIMEOUT)
    const saved = stored.get('draft:same')
    learnSessionHosts(other, ['same'])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toEqual([requestId])
    expect(app.readPendingSend('same')).toBeNull()
    expect(app.readDraft('same')).toBe(legacy.text)
    expect(stored.get('draft:same')).toBe(saved)
  })

  it('keeps a new local request when another host later reports the same ID', async () => {
    const app = await openApp()
    const first = app.draftSend('same', 'same', app.taken(legacy.text, 'same'), options)
    app.writeDraft('same', legacy.text)
    app.keepDraftSend('same', null, first, TIMEOUT)
    const reopened = await openApp()
    const { learnSessionHosts } = await import('@renderer/lib/host')
    learnSessionHosts(other, ['same'])
    const retry = reopened.draftSend('same', 'same', reopened.taken(legacy.text, 'same'), options)
    expect(retry).toMatchObject({ again: true, pending: { requestId: first.pending.requestId } })
  })

  it('keeps both sends unclaimed through a failed lookup and an archived match', async () => {
    const app = await upgrade()
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => {
      throw TIMEOUT
    })
    expect(app.hasPendingSessionStorageMigration()).toBe(true)
    expect(app.readPendingSend('same')).toBeNull()
    expect(app.readPendingSend(draft)).toBeNull()
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => true)
    expect(app.hasPendingSessionStorageMigration()).toBe(false)
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    expect(stored.get(`draft:${draft}`)).toBe(JSON.stringify(legacy))
    const reopened = await openApp()
    expect(reopened.readPendingSend('same')).toBeNull()
    expect(reopened.readPendingSend(draft)).toBeNull()
  })

  it('does not migrate a later local send if a restart recreates the copy', async () => {
    const app = await upgrade()
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => null)
    const pendingSend = { ...legacy.pendingSend, requestId: 'later-local' }
    const later = JSON.stringify({ ...legacy, pendingSend })
    stored.set('draft:same', later)
    stored.delete(`draft:${draft}`)
    app.migrateSessionStorage(localStorage)
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
    expect(stored.get('draft:same')).toBe(later)
    expect(app.readPendingSend('same')).toEqual(pendingSend)
    expect(app.readPendingSend(draft)).toBeNull()
  })

  it('does not assign a send when a second host matches on restart', async () => {
    const app = await upgrade()
    stored.set('hosts.sessions.hosts', JSON.stringify([host, other]))
    stored.set(`hosts.sessions:${other}`, JSON.stringify({ sessions: [{ id: 'same' }] }))
    app.migrateSessionStorage(localStorage)
    await app.finalizeSessionStorageMigration(localStorage, new Set())
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    expect(app.readPendingSend(draft)).toBeNull()
    expect(app.readPendingSend(`kettu-host:${other}:same`)).toBeNull()
  })

  it('rechecks ownership if a scoped session appears during the local probe', async () => {
    const app = await upgrade()
    await app.finalizeSessionStorageMigration(localStorage, new Set(), async () => {
      stored.set('hosts.sessions.hosts', JSON.stringify([host, other]))
      const sessions = [{ id: `kettu-host:${other}:same` }]
      stored.set(`hosts.sessions:${other}`, JSON.stringify({ sessions }))
      return false
    })
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    expect(app.readPendingSend(draft)).toBeNull()
  })

  it('keeps both drafts if the remote copy changed before confirmation', async () => {
    const app = await upgrade()
    const edited = JSON.stringify({ ...legacy, text: 'Later edit' })
    stored.set(`draft:${draft}`, edited)
    await app.finalizeSessionStorageMigration(localStorage, new Set())
    expect(stored.get('draft:same')).toBe(JSON.stringify(legacy))
    expect(stored.get(`draft:${draft}`)).toBe(edited)
  })
})

describe('interrupted remote draft migration', () => {
  const host = 'a'.repeat(32)
  const scoped = `kettu-host:${host}:s1`
  const text = 'x'.repeat(2048)
  const original = JSON.stringify({ text, attachments: [] })

  async function start() {
    const app = await openApp()
    const migration = await import('@renderer/lib/session-storage-migration')
    migration.ensureSessionStorageMigrated()
    const finish = () =>
      migration.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
    return { ...app, ...migration, finish }
  }

  function cacheSession() {
    stored.set('hosts.sessions.hosts', JSON.stringify([host]))
    stored.set(`hosts.sessions:${host}`, JSON.stringify({ sessions: [{ id: 's1' }] }))
  }

  function savePane(sessionId: string) {
    const view = { kind: 'session', sessionId, projectPath: `kettu-host:${host}:/app` }
    stored.set('view:v1', JSON.stringify({ layout: { root: { kind: 'pane', view } } }))
  }

  beforeEach(() => {
    stored.set('draft:s1', original)
  })

  it.each(['quota', 'silent drop', 'short read'])(
    'retries an unverified copy after a %s',
    async (failure) => {
      cacheSession()
      const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
        if (value.length <= 1024 || failure === 'short read') stored.set(key, value)
        else if (failure === 'quota') throw new DOMException('Storage full', 'QuotaExceededError')
      })
      const read = vi.spyOn(localStorage, 'getItem').mockImplementation((key) => {
        const value = stored.get(key)
        if (failure === 'short read' && key === `draft:${scoped}`)
          return value?.slice(0, 512) ?? null
        return value ?? null
      })
      const app = await start()
      const result = await app.finish()
      blocked.mockRestore()
      read.mockRestore()
      expect(result.finalized).toBe(false)
      expect(app.hasPendingSessionStorageMigration()).toBe(true)
      expect(stored.has(app.SESSION_STORAGE_MIGRATION_KEY)).toBe(false)
      expect(stored.get('draft:s1')).toBe(original)
      if (failure !== 'short read') expect(stored.has(`draft:${scoped}`)).toBe(false)

      const reopened = await start()
      expect((await reopened.finish()).finalized).toBe(true)
      expect(reopened.readDraft(scoped)).toBe(text)
      expect(stored.has('draft:s1')).toBe(false)
    },
  )

  it('retains the owner if the only pane closes while a copy is waiting for space', async () => {
    savePane('s1')
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (value.length <= 1024) stored.set(key, value)
    })
    const app = await start()
    stored.delete('view:v1')
    expect((await app.finish()).finalized).toBe(false)
    blocked.mockRestore()
    const reopened = await start()
    expect(reopened.readDraft(scoped)).toBe(text)
  })

  it('recovers when the only remote pane was rewritten just before exit', async () => {
    savePane('s1')
    let snapshot: Map<string, string> | undefined
    const capture = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      stored.set(key, value)
      if (key === 'view:v1') snapshot ??= new Map(stored)
    })
    await start()
    capture.mockRestore()
    expect(snapshot?.get('view:v1')).toContain(scoped)
    stored = snapshot!
    const reopened = await start()
    await reopened.finish()
    expect(reopened.readDraft(scoped)).toBe(text)
    expect(stored.has('draft:s1')).toBe(false)
  })

  it('recovers a missed draft from a scoped pane even after the old completion marker', async () => {
    savePane(scoped)
    stored.set('session-keys-migrated:v1', '1')
    const app = await start()
    await app.finish()
    expect(app.readDraft(scoped)).toBe(text)
  })

  it('skips host session caches on restart once the draft copy list is empty', async () => {
    cacheSession()
    const app = await start()
    expect((await app.finish()).finalized).toBe(true)
    expect(stored.get('session-draft-copies:v1')).toBe('{}')

    vi.resetModules()
    const reopened = await import('@renderer/lib/session-storage-migration')
    const read = vi.spyOn(localStorage, 'getItem')
    expect(reopened.migrateSessionStorage(localStorage)).toBe(false)
    expect(read).not.toHaveBeenCalledWith(expect.stringMatching(/^hosts\.sessions:/))
    expect(reopened.hasUnresolvedDrafts(localStorage)).toBe(false)
  })

  it.each(['edit', 'clear'])('respects a user %s of the copy before restart', async (action) => {
    cacheSession()
    const app = await start()
    expect(app.readDraft(scoped)).toBe(text)
    if (action === 'clear') app.clearDraft(scoped)
    else app.writeDraft(scoped, 'Later edit')
    app.flushDraft(scoped)
    const reopened = await start()
    await reopened.finish()
    expect(reopened.readDraft(scoped)).toBe(action === 'clear' ? '' : 'Later edit')
  })
})

describe('session card drafts (#11326)', () => {
  it('persists non-secret question, plan, and form drafts across remounts and isolates by session and request', async () => {
    const app = await openApp()
    app.writeCardDraft(
      's1',
      'req-q1',
      {
        kind: 'question',
        step: 1,
        review: false,
        drafts: [
          { choices: [0], text: '' },
          { choices: [], text: 'Use PostgreSQL' },
        ],
      },
      new Set(),
    )
    app.writeCardDraft('s1', 'req-plan', {
      kind: 'plan',
      chosen: 'exit-plan-auto',
      note: 'Add migration rollback',
    })
    app.writeCardDraft('s2', 'req-q1', {
      kind: 'question',
      step: 0,
      review: false,
      drafts: [{ choices: [2], text: 'Other session' }],
    })
    app.flushDraft('s1')
    app.flushDraft('s2')

    // Card drafts do not turn on the composer's drafted-session badge.
    expect(app.draftedIds().has('s1')).toBe(false)
    expect(app.draftedSessions()).toEqual([])

    // Reloading from localStorage restores each session and request independently.
    const reloaded = await openApp()
    expect(reloaded.readCardDraft('s1', 'req-q1')).toEqual({
      kind: 'question',
      step: 1,
      review: false,
      drafts: [
        { choices: [0], text: '' },
        { choices: [], text: 'Use PostgreSQL' },
      ],
    })
    expect(reloaded.readCardDraft('s1', 'req-plan')).toEqual({
      kind: 'plan',
      chosen: 'exit-plan-auto',
      note: 'Add migration rollback',
    })
    expect(reloaded.readCardDraft('s2', 'req-q1')).toEqual({
      kind: 'question',
      step: 0,
      review: false,
      drafts: [{ choices: [2], text: 'Other session' }],
    })
    expect(reloaded.readCardDraft('s1', 'req-other')).toBeNull()
  })

  it('keeps secret question answers in memory only and never writes them to localStorage', async () => {
    const app = await openApp()
    app.writeCardDraft(
      's1',
      'req-secret',
      {
        kind: 'question',
        step: 0,
        review: false,
        drafts: [
          { choices: [1], text: 'public-choice' },
          { choices: [], text: 'my-secret-token' },
        ],
      },
      new Set([1]),
    )
    app.flushDraft('s1')

    expect(stored.get('draft:s1') ?? '').not.toContain('my-secret-token')
    expect(app.readCardDraft('s1', 'req-secret', new Set([1]))).toEqual({
      kind: 'question',
      step: 0,
      review: false,
      drafts: [
        { choices: [1], text: 'public-choice' },
        { choices: [], text: 'my-secret-token' },
      ],
    })

    // Clearing the request clears both stored and in-memory secret text.
    app.clearCardDraft('s1', 'req-secret')
    expect(app.readCardDraft('s1', 'req-secret', new Set([1]))).toBeNull()
  })

  it('preserves card drafts when sending a composer message and cleans them on answer, withdraw, or session delete', async () => {
    const app = await openApp()
    app.writeDraft('s1', 'composer text')
    app.writeCardDraft('s1', 'req-1', { kind: 'option', winner: 'allow_once' })
    app.writeCardDraft('s1', 'req-2', {
      kind: 'form',
      values: { env: 'staging' },
    })

    // Sending a composer message clears composer text without wiping pending card drafts.
    app.clearDraft('s1')
    expect(app.readDraft('s1')).toBe('')
    expect(app.readCardDraft('s1', 'req-1')).toEqual({ kind: 'option', winner: 'allow_once' })
    expect(app.readCardDraft('s1', 'req-2')).toEqual({ kind: 'form', values: { env: 'staging' } })

    // Pruning drops withdrawn/answered requests while keeping still-pending ones.
    app.pruneCardDrafts('s1', new Set(['req-2']))
    expect(app.readCardDraft('s1', 'req-1')).toBeNull()
    expect(app.readCardDraft('s1', 'req-2')).toEqual({ kind: 'form', values: { env: 'staging' } })

    // Deleting the session clears both composer and card drafts and removes the storage entry.
    app.clearSessionDrafts('s1')
    expect(app.readCardDraft('s1', 'req-2')).toBeNull()
    expect(stored.has('draft:s1')).toBe(false)
  })
})

describe('prompt stash migration across hosts', () => {
  const key = 'kettu.prompt-stash.v1',
    scope = 'kettu-host:fixtureHost:s'
  const entry = (id: string, scopeKey: string) => ({
    id,
    text: 'saved-' + id,
    scopeKey,
    createdAt: 1,
  })
  function setup(items: ReturnType<typeof entry>[]) {
    stored.set('hosts.sessions.hosts', '["fixtureHost"]')
    stored.set('hosts.sessions:fixtureHost', '{"sessions":[{"id":"s"}]}')
    stored.set(key, JSON.stringify({ version: 1, items }))
    return () => JSON.parse(stored.get(key)!).items.map((x: { text: string }) => x.text)
  }
  beforeEach(() => {
    vi.resetModules()
    vi.doMock('@renderer/stores/account', () => ({
      useAccountStore: { getState: () => ({ status: null }), subscribe: () => {} },
    }))
  })
  afterEach(() => {
    vi.doUnmock('@renderer/stores/account')
    vi.resetModules()
  })
  it('keeps a second bare stash when an earlier scoped stash already exists', async () => {
    const saved = setup([entry('old', 's'), entry('other', scope)])
    const m = await import('@renderer/lib/session-storage-migration')
    m.migrateSessionStorage(localStorage)
    const result = await m.finalizeSessionStorageMigration(
      localStorage,
      new Set(),
      async () => false,
    )
    expect(result.finalized).toBe(true)
    expect(saved().sort()).toEqual(['saved-old', 'saved-other'])
  })
  it('keeps all 26 stashes across an unrelated removal while local lookup is pending', async () => {
    const originals = Array.from({ length: 26 }, (_, i) => entry(String(i), 's'))
    const saved = setup([entry('remove', 'other'), ...originals])
    const store = await import('@renderer/stores/prompt-stash')
    store.setBotStashSessionLookup(() => false)
    const m = await import('@renderer/lib/session-storage-migration')
    const final = m.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
    expect(store.removeStashedPrompt('remove').persisted).toBe(true)
    expect((await final).finalized).toBe(true)
    store.reloadPromptStashFromStorage()
    expect(saved().sort()).toEqual(originals.map((x) => x.text).sort())
  })
  it('keeps an unconfirmed original pending until its own copy can be written', async () => {
    const saved = setup([entry('old', 's'), entry('other', scope)])
    const m = await import('@renderer/lib/session-storage-migration')
    const put = localStorage.setItem.bind(localStorage)
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (k === key) throw new Error('quota')
      put(k, v)
    })
    m.migrateSessionStorage(localStorage)
    const finish = () =>
      m.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
    expect((await finish()).finalized).toBe(false)
    expect(saved().sort()).toEqual(['saved-old', 'saved-other'])
    blocked.mockRestore()
    expect((await finish()).finalized).toBe(true)
    expect(saved().sort()).toEqual(['saved-old', 'saved-other'])
    expect(JSON.parse(localStorage.getItem(key)!).items).toContainEqual(entryAtDestination('old'))
  })
  function entryAtDestination(id: string) {
    return { ...entry(id, scope), id: 'mig_fixtureH_' + id }
  }
})

describe('sendOnce in-flight deduplication', () => {
  it('reuses the in-flight promise and sends once when the same message is sent again before a reply', async () => {
    const { sendOnce } = await import('@renderer/lib/send-once')
    const reply = Promise.withResolvers<{ itemId: string | null }>()
    const calls: { requestId: string; again: boolean }[] = []
    const send = vi.fn((requestId: string, again: boolean) => {
      calls.push({ requestId, again })
      return reply.promise
    })
    const first = sendOnce({
      place: 'diff-ask',
      hostId: 'other',
      scope: 's1',
      sent: ['Explain this', 1],
      send,
    })
    const second = sendOnce({
      place: 'diff-ask',
      hostId: 'other',
      scope: 's1',
      sent: ['Explain this', 1],
      send,
    })
    expect(send).toHaveBeenCalledTimes(1)
    const answer = { itemId: 'q1' }
    reply.resolve(answer)
    await expect(first).resolves.toBe(answer)
    await expect(second).resolves.toBe(answer)

    const next = Promise.withResolvers<{ itemId: string | null }>()
    send.mockImplementationOnce((requestId: string, again: boolean) => {
      calls.push({ requestId, again })
      return next.promise
    })
    const again = sendOnce({
      place: 'diff-ask',
      hostId: 'other',
      scope: 's1',
      sent: ['Explain this', 1],
      send,
    })
    expect(send).toHaveBeenCalledTimes(2)
    expect(calls[1]!.requestId).not.toBe(calls[0]!.requestId)
    expect(calls[1]!.again).toBe(false)
    next.resolve({ itemId: null })
    await expect(again).resolves.toEqual({ itemId: null })
  })

  it('keeps the original request id when retried after a failed unanswered send', async () => {
    const { sendOnce } = await import('@renderer/lib/send-once')
    const firstReply = Promise.withResolvers<{ itemId: string | null }>()
    const calls: { requestId: string; again: boolean }[] = []
    const send = vi.fn((requestId: string, again: boolean) => {
      calls.push({ requestId, again })
      return calls.length === 1 ? firstReply.promise : Promise.resolve({ itemId: 'q2' })
    })
    const first = sendOnce({
      place: 'diff-ask',
      hostId: 'other',
      scope: 's1',
      sent: ['Explain this', 1],
      send,
    })
    const joined = sendOnce({
      place: 'diff-ask',
      hostId: 'other',
      scope: 's1',
      sent: ['Explain this', 1],
      send,
    })
    expect(calls).toHaveLength(1)
    firstReply.reject(TIMEOUT)
    await expect(first).rejects.toBe(TIMEOUT)
    await expect(joined).rejects.toBe(TIMEOUT)

    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: 'other',
        scope: 's1',
        sent: ['Explain this', 1],
        send,
      }),
    ).resolves.toEqual({ itemId: 'q2' })
    expect(calls).toEqual([
      { requestId: calls[0]!.requestId, again: false },
      { requestId: calls[0]!.requestId, again: true },
    ])
  })

  it('sends immediately when the content or draft revision changes while another send is in flight', async () => {
    const { sendOnce } = await import('@renderer/lib/send-once')
    const replies = [
      Promise.withResolvers<string>(),
      Promise.withResolvers<string>(),
      Promise.withResolvers<string>(),
    ]
    const ids: string[] = []
    const send = vi.fn((requestId: string) => {
      ids.push(requestId)
      return replies[ids.length - 1]!.promise
    })
    const first = sendOnce({
      place: 'diff-ask',
      hostId: 'other',
      scope: 's1',
      sent: ['Explain this', 1],
      send,
    })
    const differentText = sendOnce({
      place: 'diff-ask',
      hostId: 'other',
      scope: 's1',
      sent: ['Explain that', 1],
      send,
    })
    const differentRevision = sendOnce({
      place: 'diff-ask',
      hostId: 'other',
      scope: 's1',
      sent: ['Explain this', 2],
      send,
    })
    expect(send).toHaveBeenCalledTimes(3)
    expect(new Set(ids).size).toBe(3)
    replies[0]!.resolve('a')
    replies[1]!.resolve('b')
    replies[2]!.resolve('c')
    await expect(Promise.all([first, differentText, differentRevision])).resolves.toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('separates same-bot handoffs across hosts while deduplicating on one host', async () => {
    const { isSendInFlight, sendOnce, sendOnceKey } = await import('@renderer/lib/send-once')
    const replyA = Promise.withResolvers<string>()
    const replyB = Promise.withResolvers<string>()
    const replyLocal = Promise.withResolvers<string>()
    const replies = [replyA, replyB, replyLocal]
    const sentCalls: { hostId: string | null; requestId: string }[] = []
    const send = (hostId: string | null) =>
      vi.fn((requestId: string) => {
        sentCalls.push({ hostId, requestId })
        return replies[sentCalls.length - 1]!.promise
      })
    const payload = ['s1', 'Ship it', []]
    const sendA = send('host-a')
    const sendB = send('host-b')
    const sendLocal = send(null)

    const firstA = sendOnce({
      place: 'bot-handoff',
      hostId: 'host-a',
      scope: 'bot-1',
      sent: payload,
      send: sendA,
    })
    const secondA = sendOnce({
      place: 'bot-handoff',
      hostId: 'host-a',
      scope: 'bot-1',
      sent: payload,
      send: sendA,
    })
    const firstB = sendOnce({
      place: 'bot-handoff',
      hostId: 'host-b',
      scope: 'bot-1',
      sent: payload,
      send: sendB,
    })
    const firstLocal = sendOnce({
      place: 'bot-handoff',
      hostId: null,
      scope: 'bot-1',
      sent: payload,
      send: sendLocal,
    })

    expect(sendA).toHaveBeenCalledTimes(1)
    expect(sendB).toHaveBeenCalledTimes(1)
    expect(sendLocal).toHaveBeenCalledTimes(1)
    expect(new Set(sentCalls.map((call) => call.requestId)).size).toBe(3)
    expect(isSendInFlight(sendOnceKey('bot-handoff', 'host-a', 'bot-1', payload))).toBe(true)
    expect(isSendInFlight(sendOnceKey('bot-handoff', 'host-b', 'bot-1', payload))).toBe(true)
    expect(isSendInFlight(sendOnceKey('bot-handoff', null, 'bot-1', payload))).toBe(true)

    replyA.resolve('from-a')
    replyB.resolve('from-b')
    replyLocal.resolve('from-local')
    await expect(Promise.all([firstA, secondA, firstB, firstLocal])).resolves.toEqual([
      'from-a',
      'from-a',
      'from-b',
      'from-local',
    ])
    expect(isSendInFlight(sendOnceKey('bot-handoff', 'host-a', 'bot-1', payload))).toBe(false)
    expect(isSendInFlight(sendOnceKey('bot-handoff', 'host-b', 'bot-1', payload))).toBe(false)
    expect(isSendInFlight(sendOnceKey('bot-handoff', null, 'bot-1', payload))).toBe(false)
  })
})

describe('sendOnce retry receipt checking', () => {
  it('starts a second receipt check round when an identical retry times out after the first round exhausted', async () => {
    const { sendOnce } = await import('@renderer/lib/send-once')
    const ids: string[] = []
    const againFlags: boolean[] = []
    let draft = 'Explain this diff'
    let revision = 1
    const makeClear = (expectedRev: number) =>
      vi.fn(() => {
        if (revision !== expectedRev) return
        draft = ''
        revision += 1
      })

    const send = (requestId: string, again: boolean) => {
      ids.push(requestId)
      againFlags.push(again)
      return Promise.reject(TIMEOUT)
    }

    const firstClear = makeClear(revision)
    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: null,
        scope: 's1',
        sent: [draft, revision],
        send,
        onArrived: firstClear,
      }),
    ).rejects.toBe(TIMEOUT)

    // Exhaust the local receipt check window (4 checks over 17s).
    await vi.advanceTimersByTimeAsync(25_000)
    expect(asked).toHaveLength(4)
    expect(draft).toBe('Explain this diff')
    expect(firstClear).not.toHaveBeenCalled()

    // Retrying the exact same draft after round 1 finished reuses the requestId and starts round 2.
    const secondClear = makeClear(revision)
    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: null,
        scope: 's1',
        sent: [draft, revision],
        send,
        onArrived: secondClear,
      }),
    ).rejects.toBe(TIMEOUT)

    expect(ids).toEqual([ids[0], ids[0]])
    expect(againFlags).toEqual([false, true])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toHaveLength(5)
    expect(asked[4]).toBe(ids[0])

    // Host later confirms receipt during round 2 -> clears the unchanged draft.
    arrived.add(ids[0]!)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(draft).toBe('')
    expect(firstClear).toHaveBeenCalledTimes(1)
    expect(secondClear).toHaveBeenCalledTimes(1)

    // Confirm no extra polling happens after confirmation and a new send gets a fresh id.
    const askedAfterConfirm = asked.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(asked).toHaveLength(askedAfterConfirm)

    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: null,
        scope: 's1',
        sent: ['Explain this diff', 1],
        send: (requestId, again) => {
          ids.push(requestId)
          againFlags.push(again)
          return Promise.resolve({ itemId: null })
        },
      }),
    ).resolves.toEqual({ itemId: null })
    expect(ids[2]).not.toBe(ids[0])
    expect(againFlags[2]).toBe(false)
  })

  it('restarts receipt checks on a remote host after the full 30-minute check budget runs out', async () => {
    const { sendOnce } = await import('@renderer/lib/send-once')
    const ids: string[] = []
    let draft = 'Check preview'
    const clear = vi.fn(() => {
      draft = ''
    })

    const send = (requestId: string) => {
      ids.push(requestId)
      return Promise.reject(TIMEOUT)
    }

    await expect(
      sendOnce({
        place: 'preview-chat',
        hostId: 'other',
        scope: 's1',
        sent: [draft, 1],
        send,
        onArrived: clear,
      }),
    ).rejects.toBe(TIMEOUT)

    await vi.advanceTimersByTimeAsync(40 * 60_000)
    const firstRoundPolls = asked.length
    expect(firstRoundPolls).toBe(35)
    expect(clear).not.toHaveBeenCalled()

    await expect(
      sendOnce({
        place: 'preview-chat',
        hostId: 'other',
        scope: 's1',
        sent: [draft, 1],
        send,
        onArrived: clear,
      }),
    ).rejects.toBe(TIMEOUT)
    expect(ids[1]).toBe(ids[0])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked.length).toBe(firstRoundPolls + 1)
    expect(clear).not.toHaveBeenCalled()

    arrived.add(ids[0]!)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(asked.length).toBe(firstRoundPolls + 2)
    expect(clear).toHaveBeenCalledTimes(1)
    expect(draft).toBe('')
  })

  it('clears a restored handoff when its receipt arrives before the retry times out', async () => {
    const { sendOnce } = await import('@renderer/lib/send-once')
    const retry = Promise.withResolvers<void>()
    const send = vi.fn((_id: string, again: boolean) =>
      again ? retry.promise : Promise.reject(TIMEOUT),
    )
    const box = { text: 'Explain', warning: false }
    const submit = async (notify: () => void) => {
      const taken = box.text
      box.text = ''
      try {
        await sendOnce({
          place: 'bot-handoff',
          hostId: 'other',
          scope: 'bot-1',
          sent: ['s1', taken, []],
          send,
          onArrived: () => {
            notify()
            if (box.text === taken) box.text = ''
            box.warning = false
          },
        })
      } catch (error) {
        expect(error).toBe(TIMEOUT)
        box.text = taken
        box.warning = true
      }
    }

    const first = vi.fn()
    const second = vi.fn()
    await submit(first)
    expect(box).toEqual({ text: 'Explain', warning: true })
    const pending = submit(second)
    const id = send.mock.calls[0]![0]
    arrived.add(id)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    expect(box).toEqual({ text: '', warning: false })

    retry.reject(TIMEOUT)
    await pending
    expect(box).toEqual({ text: 'Explain', warning: true })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(box).toEqual({ text: '', warning: false })
    expect(second).toHaveBeenCalledTimes(1)
    expect(send.mock.calls).toEqual([
      [id, false],
      [id, true],
    ])
  })

  it('merges callbacks without concurrent polling when retried mid-check, and preserves edited drafts', async () => {
    const { sendOnce } = await import('@renderer/lib/send-once')
    const ids: string[] = []
    const onFirst = vi.fn()
    const onSecond = vi.fn()
    const send = (requestId: string) => {
      ids.push(requestId)
      return Promise.reject(TIMEOUT)
    }

    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: 'other',
        scope: 's1',
        sent: ['Check this', 1],
        send,
        onArrived: onFirst,
      }),
    ).rejects.toBe(TIMEOUT)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toHaveLength(1)

    // Retry before round 1 finishes: must reuse the active poll instead of starting a second loop.
    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: 'other',
        scope: 's1',
        sent: ['Check this', 1],
        send,
        onArrived: onSecond,
      }),
    ).rejects.toBe(TIMEOUT)

    expect(ids[1]).toBe(ids[0])
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toHaveLength(1)

    // Advancing to the next scheduled wait (2_000ms total) triggers only one poll.
    arrived.add(ids[0]!)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toHaveLength(2)
    expect(onFirst).toHaveBeenCalledTimes(1)
    expect(onSecond).toHaveBeenCalledTimes(1)

    // If the user edited the draft before an earlier send confirms, the new text stays intact.
    let draft = 'Old question'
    let revision = 1
    const oldIds: string[] = []
    const clearOld = () => {
      if (revision !== 1) return
      draft = ''
    }
    await expect(
      sendOnce({
        place: 'preview-chat',
        hostId: 'other',
        scope: 's2',
        sent: [draft, revision],
        send: (requestId) => {
          oldIds.push(requestId)
          return Promise.reject(TIMEOUT)
        },
        onArrived: clearOld,
      }),
    ).rejects.toBe(TIMEOUT)

    draft = 'New question typed by user'
    revision = 2
    arrived.add(oldIds[0]!)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(draft).toBe('New question typed by user')
  })

  it('does not poll on definite failure and stops checking on definite delivery without resending', async () => {
    const { sendOnce } = await import('@renderer/lib/send-once')
    const definiteError = Object.assign(new Error('Invalid request'), { code: 'invalid_params' })
    const onArrivedFail = vi.fn()
    const sendFail = vi.fn(() => Promise.reject(definiteError))

    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: 'other',
        scope: 's1',
        sent: ['Bad payload', 1],
        send: sendFail,
        onArrived: onArrivedFail,
      }),
    ).rejects.toBe(definiteError)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked).toHaveLength(0)
    expect(sendFail).toHaveBeenCalledTimes(1)
    expect(onArrivedFail).not.toHaveBeenCalled()

    // Definite delivery on retry reuses requestId, clears pending entry, stops polling, and does not resend.
    const deliveryIds: string[] = []
    const onArrivedRetry = vi.fn()
    let attempt = 0
    const sendThenDeliver = vi.fn((requestId: string) => {
      deliveryIds.push(requestId)
      attempt += 1
      return attempt === 1 ? Promise.reject(TIMEOUT) : Promise.resolve({ itemId: 'ok' })
    })

    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: 'other',
        scope: 's2',
        sent: ['Retry delivers', 1],
        send: sendThenDeliver,
        onArrived: onArrivedRetry,
      }),
    ).rejects.toBe(TIMEOUT)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toHaveLength(1)

    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: 'other',
        scope: 's2',
        sent: ['Retry delivers', 1],
        send: sendThenDeliver,
        onArrived: onArrivedRetry,
      }),
    ).resolves.toEqual({ itemId: 'ok' })
    expect(deliveryIds).toEqual([deliveryIds[0], deliveryIds[0]])
    expect(sendThenDeliver).toHaveBeenCalledTimes(2)

    arrived.add(deliveryIds[0]!)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked).toHaveLength(1)
    expect(onArrivedRetry).not.toHaveBeenCalled()
    expect(sendThenDeliver).toHaveBeenCalledTimes(2)

    // Definite failure on a retry after a prior timeout clears the pending entry and stops polling.
    const failAfterTimeoutIds: string[] = []
    let step = 0
    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: 'other',
        scope: 's3',
        sent: ['Later rejected', 1],
        send: (requestId) => {
          failAfterTimeoutIds.push(requestId)
          step += 1
          return Promise.reject(step === 1 ? TIMEOUT : definiteError)
        },
        onArrived: onArrivedFail,
      }),
    ).rejects.toBe(TIMEOUT)
    await vi.advanceTimersByTimeAsync(1_000)
    const askedBeforeDefinite = asked.length

    await expect(
      sendOnce({
        place: 'diff-ask',
        hostId: 'other',
        scope: 's3',
        sent: ['Later rejected', 1],
        send: (requestId) => {
          failAfterTimeoutIds.push(requestId)
          step += 1
          return Promise.reject(definiteError)
        },
        onArrived: onArrivedFail,
      }),
    ).rejects.toBe(definiteError)
    expect(failAfterTimeoutIds[1]).toBe(failAfterTimeoutIds[0])
    arrived.add(failAfterTimeoutIds[0]!)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked).toHaveLength(askedBeforeDefinite)
    expect(onArrivedFail).not.toHaveBeenCalled()
  })
})
