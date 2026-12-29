import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BYTES_PER_FRAME } from '@shared/remote/channel'
import { MAX_UPLOAD_BYTES } from '@shared/remote/streams'
import { desktopUploads, LinkRequests, type RequestWire } from './link-requests'

beforeEach(
  () =>
    void vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    }),
)
afterEach(() => void vi.useRealTimers())

function setup() {
  const answers: unknown[] = []
  const links = new LinkRequests({
    toMain: (message) => answers.push(message),
    nextStream: () => 1,
    log: () => {},
  })
  const attach = (read: number): string[] => {
    const typed: string[] = []
    const wire: RequestWire = {
      send: (value) => typed.push((value as { params: { data: string } }).params.data),
      sendBytes: async () => {},
      buffered: () => 0,
      drained: async () => {},
      bytes: true,
    }
    links.attach(wire, read)
    return typed
  }
  let id = 0
  const type = (data: string) =>
    links.request({
      type: 'request',
      id: ++id,
      method: 'terminals.input',
      params: { id: 't1', data },
    })
  return { links, answers, attach, type }
}

it('sends typing to another host again after a short drop', () => {
  const { links, attach, type } = setup()
  attach(0)
  type('read')
  type('ls')
  links.detach()
  type('\r')
  vi.advanceTimersByTime(1_000)
  expect(attach(1)).toEqual(['ls', '\r'])
})

it('never sends it late, and says so', () => {
  const { links, answers, attach, type } = setup()
  attach(0)
  type('echo ')
  links.detach()
  type('old\r')
  vi.advanceTimersByTime(3_000)
  type('rm notes\r')
  const typed = attach(0)
  expect(typed).toEqual([])
  expect(answers).toHaveLength(3)
  expect(answers).toContainEqual(
    expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({ code: 'unavailable' }),
    }),
  )
  type('ls\r')
  expect(typed).toEqual(['ls\r'])
})

it('admits four uploads at a time in stream order even over a direct connection', async () => {
  let stream = -1
  const links = new LinkRequests({
    toMain: () => {},
    log: () => {},
    nextStream: () => (stream += 2),
  })
  const open = new Set<number>()
  const requests: number[] = []
  let peak = 0
  links.attach(
    {
      bytes: true,
      buffered: () => 0,
      drained: async () => {},
      sendBytes: async () => {},
      send(value) {
        const message = value as { type: string; stream: number; params: { $stream: number } }
        if (message.type === 'stream.open') open.add(message.stream)
        if (message.type === 'request') {
          requests.push(message.params.$stream)
          open.delete(message.params.$stream)
        }
        peak = Math.max(peak, open.size)
      },
    },
    0,
  )
  for (let id = 1; id <= 12; id++) {
    links.request({ type: 'request', id, method: 'files.write', params: new Uint8Array(10) })
  }
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(requests).toEqual(Array.from({ length: 12 }, (_, i) => 2 * i + 1))
  expect(peak).toBe(4)
})

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const HOP_MS = 15
type Pass = (bytes: number, arrive: () => void) => void

/** One speed for all, first come, first served; of each socket one message at a time waits for it. */
class Relay {
  readonly bytesPerMs: number
  private freeAt = -Infinity

  constructor(mbps: number) {
    this.bytesPerMs = (mbps * 1e6) / 8 / 1000 / 1.05
  }

  socket(): Pass {
    const queue: { bytes: number; arrive: () => void }[] = []
    let busy = false
    const next = (): void => {
      const message = queue.shift()
      busy = message !== undefined
      if (!message) return
      const now = performance.now()
      this.freeAt = Math.max(this.freeAt, now - 250) + message.bytes / this.bytesPerMs
      setTimeout(
        () => {
          message.arrive()
          next()
        },
        Math.max(0, Math.ceil(this.freeAt - now)),
      )
    }
    return (bytes, arrive) => {
      queue.push({ bytes, arrive })
      if (!busy) next()
    }
  }
}

/** In order, `HOP_MS` later. */
function hop(): (arrive: () => void) => void {
  let due = 0
  return (arrive) => {
    const now = performance.now()
    due = Math.max(due, now + HOP_MS)
    setTimeout(arrive, Math.ceil(due - now))
  }
}

/** One direction of a connection through `relay`. */
function line(relay: Relay): Pass {
  const near = hop()
  const pass = relay.socket()
  const far = hop()
  return (bytes, arrive) => near(() => pass(bytes, () => far(arrive)))
}

/** A frame that holds `bytes`: padded to 256, 512 and so on, and sealed. */
const frame = (bytes: number): number =>
  Math.min(65_519, 2 ** Math.max(8, Math.ceil(Math.log2(bytes)))) + 16

function taps(relay: Relay): number[] {
  const waits: number[] = []
  const up = line(relay)
  const down = line(relay)
  const tap = (): void => {
    const at = performance.now()
    up(272, () =>
      down(272, () => {
        waits.push(performance.now() - at - 4 * HOP_MS)
        setTimeout(tap, 100)
      }),
    )
  }
  tap()
  return waits
}

const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!

// The same upload loop, bypassing the pace for the full-frame baseline. Each tap traverses
// both directions, sharing the uploader's socket or only the relay's FIFO.
async function measure(count: number, paced: boolean) {
  const relay = new Relay(5)
  const size = MAX_UPLOAD_BYTES
  const clients: LinkRequests[] = []
  let arrived = 0
  let finished = 0
  const start = performance.now()
  const others = taps(relay)
  const own: number[] = []
  for (let i = 0; i < count; i++) {
    const up = line(relay)
    const down = line(relay)
    let buffered = 0
    let drain: (() => void) | undefined
    const links = new LinkRequests({
      log: () => {},
      nextStream: () => 1,
      toMain: (value) => {
        const { result } = value as { result: number }
        own.push(performance.now() - result - 4 * HOP_MS)
        setTimeout(tap, 100)
      },
    })
    clients.push(links)
    const uploads = desktopUploads(
      'community-relay',
      paced ? 3 : 2,
      () => {
        const pace = uploads.pinged()
        up(272, () => down(272, () => pace?.answered()))
      },
      { relay: 'https://relay.test' },
      'test',
    )
    links.attach(
      {
        uploads,
        bytes: true,
        buffered: () => buffered,
        drained: () => new Promise((resolve) => (drain = resolve)),
        send(value) {
          const { type, method, id, params } = value as {
            type: string
            method: string
            id: number
            params: unknown
          }
          up(272, () => {
            if (type === 'stream.end') finished++
            if (method === 'tap')
              down(272, () => links.received({ type: 'response', id, result: params }))
          })
        },
        async sendBytes(_stream, data) {
          buffered += data.length
          up(frame(data.length + 7), () => {
            arrived += data.length
            buffered -= data.length
            if (buffered === 0) drain?.()
          })
        },
      },
      0,
    )
    let id = 1
    function tap(): void {
      links.request({ type: 'request', id: ++id, method: 'tap', params: performance.now() })
    }
    links.request({ type: 'request', id, method: 'files.write', params: new Uint8Array(size) })
    if (i === 0) setTimeout(tap, 100)
  }
  await tick()
  while (finished < count && performance.now() - start < 180_000) {
    vi.advanceTimersToNextTimer()
    await tick()
  }
  const duration = performance.now() - start
  for (const links of clients) links.lose()
  vi.clearAllTimers()
  expect(finished).toBe(count)
  expect(arrived).toBe(size * count)
  expect(own.length).toBeGreaterThan(10)
  return { others: median(others), own: median(own), speed: arrived / duration }
}

it.each([1, 3])(
  'keeps taps responsive during %i full-size uploads through a 5 Mbps relay',
  async (count) => {
    const before = await measure(count, false)
    const after = await measure(count, true)

    expect(before.others).toBeGreaterThan(150)
    expect(before.own).toBeGreaterThan(150)
    expect(after.others).toBeLessThan(150)
    expect(after.own).toBeLessThan(150)
    expect(after.speed).toBeGreaterThanOrEqual(before.speed * 0.9)
  },
)

function uploadsOn(kind: Parameters<typeof desktopUploads>[0], protocol = 3) {
  const chunks: { stream: number; data: Uint8Array }[] = []
  const sent: unknown[] = []
  const ping = vi.fn()
  const wire: RequestWire = {
    uploads: desktopUploads(kind, protocol, ping, { relay: 'https://example.test' }, 'test'),
    bytes: true,
    send(value) {
      sent.push(value)
    },
    async sendBytes(stream, data) {
      chunks.push({ stream, data })
    },
    drained: async () => {},
    buffered: () => 0,
  }
  return { wire, sent, chunks, ping }
}

function desktop() {
  let stream = -1
  let id = 0
  const answers: unknown[] = []
  const links = new LinkRequests({
    toMain: (value) => answers.push(value),
    log: () => {},
    nextStream: () => (stream += 2),
  })
  const send = (params: unknown, method = 'files.write') => {
    links.request({ type: 'request', id: ++id, method, params })
    return id
  }
  return { links, answers, send }
}

it.each([
  'direct',
  'lan-direct',
  'p2p',
  'ssh',
  'main-relay',
  'official-relay',
  'rd-relay',
  'own-relay',
] as const)(
  'preserves every full frame and the final partial frame on %s without pacing',
  async (kind) => {
    const { wire, sent, chunks, ping } = uploadsOn(kind, kind === 'own-relay' ? 2 : 3)
    const { links, send, answers } = desktop()
    links.attach(wire, 0)
    const bytes = new Uint8Array(2 * BYTES_PER_FRAME + 5).map((_, i) => i % 251)
    send([new Uint8Array(0), bytes.subarray(0, BYTES_PER_FRAME), bytes])
    await tick()
    expect(chunks.map(({ data }) => data.length)).toEqual([
      BYTES_PER_FRAME,
      BYTES_PER_FRAME,
      BYTES_PER_FRAME,
      5,
    ])
    expect(chunks.map((c) => c.stream)).toEqual([3, 5, 5, 5])
    expect(Buffer.from(chunks[0]!.data).equals(bytes.subarray(0, BYTES_PER_FRAME))).toBe(true)
    expect(Buffer.concat(chunks.slice(1).map((c) => c.data)).equals(bytes)).toBe(true)
    expect(sent).toEqual([
      { type: 'stream.open', stream: 1, size: 0 },
      { type: 'stream.end', stream: 1 },
      { type: 'stream.open', stream: 3, size: BYTES_PER_FRAME },
      { type: 'stream.end', stream: 3 },
      { type: 'stream.open', stream: 5, size: bytes.length },
      { type: 'stream.end', stream: 5 },
      {
        type: 'request',
        method: 'files.write',
        id: 1,
        params: [{ $stream: 1 }, { $stream: 3 }, { $stream: 5 }],
      },
    ])
    expect(ping).not.toHaveBeenCalled()
    send(new Uint8Array(MAX_UPLOAD_BYTES + 1))
    expect(answers).toMatchObject([{ type: 'error', error: { code: 'invalid_params' } }])
    expect(sent).toHaveLength(7)
    links.lose()
  },
)

it('shares one pace, skips a cancelled upload and posts taps and text without waiting', async () => {
  const { links, send, answers } = desktop()
  const { wire, sent, chunks } = uploadsOn('own-relay')
  links.attach(wire, 0)
  const first = send(new Uint8Array(60000))
  send(new Uint8Array(9000))
  await tick()
  expect(chunks.map((c) => c.stream)).toEqual([1])
  send({}, 'sessions.list')
  send({ text: 'Hi' }, 'sessions.send')
  links.received({ type: 'response', id: 1, result: 'tap' })
  links.received({ type: 'response', id: 2, result: 'text' })
  expect(answers).toMatchObject([
    { id: 3, result: 'tap' },
    { id: 4, result: 'text' },
  ])
  expect(sent).not.toContainEqual(expect.objectContaining({ type: 'stream.end' }))
  links.cancel(first)
  await tick()
  for (let i = 0; i < 2; i++) {
    vi.advanceTimersToNextTimer()
    await tick()
  }
  expect(chunks.map((c) => c.stream)).toEqual([1, 3, 3])
  expect(sent).toContainEqual({ type: 'stream.cancel', stream: 1 })
  expect(sent.at(-1)).toMatchObject({ type: 'request', id: 3, params: { $stream: 3 } })
  links.lose()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['detach', 'replace', 'lose'])(
  'drops a waiting piece on %s and only replays retained requests',
  async (action) => {
    const { links, send } = desktop()
    const old = uploadsOn('community-relay')
    const next = uploadsOn('direct')
    links.attach(old.wire, 0)
    const data = new Uint8Array(90000).map((_, i) => i % 251)
    send(data)
    await tick()
    if (action === 'detach') links.detach()
    if (action === 'lose') links.lose()
    links.attach(next.wire, 0)
    await tick()
    expect(old.chunks).toHaveLength(1)
    expect(old.sent).toEqual([{ type: 'stream.open', stream: 1, size: data.length }])
    if (action === 'lose') expect(next.sent).toEqual([])
    else {
      expect(Buffer.concat(next.chunks.map((c) => c.data)).equals(data)).toBe(true)
      expect(next.sent).toEqual([
        { type: 'stream.open', stream: 3, size: data.length },
        { type: 'stream.end', stream: 3 },
        { type: 'request', id: 1, method: 'files.write', params: { $stream: 3 } },
      ])
    }
    expect(vi.getTimerCount()).toBe(0)
  },
)
