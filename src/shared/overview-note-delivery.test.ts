import { describe, expect, it, vi } from 'vitest'
import {
  answerOverviewPermission,
  createOverviewNoteSender,
  type OverviewNoteTransport,
} from './overview-note-delivery'

function transport(overrides: Partial<OverviewNoteTransport> = {}): OverviewNoteTransport {
  return {
    queue: vi.fn(async () => ({ itemId: 'queued-note' })),
    steer: vi.fn(async () => {}),
    sendNow: vi.fn(async () => {}),
    errorCode: () => null,
    ...overrides,
  }
}

describe('Overview permission notes', () => {
  it('keeps a note with an option that accepts it', async () => {
    const host = transport()
    const respond = vi.fn(async () => {})

    const result = await answerOverviewPermission({
      sessionId: 'session-1',
      option: { id: 'request-changes', note: true },
      note: '  Please keep the existing API.  ',
      action: 'denied',
      respond,
      transport: host,
    })

    expect(respond).toHaveBeenCalledWith('request-changes', 'Please keep the existing API.')
    expect(host.queue).not.toHaveBeenCalled()
    expect(result).toEqual({ noteError: null, retryNote: null })
  })

  it('queues a denial note and sends it now after the answer succeeds', async () => {
    const host = transport()
    const respond = vi.fn(async () => {})

    const result = await answerOverviewPermission({
      sessionId: 'session-2',
      option: { id: 'reject-once', note: false },
      note: 'Do not run that command.',
      action: 'denied',
      respond,
      transport: host,
    })

    expect(respond).toHaveBeenCalledWith('reject-once', undefined)
    expect(host.queue).toHaveBeenCalledWith(
      'session-2',
      'Do not run that command.',
      expect.any(String),
    )
    expect(host.sendNow).toHaveBeenCalledWith('session-2', 'queued-note')
    expect(host.steer).not.toHaveBeenCalled()
    expect(result).toEqual({ noteError: null, retryNote: null })
  })

  it('treats an immediately sent queued note as delivered', async () => {
    const host = transport({ queue: vi.fn(async () => ({ itemId: null })) })

    const sender = createOverviewNoteSender('session-queued', 'A note', 'allowed', host)
    await expect(sender()).resolves.toBeUndefined()

    expect(host.queue).toHaveBeenCalledOnce()
    expect(host.steer).not.toHaveBeenCalled()
    expect(host.sendNow).not.toHaveBeenCalled()
  })

  it('retries a failed denial send with the same queued item', async () => {
    const sendNow = vi
      .fn<OverviewNoteTransport['sendNow']>()
      .mockRejectedValueOnce(new Error('temporarily unavailable'))
      .mockResolvedValueOnce(undefined)
    const host = transport({ sendNow })
    const sender = createOverviewNoteSender('session-deny-retry', 'Please stop.', 'denied', host)

    await expect(sender()).rejects.toThrow('temporarily unavailable')
    await expect(sender()).resolves.toBeUndefined()

    expect(host.queue).toHaveBeenCalledOnce()
    expect(sendNow).toHaveBeenNthCalledWith(1, 'session-deny-retry', 'queued-note')
    expect(sendNow).toHaveBeenNthCalledWith(2, 'session-deny-retry', 'queued-note')
  })

  it('steers an unsupported Always allow note without interrupting the turn', async () => {
    const host = transport()
    const respond = vi.fn(async () => {})

    await answerOverviewPermission({
      sessionId: 'session-3',
      option: { id: 'allow-always', note: false },
      note: 'Use this permission only for the current task.',
      action: 'allowed',
      respond,
      transport: host,
    })

    expect(respond).toHaveBeenCalledWith('allow-always', undefined)
    expect(host.steer).toHaveBeenCalledWith('session-3', 'queued-note')
    expect(host.sendNow).not.toHaveBeenCalled()
  })

  it('steers an unsupported Allow once note without interrupting the turn', async () => {
    const host = transport()
    const respond = vi.fn(async () => {})

    await answerOverviewPermission({
      sessionId: 'session-allow-once',
      option: { id: 'allow-once', note: false },
      note: 'Continue, and keep the changes small.',
      action: 'allowed',
      respond,
      transport: host,
    })

    expect(respond).toHaveBeenCalledWith('allow-once', undefined)
    expect(host.queue).toHaveBeenCalledOnce()
    expect(host.steer).toHaveBeenCalledWith('session-allow-once', 'queued-note')
    expect(host.sendNow).not.toHaveBeenCalled()
  })

  it('uses the selected plan option note capability', async () => {
    const host = transport()
    const respond = vi.fn(async () => {})

    await answerOverviewPermission({
      sessionId: 'session-4',
      option: { id: 'approve-plan', note: false },
      note: 'Proceed with the approved plan.',
      action: 'allowed',
      respond,
      transport: host,
    })

    expect(respond).toHaveBeenCalledWith('approve-plan', undefined)
    expect(host.queue).toHaveBeenCalledOnce()
    expect(host.steer).toHaveBeenCalledOnce()
  })

  it('keeps an approval note with a plan option that accepts it', async () => {
    const host = transport()
    const respond = vi.fn(async () => {})

    const result = await answerOverviewPermission({
      sessionId: 'session-plan-note',
      option: { id: 'continue-planning', note: true },
      note: 'Clarify the migration order.',
      action: 'allowed',
      respond,
      transport: host,
    })

    expect(respond).toHaveBeenCalledWith('continue-planning', 'Clarify the migration order.')
    expect(host.queue).not.toHaveBeenCalled()
    expect(host.steer).not.toHaveBeenCalled()
    expect(result).toEqual({ noteError: null, retryNote: null })
  })

  it.each(['busy', 'restricted'])(
    'keeps an allowed note queued when steer returns %s',
    async (code) => {
      const host = transport({
        errorCode: (error) => (error instanceof Error ? error.message : null),
        steer: vi.fn(async () => {
          throw new Error(code)
        }),
      })

      const result = await answerOverviewPermission({
        sessionId: 'session-5',
        option: { id: 'allow-once', note: false },
        note: 'Please continue after this turn.',
        action: 'allowed',
        respond: vi.fn(async () => {}),
        transport: host,
      })

      expect(result).toEqual({ noteError: null, retryNote: null })
      expect(host.queue).toHaveBeenCalledOnce()
      expect(host.steer).toHaveBeenCalledOnce()
    },
  )

  it.each([
    { action: 'allowed' as const, method: 'steer' as const },
    { action: 'denied' as const, method: 'sendNow' as const },
  ])(
    'treats a queued $action note as delivered when $method returns not_found',
    async ({ action, method }) => {
      const dispatch = vi.fn(async () => {
        throw new Error('not_found')
      })
      const host = transport({
        errorCode: (error) => (error instanceof Error ? error.message : null),
        [method]: dispatch,
      })

      const result = await answerOverviewPermission({
        sessionId: `session-${action}-not-found`,
        option: { id: action, note: false },
        note: 'This was already delivered.',
        action,
        respond: vi.fn(async () => {}),
        transport: host,
      })

      expect(result).toEqual({ noteError: null, retryNote: null })
      expect(host.queue).toHaveBeenCalledOnce()
      expect(dispatch).toHaveBeenCalledOnce()
    },
  )

  it.each([
    { action: 'allowed' as const, method: 'steer' as const },
    { action: 'denied' as const, method: 'sendNow' as const },
  ])('settles a $action note retry when $method returns not_found', async ({ action, method }) => {
    const dispatch = vi
      .fn<OverviewNoteTransport['steer']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('not_found'))
    const host = transport({
      errorCode: (error) => (error instanceof Error ? error.message : null),
      [method]: dispatch,
    })
    const sender = createOverviewNoteSender(
      `session-${action}-retry-not-found`,
      'A note',
      action,
      host,
    )

    await expect(sender()).rejects.toThrow('offline')
    await expect(sender()).resolves.toBeUndefined()

    expect(host.queue).toHaveBeenCalledOnce()
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('preserves a failed note for retry without answering the permission again', async () => {
    const queue = vi
      .fn<OverviewNoteTransport['queue']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ itemId: 'retry-note' })
    const host = transport({ queue })
    const respond = vi.fn(async () => {})

    const result = await answerOverviewPermission({
      sessionId: 'session-6',
      option: { id: 'allow-once', note: false },
      note: 'Keep this note for retry.',
      action: 'allowed',
      respond,
      transport: host,
    })

    expect(result.noteError).toBeInstanceOf(Error)
    expect(result.retryNote).toBeTypeOf('function')
    expect(respond).toHaveBeenCalledOnce()
    expect(host.queue).toHaveBeenCalledOnce()

    await result.retryNote?.()

    expect(respond).toHaveBeenCalledOnce()
    expect(host.queue).toHaveBeenCalledTimes(2)
    expect(queue.mock.calls[0]?.[2]).toBe(queue.mock.calls[1]?.[2])
    expect(host.steer).toHaveBeenCalledWith('session-6', 'retry-note')
  })

  it('does not queue a note when the permission answer fails', async () => {
    const host = transport()
    const respond = vi.fn(async () => {
      throw new Error('decision rejected')
    })

    await expect(
      answerOverviewPermission({
        sessionId: 'session-7',
        option: { id: 'allow-once', note: false },
        note: 'This should stay in the field.',
        action: 'allowed',
        respond,
        transport: host,
      }),
    ).rejects.toThrow('decision rejected')

    expect(host.queue).not.toHaveBeenCalled()
  })
})
