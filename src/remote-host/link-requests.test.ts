import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BYTES_PER_FRAME } from '@shared/remote/channel'
import { MAX_UPLOAD_BYTES } from '@shared/remote/streams'
import { desktopUploads, LinkRequests, type RequestWire } from './link-requests'
import { SshIdleMonitor } from './ssh-idle'
import { frame, HOP_MS, line, Relay } from './testing/upload-relay'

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

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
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
        const { result } = value as { result?: number }
        if (result === undefined) return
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

it.each([false, true])('retires a timed-out SSH probe (streaming: %s)', (streaming) => {
  const { links, answers } = desktop()
  const wire = uploadsOn('ssh')
  links.attach(wire.wire, 0)
  const controller = new AbortController()
  void links.call('sessions.list', {}, controller.signal)
  if (streaming) links.received({ type: 'response.stream', id: 1, stream: 2, size: 70_000 })
  controller.abort()
  expect(links.waiting).toBe(0)
  if (streaming) expect(wire.sent.at(-1)).toEqual({ type: 'stream.cancel', stream: 2 })
  links.detach()
  const resumed = uploadsOn('ssh')
  links.attach(resumed.wire, 0)
  expect(resumed.sent).toEqual([])
  links.received({ type: 'response', id: 1, result: [] })
  expect(answers).toEqual([])
  links.lose()
})

it('keeps SSH active while a streamed reply is being downloaded and resumed', () => {
  const { links, answers } = desktop()
  const monitor = new SshIdleMonitor({
    timeoutMs: () => 0,
    isOnline: () => true,
    hasExternalWork: () => links.externalWaiting > 0,
    onIdleDisconnect: vi.fn(),
  })
  links.attach(uploadsOn('ssh').wire, 0)
  links.request({ type: 'request', id: 55, method: 'sessions.open', params: { sessionId: 's' } })
  expect(monitor.hasActiveWork()).toBe(true)
  const result = 'x'.repeat(69_998)
  const bytes = Buffer.from(JSON.stringify(result))
  links.received({ type: 'response.stream', id: 1, stream: 2, size: bytes.length })
  links.bytes(2, bytes.subarray(0, 16_384))
  expect(answers).toEqual([{ type: 'progress', id: 55 }])
  links.detach()
  expect(monitor.hasActiveWork()).toBe(true)
  const next = uploadsOn('ssh')
  links.attach(next.wire, 1)
  expect(next.sent).toEqual([])
  links.bytes(2, bytes.subarray(16_384))
  links.received({ type: 'stream.end', stream: 2 })
  expect(answers.at(-1)).toEqual({ type: 'response', id: 55, result })
  expect(monitor.hasActiveWork()).toBe(false)
  links.lose()
})

it.each(['cancel', 'error', 'complete'])(
  'counts streamed fields once per external request until %s, ignoring internal downloads',
  (end) => {
    const { links, send } = desktop()
    links.attach(uploadsOn('ssh').wire, 0)
    void links.call('sessions.list', {})
    links.received({ type: 'response.stream', id: 1, stream: 2, size: 70_000 })
    expect(links.externalWaiting).toBe(0)
    const id = send({}, 'files.read')
    links.received({
      type: 'response',
      id: 2,
      result: [
        { $stream: 4, size: 70_000 },
        { $stream: 6, size: 0 },
      ],
    })
    links.bytes(4, new Uint8Array(16_384))
    expect(links.externalWaiting).toBe(1)
    if (end === 'cancel') links.cancel(id)
    else if (end === 'error') links.received({ type: 'stream.cancel', stream: 4 })
    else {
      links.received({ type: 'stream.end', stream: 6 })
      expect(links.externalWaiting).toBe(1)
      links.bytes(4, new Uint8Array(70_000 - 16_384))
      links.received({ type: 'stream.end', stream: 4 })
    }
    expect(links.externalWaiting).toBe(0)
    links.lose()
  },
)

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
    expect(answers.filter((a) => (a as { type: string }).type !== 'progress')).toMatchObject([
      { type: 'error', error: { code: 'invalid_params' } },
    ])
    expect(sent).toHaveLength(7)
    send(new Uint8Array(0))
    send({}, 'sessions.list')
    expect(sent.slice(-3)).toMatchObject([
      { type: 'stream.end' },
      { method: 'files.write' },
      { method: 'sessions.list' },
    ])
    send(new Uint8Array(1))
    await Promise.resolve()
    send({}, 'sessions.list')
    expect(sent.slice(-3)).toMatchObject([
      { type: 'stream.end' },
      { method: 'files.write' },
      { method: 'sessions.list' },
    ])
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
  expect(answers.filter((a) => (a as { type: string }).type !== 'progress')).toMatchObject([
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
      links.received({ type: 'response', id: 1, result: true })
    }
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('keeps the pace alive across a suspended clock while a piece is pending', async () => {
  const { links, send, answers } = desktop()
  const { wire, sent, chunks } = uploadsOn('community-relay')
  links.attach(wire, 0)
  send(new Uint8Array(10000))
  await tick()
  expect(chunks).toHaveLength(1)
  vi.advanceTimersByTime(61000)
  await tick()
  expect(chunks.map((c) => c.data.length).reduce((a, b) => a + b)).toBe(10000)
  expect(sent.at(-1)).toMatchObject({ type: 'request' })
  expect(answers).not.toContainEqual(expect.objectContaining({ type: 'error' }))
  links.lose()
})

it('restarts all six interrupted files and the waiting file after reconnect', async () => {
  const { links, send } = desktop()
  const old = uploadsOn('community-relay')
  links.attach(old.wire, 0)
  for (let i = 0; i < 7; i++) send(new Uint8Array(10000 + i))
  await tick()
  links.detach()
  const next = uploadsOn('direct')
  links.attach(next.wire, 0)
  await tick()
  expect(old.chunks).toHaveLength(1)
  expect(next.chunks.map((c) => c.data.length)).toEqual([10000, 10001, 10002, 10003, 10004, 10005])
  links.received({ type: 'error', id: 1, error: { code: 'unavailable', message: 'Failed' } })
  await tick()
  expect(next.chunks.map((c) => c.data.length)).toEqual([
    10000, 10001, 10002, 10003, 10004, 10005, 10006,
  ])
  links.lose()
})

it('releases a cancelled request on the response header without waiting for its body', async () => {
  const { links, send } = desktop()
  const { wire, sent, chunks } = uploadsOn('direct')
  links.attach(wire, 0)
  const id = send(Array.from({ length: 6 }, () => new Uint8Array(1)))
  send(new Uint8Array(2))
  await tick()
  links.cancel(id)
  expect(chunks).toHaveLength(6)
  links.received({ type: 'response.stream', id: 1, stream: 2, size: 1 })
  await tick()
  expect(sent).toContainEqual({ type: 'stream.cancel', stream: 2 })
  expect(chunks).toHaveLength(7)
  links.lose()
})

it('revalidates a streamed list only for the same host epoch and parameters', () => {
  const { links, answers, send } = desktop()
  function connect(listEpoch?: string) {
    const { wire, sent } = uploadsOn('ssh')
    if (listEpoch) {
      wire.welcome = {
        type: 'welcome',
        protocol: 4,
        features: ['list-etag'],
        listEpoch,
        role: 'owner',
        device: { id: 'device', name: 'test' },
        host: { name: 'test', version: '1', platform: 'linux' },
        addresses: [],
        terminal: false,
      }
    }
    links.attach(wire, 0)
    return sent
  }
  const etag = 'a'.repeat(64)
  const first = connect('one')
  send({}, 'agents.options')
  expect(first.at(-1)).toHaveProperty('ifNoneMatch', '')
  const bytes = Buffer.from('[{"value":"alpha"}]')
  links.received({ type: 'response.stream', id: 1, stream: 2, size: bytes.length, etag })
  links.bytes(2, bytes)
  links.received({ type: 'stream.end', stream: 2 })
  ;(answers.at(-1) as { result: unknown[] }).result.pop()
  links.detach()
  const next = connect('one')
  send({}, 'agents.options')
  expect(next.at(-1)).toHaveProperty('ifNoneMatch', etag)
  links.received({ type: 'response', id: 2, notModified: true, etag })
  expect(answers.at(-1)).toEqual({ type: 'response', id: 2, result: [{ value: 'alpha' }] })
  send({ other: true }, 'agents.options')
  expect(next.at(-1)).toHaveProperty('ifNoneMatch', '')
  send({}, 'sessions.list')
  expect(next.at(-1)).not.toHaveProperty('ifNoneMatch')
  links.lose()
  const fresh = connect('two')
  send({}, 'agents.options')
  expect(fresh.at(-1)).toHaveProperty('ifNoneMatch', '')
  links.lose()
  const legacy = connect()
  send({}, 'agents.options')
  expect(legacy.at(-1)).not.toHaveProperty('ifNoneMatch')
})

it('retries without a condition after eviction, never across accounts', () => {
  const { links, answers, send } = desktop()
  const { wire, sent } = uploadsOn('ssh')
  wire.welcome = {
    type: 'welcome',
    protocol: 4,
    features: ['list-etag'],
    listEpoch: 'epoch',
    role: 'owner',
    device: { id: 'device', name: 'test' },
    host: { name: 'test', version: '1', platform: 'linux' },
    addresses: [],
    terminal: false,
  }
  links.attach(wire, 0)
  const etag = 'b'.repeat(64)
  const result = 'x'.repeat(1500000)
  const read = (page: number) => send({ page }, 'usage.summary')
  for (const page of [1, 2]) {
    links.received({ type: 'response', id: read(page), result, etag })
  }
  read(1)
  expect(sent.at(-1)).toHaveProperty('ifNoneMatch', etag)
  links.received({ type: 'response', id: read(3), result, etag })
  links.received({ type: 'response', id: read(4), result, etag })
  links.received({ type: 'response', id: 3, notModified: true, etag })
  expect(sent.at(-1)).toEqual({
    type: 'request',
    id: 6,
    method: 'usage.summary',
    params: { page: 1 },
  })
  links.received({ type: 'response', id: 6, result: 'new' })
  expect(answers.at(-1)).toEqual({ type: 'response', id: 3, result: 'new' })
  read(4)
  links.lists.clear()
  links.received({ type: 'response', id: 7, notModified: true, etag })
  expect(answers.at(-1)).toMatchObject({ type: 'error', id: 6 })
  read(4)
  expect(sent.at(-1)).toHaveProperty('ifNoneMatch', '')
})
