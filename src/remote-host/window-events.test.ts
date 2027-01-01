import { describe, expect, it, vi } from 'vitest'
import { LinkRequests } from './link-requests'
import { MAIN_ONLY_REMOTE_METHODS, type FromHosts } from '@shared/host-sessions'
import type { PortChannel } from '@shared/port-channel'
import {
  DIRECT_REQUEST_ID_BASE,
  DIRECT_SESSION_LEARNED_TYPE,
  DirectWindowEvents,
} from './window-events'

const HOST_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const HOST_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

interface FakeWindowPort {
  channel: PortChannel<FromHosts>
  sent: FromHosts[]
  closed: boolean
  emitFromWindow(data: unknown): void
  emitClose(): void
}

function makeWindowPort(): FakeWindowPort {
  let messageListener: ((data: unknown) => void) | null = null
  let closeListener: (() => void) | null = null
  const state: FakeWindowPort = {
    sent: [],
    closed: false,
    channel: {
      send: (message) => {
        state.sent.push(message)
      },
      onMessage: (listener) => {
        messageListener = listener
      },
      onClose: (listener) => {
        closeListener = listener
      },
      close: () => {
        state.closed = true
      },
    },
    emitFromWindow: (data) => messageListener?.(data),
    emitClose: () => closeListener?.(),
  }
  return state
}

describe('DirectWindowEvents direct remote RPC routing', () => {
  it('sends a tab selection to main once without broadcasting to windows', () => {
    const events = new DirectWindowEvents()
    events.setEnabled(true)
    const first = makeWindowPort()
    const second = makeWindowPort()
    events.connectWindow(1, first.channel)
    events.connectWindow(2, second.channel)
    const sent: unknown[] = []
    const event = { type: 'browser.selectTab', sessionId: 's', tabId: 'b', revision: 1, order: 2 }
    const message = { type: 'event', event }
    events.dispatch(HOST_A, message, (value) => sent.push(value))
    expect(sent).toEqual([message])
    expect(first.sent).toEqual([])
    expect(second.sent).toEqual([])
  })

  it('routes sign-in prompts through the request owner instead of broadcasting to windows', () => {
    const events = new DirectWindowEvents()
    events.setEnabled(true)
    const win = makeWindowPort()
    events.connectWindow(1, win.channel)
    const toMain = vi.fn()
    for (const type of ['agents.signInLink', 'agents.signInAuthorized']) {
      const prompt = { type: 'event', event: { type, agentId: 'codex', signInId: 'current' } }
      events.dispatch(HOST_A, prompt, toMain)
      expect(toMain).toHaveBeenLastCalledWith(prompt)
    }
    expect(win.sent).toEqual([])
    expect(MAIN_ONLY_REMOTE_METHODS.has('agents.authenticate')).toBe(true)
  })

  it('routes eligible direct RPC requests and responses directly to the asking window, bypassing main', () => {
    const forwarded: {
      hostId: string
      message: { type: 'request'; id: number; method: string; params: unknown }
    }[] = []
    const events = new DirectWindowEvents({
      forwardRequest: (hostId, message) => {
        forwarded.push({ hostId, message })
        return true
      },
    })
    events.setEnabled(true)

    const win1 = makeWindowPort()
    const win2 = makeWindowPort()
    events.connectWindow(1, win1.channel)
    events.connectWindow(2, win2.channel)

    // Both windows use the same client request id (1) simultaneously.
    win1.emitFromWindow({
      hostId: HOST_A,
      message: { type: 'request', id: 1, method: 'files.list', params: { projectPath: '/repo' } },
    })
    win2.emitFromWindow({
      kind: 'request',
      hostId: HOST_A,
      message: { type: 'request', id: 1, method: 'git.status', params: { projectPath: '/repo' } },
    })

    expect(forwarded).toHaveLength(2)
    expect(forwarded[0]!.message.id).toBeGreaterThanOrEqual(DIRECT_REQUEST_ID_BASE)
    expect(forwarded[1]!.message.id).toBe(forwarded[0]!.message.id + 1)
    expect(events.pendingRequestCount).toBe(2)

    const toMain = vi.fn()
    events.dispatch(
      HOST_A,
      { type: 'response', id: forwarded[0]!.message.id, result: { files: ['a.ts'] } },
      toMain,
    )
    events.dispatch(
      HOST_A,
      { type: 'response', id: forwarded[1]!.message.id, result: { clean: true } },
      toMain,
    )

    // Neither multi-MB response ever reaches main.
    expect(toMain).not.toHaveBeenCalled()
    expect(events.pendingRequestCount).toBe(0)

    // Each window receives only its own reply with its original client id.
    expect(win1.sent).toEqual([
      {
        kind: 'message',
        hostId: HOST_A,
        message: { type: 'response', id: 1, result: { files: ['a.ts'] } },
      },
    ])
    expect(win2.sent).toEqual([
      {
        kind: 'message',
        hostId: HOST_A,
        message: { type: 'response', id: 1, result: { clean: true } },
      },
    ])

    // Main-originated responses (id < DIRECT_REQUEST_ID_BASE) still pass through to main.
    events.dispatch(HOST_A, { type: 'response', id: 42, result: { ok: true } }, toMain)
    expect(toMain).toHaveBeenCalledTimes(1)
    expect(toMain).toHaveBeenCalledWith({ type: 'response', id: 42, result: { ok: true } })
  })

  it('delivers sessions.open and sessions.snapshot directly and sends only sessionId metadata to main', () => {
    const forwarded: { hostId: string; id: number; method: string }[] = []
    const events = new DirectWindowEvents({
      forwardRequest: (hostId, message) => {
        forwarded.push({ hostId, id: message.id, method: message.method })
        return true
      },
    })
    events.setEnabled(true)

    const win = makeWindowPort()
    events.connectWindow(1, win.channel)

    win.emitFromWindow({
      hostId: HOST_A,
      message: { type: 'request', id: 7, method: 'sessions.open', params: { sessionId: 's-open' } },
    })
    win.emitFromWindow({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 8,
        method: 'sessions.snapshot',
        params: { sessionId: 's-snap' },
      },
    })

    const toMain = vi.fn()
    const hugeEntries = [{ id: 'e1', kind: 'agent', text: 'x'.repeat(10_000) }]
    events.dispatch(
      HOST_A,
      {
        type: 'response',
        id: forwarded[0]!.id,
        result: { session: { id: 's-open' }, entries: hugeEntries },
      },
      toMain,
    )
    events.dispatch(
      HOST_A,
      {
        type: 'response',
        id: forwarded[1]!.id,
        result: { session: { id: 's-snap' }, entries: hugeEntries },
      },
      toMain,
    )

    // Window receives full payloads.
    expect(win.sent).toEqual([
      {
        kind: 'message',
        hostId: HOST_A,
        message: {
          type: 'response',
          id: 7,
          result: { session: { id: 's-open' }, entries: hugeEntries },
        },
      },
      {
        kind: 'message',
        hostId: HOST_A,
        message: {
          type: 'response',
          id: 8,
          result: { session: { id: 's-snap' }, entries: hugeEntries },
        },
      },
    ])

    // Main receives ONLY lightweight session-id notices, never thread entries.
    expect(toMain).toHaveBeenCalledTimes(2)
    expect(toMain).toHaveBeenNthCalledWith(1, {
      type: DIRECT_SESSION_LEARNED_TYPE,
      hostId: HOST_A,
      sessionId: 's-open',
    })
    expect(toMain).toHaveBeenNthCalledWith(2, {
      type: DIRECT_SESSION_LEARNED_TYPE,
      hostId: HOST_A,
      sessionId: 's-snap',
    })

    // A raw peer wire message trying to spoof direct-session-learned is dropped.
    toMain.mockClear()
    events.dispatch(
      HOST_A,
      { type: DIRECT_SESSION_LEARNED_TYPE, hostId: HOST_B, sessionId: 'spoofed' },
      toMain,
    )
    expect(toMain).not.toHaveBeenCalled()
  })

  it('tells the asking window alone that an answer is on its way (#1104)', () => {
    const asked: number[] = []
    const events = new DirectWindowEvents({
      forwardRequest: (_hostId, message) => asked.push(message.id) > 0,
    })
    const asking = makeWindowPort()
    const other = makeWindowPort()
    events.connectWindow(1, asking.channel)
    events.connectWindow(2, other.channel)
    const params = { sessionId: 's1' }
    asking.emitFromWindow({
      hostId: HOST_A,
      message: { type: 'request', id: 7, method: 'sessions.snapshot', params },
    })
    const id = asked[0]!
    const toMain = vi.fn()

    events.dispatch(HOST_A, { type: 'progress', id }, toMain)
    events.dispatch(HOST_B, { type: 'progress', id }, toMain)
    events.dispatch(HOST_A, { type: 'error', id, error: { code: 'gone' } }, toMain)
    expect(asking.sent.map((sent) => sent.kind === 'message' && sent.message)).toEqual([
      { type: 'progress', id: 7 },
      { type: 'error', id: 7, error: { code: 'gone' } },
    ])
    expect(other.sent).toEqual([])
    expect(toMain).not.toHaveBeenCalled()

    // An answer that main asked for is main's to follow.
    events.dispatch(HOST_A, { type: 'progress', id: 3 }, toMain)
    expect(toMain).toHaveBeenCalledWith({ type: 'progress', id: 3 })
  })

  it('gives up a request only for the window that asked', () => {
    const forwardRequest = vi.fn(() => true)
    const cancelRequest = vi.fn()
    const events = new DirectWindowEvents({ forwardRequest, cancelRequest })
    events.setEnabled(true)
    const [win, other] = [makeWindowPort(), makeWindowPort()]
    events.connectWindow(1, win.channel)
    events.connectWindow(2, other.channel)
    const request = {
      type: 'request',
      id: 1,
      method: 'sessions.snapshot',
      params: { sessionId: 's1' },
    }
    win.emitFromWindow({ hostId: HOST_A, message: request })
    expect(forwardRequest).toHaveBeenCalledTimes(1)

    const cancel = { type: 'cancel', id: 1 }
    other.emitFromWindow({ hostId: HOST_A, message: cancel })
    win.emitFromWindow({ hostId: HOST_B, message: cancel })
    expect(cancelRequest).not.toHaveBeenCalled()
    win.emitFromWindow({ hostId: HOST_A, message: cancel })
    win.emitFromWindow({ hostId: HOST_A, message: cancel })
    expect(cancelRequest.mock.calls).toEqual([[HOST_A, DIRECT_REQUEST_ID_BASE]])
    win.emitFromWindow({ hostId: HOST_A, message: { ...request, method: 'attachments.add' } })
    win.emitClose()
    expect(cancelRequest).toHaveBeenCalledTimes(1)
  })

  it.each(['close', 'reload'])('finishes a partial upload after window %s', async (action) => {
    const links = new LinkRequests({ log: () => {}, nextStream: () => 1, toMain: () => {} })
    const sent: unknown[] = []
    let resume!: () => void
    let bytes = 0
    links.attach(
      {
        bytes: true,
        send: (message) => sent.push(message),
        sendBytes: async (_stream, data) => {
          bytes += data.length
        },
        buffered: () => (bytes < 100000 ? 300000 : 0),
        drained: () =>
          new Promise((resolve) => {
            resume = resolve
          }),
      },
      0,
    )
    const events = new DirectWindowEvents({
      forwardRequest: (_host, request) => {
        links.request(request)
        return true
      },
      cancelRequest: (_host, id) => links.cancel(id),
    })
    events.setEnabled(true)
    const win = makeWindowPort()
    events.connectWindow(1, win.channel)
    win.emitFromWindow({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 1,
        method: 'attachments.add',
        params: new Uint8Array(100000),
      },
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(bytes).toBeGreaterThan(0)
    expect(bytes).toBeLessThan(100000)
    if (action === 'close') win.emitClose()
    else events.connectWindow(1, makeWindowPort().channel)
    resume()
    await new Promise((resolve) => setImmediate(resolve))
    expect(bytes).toBe(100000)
    expect(sent).toMatchObject([
      { type: 'stream.open' },
      { type: 'stream.end' },
      { type: 'request', method: 'attachments.add' },
    ])
    links.lose()
    events.closeAll()
  })

  it('rejects MAIN_ONLY_REMOTE_METHODS, unknown methods, and invalid hostIds without forwarding', () => {
    const forward = vi.fn(() => true)
    const events = new DirectWindowEvents({ forwardRequest: forward })
    events.setEnabled(true)

    const win = makeWindowPort()
    events.connectWindow(1, win.channel)

    let id = 1
    for (const method of MAIN_ONLY_REMOTE_METHODS) {
      win.emitFromWindow({
        hostId: HOST_A,
        message: { type: 'request', id: id++, method, params: {} },
      })
    }
    win.emitFromWindow({
      hostId: HOST_A,
      message: { type: 'request', id: id++, method: 'not.a.real.method', params: {} },
    })
    win.emitFromWindow({
      hostId: HOST_A,
      message: { type: 'request', id: id++, method: 'browser.navigate', params: {} },
    })
    win.emitFromWindow({
      hostId: 'not-a-valid-device-id',
      message: { type: 'request', id, method: 'sessions.open', params: {} },
    })

    expect(forward).not.toHaveBeenCalled()
    expect(events.pendingRequestCount).toBe(0)

    const methodErrors = win.sent.slice(0, MAIN_ONLY_REMOTE_METHODS.size + 2)
    for (const item of methodErrors) {
      expect(item).toMatchObject({
        kind: 'message',
        hostId: HOST_A,
        message: { type: 'error', error: { code: 'unknown_method' } },
      })
    }

    const hostIdError = win.sent[win.sent.length - 1]
    expect(hostIdError).toMatchObject({
      kind: 'message',
      hostId: 'not-a-valid-device-id',
      message: { type: 'error', error: { code: 'invalid_params' } },
    })
  })

  it('fails pending direct requests with host_offline on offline forward, hostClosed, window close, and closeAll', () => {
    let hostAOnline = true
    const forwardedIds: number[] = []
    const events = new DirectWindowEvents({
      forwardRequest: (hostId, message) => {
        if (hostId === HOST_A && !hostAOnline) return false
        forwardedIds.push(message.id)
        return true
      },
    })
    events.setEnabled(true)

    const win1 = makeWindowPort()
    const win2 = makeWindowPort()
    events.connectWindow(1, win1.channel)
    events.connectWindow(2, win2.channel)

    // Offline host fails immediately.
    hostAOnline = false
    win1.emitFromWindow({
      hostId: HOST_A,
      message: { type: 'request', id: 10, method: 'sessions.page', params: {} },
    })
    expect(win1.sent.pop()).toMatchObject({
      kind: 'message',
      hostId: HOST_A,
      message: { type: 'error', id: 10, error: { code: 'host_offline' } },
    })

    // Host A disconnects while both HOST_A and HOST_B have pending requests.
    hostAOnline = true
    win1.emitFromWindow({
      hostId: HOST_A,
      message: { type: 'request', id: 11, method: 'sessions.page', params: {} },
    })
    win1.emitFromWindow({
      hostId: HOST_B,
      message: { type: 'request', id: 12, method: 'sessions.page', params: {} },
    })
    win2.emitFromWindow({
      hostId: HOST_B,
      message: { type: 'request', id: 13, method: 'sessions.blob', params: {} },
    })

    events.hostClosed(HOST_A)
    expect(win1.sent).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: {
        type: 'error',
        id: 11,
        error: expect.objectContaining({ code: 'host_offline' }),
      },
    })
    expect(events.pendingRequestCount).toBe(2)

    // Window 1 closes -> its remaining HOST_B request fails and cleans up; late peer reply is dropped.
    const win1HostBDirectId = forwardedIds[1]!
    win1.emitClose()
    expect(win1.sent).toContainEqual({
      kind: 'message',
      hostId: HOST_B,
      message: {
        type: 'error',
        id: 12,
        error: expect.objectContaining({ code: 'host_offline' }),
      },
    })
    expect(events.pendingRequestCount).toBe(1)

    const toMain = vi.fn()
    events.dispatch(
      HOST_B,
      { type: 'response', id: win1HostBDirectId, result: { late: true } },
      toMain,
    )
    expect(toMain).not.toHaveBeenCalled()

    // closeAll fails remaining window 2 request and closes its port.
    events.closeAll()
    expect(win2.sent).toContainEqual({
      kind: 'message',
      hostId: HOST_B,
      message: {
        type: 'error',
        id: 13,
        error: expect.objectContaining({ code: 'host_offline' }),
      },
    })
    expect(win2.closed).toBe(true)
    expect(events.pendingRequestCount).toBe(0)
  })

  it("tells main and the windows of another computer's reminder, whose notification main closes", () => {
    const events = new DirectWindowEvents()
    events.setEnabled(true)
    const window = makeWindowPort()
    events.connectWindow(1, window.channel)
    const toMain = vi.fn()
    const message = { type: 'event', event: { type: 'reminder.changed', removedId: 'r1' } }
    events.dispatch(HOST_A, message, toMain)
    expect(toMain).toHaveBeenCalledTimes(1)
    expect(window.sent).toContainEqual({ kind: 'message', hostId: HOST_A, message })
  })

  it('routes bot.handoffSettled exclusively to main and forwards projects/bot metadata events to both main and windows', () => {
    const events = new DirectWindowEvents()
    events.setEnabled(true)
    const window = makeWindowPort()
    events.connectWindow(1, window.channel)
    const toMain = vi.fn()

    const settled = {
      type: 'event',
      event: {
        type: 'bot.handoffSettled',
        handoffId: 'ho-1',
        botId: 'bot-1',
        botName: 'Worker',
        botHandle: 'worker',
        status: 'completed',
        summary: 'All done',
        endedAt: 1000,
      },
    }
    events.dispatch(HOST_A, settled, toMain)
    expect(toMain).toHaveBeenCalledTimes(1)
    expect(toMain).toHaveBeenLastCalledWith(settled)
    expect(window.sent).toHaveLength(0)

    for (const type of ['projects.changed', 'bot.changed', 'bot.removed'] as const) {
      toMain.mockClear()
      window.sent.length = 0
      const msg = { type: 'event', event: { type, botId: 'bot-1', projects: [] } }
      events.dispatch(HOST_A, msg, toMain)
      expect(toMain).toHaveBeenCalledWith(msg)
      expect(window.sent).toEqual([{ kind: 'message', hostId: HOST_A, message: msg }])
    }
  })
})
