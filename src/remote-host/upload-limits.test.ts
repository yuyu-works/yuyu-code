import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { hostRequestLimit } from '@shared/host-request-limits'
import { limited } from '@shared/remote/request-limit'
import { hello, HostLink } from '@shared/remote/link'
import { makeFakeOpened, makeWelcome } from '@shared/remote/testing-link'
import { generateKeyPair } from '@shared/remote/noise'
import { HostsClient } from '../preload/hosts-client'
import type { ClientPort } from '../preload/port-client'
import { LinkRequests, desktopUploads } from './link-requests'
import { UploadCounts } from './uploads'
import { line, frame, Relay, type Pass } from './testing/upload-relay'

beforeEach(
  () =>
    void vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    }),
)
afterEach(() => void vi.useRealTimers())
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const MiB = 1024 * 1024
const hostId = 'a'.repeat(32)

async function until(done: () => boolean) {
  await tick()
  const deadline = performance.now() + 300000
  while (!done() && vi.getTimerCount() && performance.now() < deadline) {
    vi.advanceTimersToNextTimer()
    await tick()
  }
  expect(done()).toBe(true)
}

async function connection(web: boolean, mbps: number, offline = false) {
  const relay = new Relay(mbps)
  const direct: Pass = (_size, arrive) => arrive()
  const up = mbps ? line(relay) : direct
  const down = mbps ? line(relay) : direct
  const routeKind = mbps ? 'community-relay' : 'direct'
  const counts = new UploadCounts()
  // Two other connections of the same device already have files on disk.
  counts.take(hostId)
  counts.take(hostId)
  const open = new Set<number>()
  const reading = new Set<number>()
  const requests: number[][] = []
  const messages: string[] = []
  const cancelled: number[] = []
  const sizes: number[] = []
  const bytes = new Map<number, number>()
  let peak = 0
  let receive: (message: Record<string, unknown>) => void
  let blocked = false
  let connect: () => void
  let answerDelay = 0
  let resume: (() => void)[] = []
  const release = (stream: number) => {
    if (open.delete(stream)) counts.release(hostId)
  }
  const send = (value: unknown) => {
    const { type, stream, size, id, params } = value as {
      type: string
      stream: number
      size: number
      id: number
      params: { $stream: number }[] | { content: { text: string }[]; files: { $stream: number }[] }
    }
    up(272, () => {
      if (type === 'ping') down(272, () => receive({ type: 'pong' }))
      if (type === 'stream.open') {
        sizes.push(size)
        if (!counts.take(hostId)) {
          down(272, () =>
            receive({
              type: 'stream.cancel',
              stream,
              error: { code: 'unavailable', message: 'busy' },
            }),
          )
          return
        }
        open.add(stream)
        peak = Math.max(peak, counts.of(hostId))
      }
      if (type === 'stream.cancel') {
        cancelled.push(stream)
        if (!reading.has(stream)) release(stream)
      }
      if (type !== 'request') return
      if (!Array.isArray(params)) messages.push(params.content[0]!.text)
      const streams = (Array.isArray(params) ? params : params.files).map((p) => p.$stream)
      requests.push(streams)
      const busy = streams.some((s) => !open.has(s))
      for (const s of streams) reading.add(s)
      // claim() keeps the file counted until the read finishes, even after a cancel.
      setTimeout(() => {
        for (const s of streams) {
          reading.delete(s)
          release(s)
        }
        const answer = () =>
          down(272, () =>
            receive(
              busy
                ? { type: 'error', id, error: { code: 'unavailable', message: 'busy' } }
                : { type: 'response', id, result: 'ok' },
            ),
          )
        if (answerDelay && streams.length) setTimeout(answer, answerDelay)
        else answer()
      }, 10)
    })
  }
  const writer = {
    async sendBytes(stream: number, data: Uint8Array) {
      up(frame(data.length + 7), () => bytes.set(stream, (bytes.get(stream) ?? 0) + data.length))
    },
    buffered: () => (blocked ? 300000 : 0),
    drained: () => new Promise<void>((resolve) => resume.push(resolve)),
  }
  let start: (method: string, params: unknown) => { answer: Promise<unknown>; cancel(): void }
  let stop: () => void
  if (web) {
    const fake = makeFakeOpened()
    Object.assign(fake.opened.channel, writer, { send: async (value: unknown) => send(value) })
    const key = await generateKeyPair()
    const dial = async () => fake.opened.transport
    const link = new HostLink({
      dial,
      hostKey: key.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1', platform: 'linux' }),
      adopt: {
        opened: fake.opened,
        welcome: { ...makeWelcome(), protocol: 3 },
        later: [],
        route: { key: 'test', relay: !!mbps, routeKind, dial },
      },
    })
    receive = fake.deliver
    connect = () => link.start()
    start = (method, params) => {
      const controller = new AbortController()
      const answer = limited(method, (progress) => {
        return link.request(method, params, controller.signal, progress)
      })
      return { answer, cancel: () => controller.abort() }
    }
    stop = () => link.stop()
  } else {
    let stream = -1
    const port: ClientPort = {
      onmessage: null,
      close: () => {},
      start: () => {},
      postMessage(value) {
        const { message } = value as { message: { type: string; id: number } }
        if (message.type === 'cancel') links.cancel(message.id)
        else links.request(message)
      },
    }
    let attachPort!: (port: ClientPort) => void
    const client = new HostsClient({
      limitMs: hostRequestLimit,
      requestPort: () => {},
      onPort: (attach) => {
        attachPort = attach
      },
    })
    client.onSession(() => {})
    attachPort(port)

    const links = new LinkRequests({
      log: () => {},
      nextStream: () => (stream += 2),
      toMain: (message) => port.onmessage?.({ data: { kind: 'message', hostId, message } }),
    })
    receive = (message) => links.received(message)
    const uploads = desktopUploads(
      routeKind,
      3,
      () => {
        const pace = uploads.pinged()
        up(272, () => down(272, () => pace?.answered()))
      },
      { relay: 'https://example.test' },
      'test',
    )
    connect = () => links.attach({ ...writer, send, bytes: true, uploads }, 0)
    start = (method, params) => client.cancellable(hostId, method, params)
    stop = () => links.lose()
  }
  if (!offline) connect()
  const results: string[] = []
  const times: number[] = []
  let finished = 0
  const add = (size: number, count = 1, method = 'attachments.add') => {
    const index = results.length
    results.push('pending')
    const at = performance.now()
    const files = Array.from({ length: count }, () => new Uint8Array(size))
    const request = start(
      method,
      method === 'sessions.queue'
        ? {
            sessionId: 's',
            requestId: String(index),
            content: [{ type: 'text', text: 'Hello' }],
            files,
          }
        : files,
    )
    void request.answer
      .then(
        (value) => String(value),
        (error) => error.code ?? error.name,
      )
      .then((value) => {
        results[index] = value
        times[index] = performance.now() - at
        finished++
      })
    return request.cancel
  }
  return {
    add,
    connect,
    delayReplies: (ms: number) => {
      answerDelay = ms
    },
    results,
    times,
    requests,
    messages,
    sizes,
    bytes,
    cancelled,
    stop,
    peak: () => peak,
    finish: () => until(() => finished === results.length),
    block: () => {
      blocked = true
    },
    resume: () => {
      blocked = false
      for (const resolve of resume) resolve()
      resume = []
    },
    releaseOthers: () => {
      counts.release(hostId)
      counts.release(hostId)
    },
  }
}

describe.each(['desktop', 'web'])('%s uploads', (client) => {
  const connect = (mbps = 0) => connection(client === 'web', mbps)
  it.each([0, 5])(
    'holds twelve files until disk reads finish at %i Mbps (0 is direct)',
    async (mbps) => {
      const c = await connect(mbps)
      for (let i = 1; i <= 12; i++) c.add(i)
      await c.finish()
      expect(c.results).toEqual(Array(12).fill('ok'))
      expect(c.peak()).toBe(8)
      expect(c.sizes).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
      c.stop()
    },
  )
  it('reserves every file in FIFO order and lets a large request run alone', async () => {
    const c = await connect()
    c.releaseOthers()
    c.add(1, 4)
    c.add(2, 3)
    c.add(3, 7)
    c.add(4)
    await tick()
    expect(c.sizes).toEqual([1, 1, 1, 1])
    await c.finish()
    expect(c.results).toEqual(['ok', 'ok', 'ok', 'ok'])
    expect(c.peak()).toBe(7)
    expect(c.requests.map((r) => r.length)).toEqual([4, 3, 7, 1])
    c.stop()
  })
  it.each([
    [4, 20, 5],
    [4, 6, 5],
    [6, 6, 5],
    [1, 20, 1],
  ])(
    'keeps %i files of %i MiB alive at %i Mbps',
    async (count, size, rate) => {
      const c = await connect(rate)
      const method = size === 6 ? 'bots.spaceAdd' : 'attachments.add'
      for (let i = 0; i < count; i++) c.add(size * MiB, 1, method)
      await tick()
      if (count > 1) c.add(1024, 1, method)
      await c.finish()
      expect(c.results).toEqual(Array(count === 1 ? 1 : count + 1).fill('ok'))
      if (count === 4) expect(c.times[count]).toBeLessThan(2000)
      if (count === 6) expect(c.times[count]).toBeGreaterThan(30000)
      expect(c.times[0]).toBeGreaterThan(hostRequestLimit(method)!)
      expect([...c.bytes.values()].filter((n) => n === size * MiB)).toHaveLength(count)
      c.stop()
    },
    60000,
  )
  it.each([0, 1])(
    'delivers a timed-out offline message with %i files exactly once',
    async (count) => {
      const c = await connection(client === 'web', 0, true)
      c.add(100, count, 'sessions.queue')
      await c.finish()
      expect(c.results).toEqual(['timeout'])
      expect(c.requests).toEqual([])
      c.connect()
      await tick()
      vi.advanceTimersByTime(100)
      await tick()
      expect(c.messages).toEqual(['Hello'])
      expect(c.requests).toEqual([count ? [1] : []])
      expect([...c.bytes.values()]).toEqual(count ? [100] : [])
      expect(c.cancelled).toEqual([])
      c.stop()
    },
  )

  it('continues stalled and queued uploads after timeout and admits new text and files', async () => {
    const c = await connect()
    c.block()
    for (let i = 0; i < 6; i++) c.add(MiB)
    c.add(MiB, 1, 'bots.spaceAdd')
    await c.finish()
    expect(c.results).toEqual(Array(7).fill('timeout'))
    expect(c.cancelled).toEqual([])
    expect(c.requests).toEqual([])
    c.add(0, 0, 'sessions.queue')
    c.add(100)
    await tick()
    expect(c.messages).toEqual(['Hello'])
    expect(c.requests).toEqual([[]])
    c.resume()
    await c.finish()
    expect(c.results.slice(7)).toEqual(['ok', 'ok'])
    // A later small file can finish first. Check admission order separately from delivery.
    expect([...c.bytes.keys()]).toEqual([1, 3, 5, 7, 9, 11, 13, 15])
    expect(c.requests).toHaveLength(9)
    expect(c.requests.flat().sort((a, b) => a - b)).toEqual([1, 3, 5, 7, 9, 11, 13, 15])
    expect(c.times[8]).toBeLessThan(1000)
    expect([...c.bytes.values()]).toEqual([...Array(7).fill(MiB), 100])
    expect(c.peak()).toBe(8)
    c.stop()
  })

  it('honors explicit cancellation both mid-upload and in the queue', async () => {
    const c = await connect()
    c.block()
    const cancel = c.add(MiB)
    for (let i = 0; i < 5; i++) c.add(100)
    const waiting = c.add(42)
    await tick()
    waiting()
    cancel()
    c.resume()
    await c.finish()
    expect(c.cancelled).toEqual([1])
    expect(c.sizes).not.toContain(42)
    expect(c.requests).toEqual([[3], [5], [7], [9], [11]])
    c.stop()
  })

  it('returns slots 30 seconds after posting without ending the original request', async () => {
    const c = await connect()
    c.delayReplies(60000)
    c.block()
    c.add(MiB, 6)
    c.add(1)
    await tick()
    vi.advanceTimersByTime(31000)
    expect(c.sizes).toEqual([MiB])
    c.resume()
    await tick()
    expect(c.requests).toHaveLength(1)
    vi.advanceTimersByTime(29999)
    await tick()
    expect(c.sizes).toHaveLength(6)
    c.delayReplies(0)
    vi.advanceTimersByTime(1)
    await tick()
    expect(c.requests).toHaveLength(2)
    vi.advanceTimersByTime(10)
    await tick()
    expect(c.results).toEqual(['pending', 'ok'])
    await c.finish()
    expect(c.results).toEqual(['ok', 'ok'])
    c.stop()
  })

  it('holds a posted request after cancellation until the host replies', async () => {
    const c = await connect()
    const cancel = c.add(1, 6)
    await tick()
    expect(c.requests).toHaveLength(1)
    cancel()
    c.add(2)
    await tick()
    expect(c.sizes).toHaveLength(6)
    await c.finish()
    expect(c.results[1]).toBe('ok')
    c.stop()
  })
})
