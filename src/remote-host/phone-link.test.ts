// PHONE_LINK=1 pnpm exec vitest run src/remote-host/phone-link.test.ts
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import { afterEach, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import { streamFrameBytes } from '@shared/remote/channel'
import { Outbox } from './outbox'
import { StatePacer } from './state-pacer'

const duration = 60_000
const tick = 32
const trip = 125
const visible = 'session-0'

// Channel.cutSmall: a three-byte header, no stream ID for JSON, and one tag per frame.
function wire(json: string): number {
  const raw = Buffer.from(json)
  let left = raw.length > 1024 ? deflateRawSync(raw).length : raw.length
  let bytes = 0
  while (left > 0) {
    const part = Math.min(left, 8192 - 3)
    bytes += streamFrameBytes(part - 4)
    left -= part
  }
  return bytes
}

type Mode = 'normal' | 'no states' | 'wire sizes' | 'interleave' | 'background'
interface Update {
  type: string
  batch?: { sessionId: string; seq: number; from?: number }
}

async function measure(rate: number, mode: Mode, watches = 4) {
  vi.useFakeTimers({ now: 0 })
  const box = new Outbox({
    acks: true,
    overflowed: () => assert.fail('overflow'),
    dropped: () => assert.fail('dropped'),
  })
  const shown = new Set([visible])
  box.setFront(shown)
  box.showSessions(shown)
  if (mode === 'background') box.pace(1000)

  const totals: Record<string, number> = {}
  const delays: number[] = []
  const next = new Map<string, number>()
  let peak = 0
  let sent = 0
  let received = 0
  let pendingAck = false
  const arrived = new Set<number>()
  const receive = (id: number, event: Update) => {
    const { batch } = event
    if (batch) {
      const first = batch.from ?? batch.seq
      assert.equal(first, next.get(batch.sessionId) ?? 1)
      next.set(batch.sessionId, batch.seq + 1)
      if (batch.sessionId === visible) {
        for (let i = first; i <= batch.seq; i++) delays.push(Date.now() - (i - 1) * tick)
      }
    }
    arrived.add(id)
    while (arrived.delete(received + 1)) received++
    if (!pendingAck) {
      pendingAck = true
      setTimeout(() => {
        pendingAck = false
        const count = received
        setTimeout(() => box.ack(count), trip)
      }, 20)
    }
  }

  // In the hypothetical multiplexed run only, let visible text pass between 8 KiB frames.
  const queue: { id: number; event: Update; left: number }[] = []
  let busy = false
  let finish = 0
  const write = () => {
    if (busy || !queue.length) return
    busy = true
    const split = mode === 'interleave'
    const index = split
      ? Math.max(
          0,
          queue.findIndex((x) => x.event.batch?.sessionId === visible),
        )
      : 0
    const item = queue[index]!
    const bytes = split ? Math.min(8208, item.left) : item.left
    item.left -= bytes
    if (!item.left) queue.splice(index, 1)
    finish += bytes / rate
    setTimeout(
      () => {
        if (!item.left) setTimeout(() => receive(item.id, item.event), trip)
        busy = false
        write()
      },
      Math.ceil(finish) - Date.now(),
    )
  }
  box.attach({
    transport: { buffered: () => 0, drained: async () => {} },
    channel: {
      send: async (message) => {
        assert.equal(message.kind, 'json')
        const { event } = message.value as { event: Update }
        const bytes = wire(JSON.stringify(message.value))
        totals[event.type] = (totals[event.type] ?? 0) + bytes
        if (!busy) finish = Date.now()
        queue.push({ id: ++sent, event, left: bytes })
        write()
      },
    },
  })

  const send = (value: unknown) => void box.push({ kind: 'json', value })
  const states = new StatePacer({
    send,
    listing: () => false,
    open: (_, id) => mode !== 'background' && id === visible,
  })
  const emit = (event: unknown) => states.take({ type: 'event', event } as { event: HostEvent })
  // Change only the size estimates the outbox sees in this run, including merged batches.
  if (mode === 'wire sizes') {
    const length = Buffer.byteLength
    vi.spyOn(Buffer, 'byteLength').mockImplementation((value, encoding) =>
      typeof value === 'string' && value.startsWith('{"type":"event"')
        ? wire(value)
        : length(value, encoding),
    )
  }

  let seed = 12345
  const words = (length: number) => {
    let result = ''
    while (result.length < length) {
      seed = (seed * 48271) % 2147483647
      result += ' word' + (seed % 1024)
    }
    return result.slice(0, length)
  }
  const handoffs = Array.from({ length: 60 }, (_, i) => ({
    id: String(i),
    title: words(80),
    routingReason: words(160),
    status: 'running',
    deliverables: [{ path: words(100), summary: words(800) }],
  }))
  const history = words(95_000)
  const descriptions = Array.from({ length: 10 }, () => words(1550))
  let rev = 0
  let second = -1
  for (let ms = 0; ms < duration; ms += tick) {
    if (Math.floor(ms / 1000) !== second) {
      second++
      if (mode !== 'no states') {
        if (second % 30 === 0)
          send({
            type: 'event',
            event: { type: 'sync.changed', state: { history, lastSyncAt: ms } },
          })
        emit({
          type: 'bot.changed',
          bot: { id: 'bot', handoffs, lastActivityAt: ms, activeCount: 60 },
        })
      }
      emit({
        type: 'bot.request',
        request: { botId: 'bot', id: String(second), prompt: words(2600) },
      })
      for (const [i, description] of descriptions.entries()) {
        emit({
          type: 'session.summary',
          rev: ++rev,
          summary: { id: 'session-' + i, description, status: 'running', updatedAt: ms },
        })
      }
    }
    for (let i = 0; i < 10; i++) {
      const seq = 1 + ms / tick
      const text = words((seq + i * 7) % 64 === 0 ? 4450 : 16)
      if (i < watches)
        emit({
          type: 'session.patches',
          batch: {
            sessionId: 'session-' + i,
            seq,
            patches: [{ op: 'entry.appendText', id: 'e', text }],
          },
        })
    }
    peak = Math.max(peak, box['queuedBytes'] + box['unackedBytes'])
    vi.advanceTimersByTime(tick)
    await Promise.resolve()
  }
  vi.runAllTimers()
  assert.equal(received, sent)
  assert.equal(delays.length, duration / tick)
  assert.equal(next.size, watches)
  for (const seq of next.values()) assert.equal(seq, duration / tick + 1)
  states.close()
  box.close()
  delays.sort((a, b) => a - b)
  const total = Object.values(totals).reduce((sum, value) => sum + value, 0)
  const idle = 100 * (1 - total / rate / Math.max(duration, finish))
  console.log(
    JSON.stringify({
      rate,
      mode,
      watches,
      p50: delays[Math.ceil(delays.length * 0.5) - 1],
      p95: delays[Math.ceil(delays.length * 0.95) - 1],
      total,
      peak,
      idle: idle.toFixed(1),
      totals,
    }),
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

for (const rate of [40, 100, 400]) {
  for (const mode of ['normal', 'no states', 'wire sizes', 'interleave', 'background'] as const) {
    it.runIf(process.env.PHONE_LINK)(
      'delivers every watched sequence at ' + rate + ' KB/s: ' + mode,
      () => measure(rate, mode),
    )
  }
}
for (const count of [1, 10]) {
  it.runIf(process.env.PHONE_LINK)('delivers ' + count + ' watches at 100 KB/s', () =>
    measure(100, 'normal', count),
  )
}

function phone() {
  vi.useFakeTimers({ now: 0 })
  const heard: unknown[] = []
  const box = new Outbox({
    acks: true,
    overflowed: () => assert.fail(),
    dropped: () => assert.fail(),
  })
  const show = (id: string) => {
    const ids = new Set([id])
    box.setFront(ids)
    box.showSessions(ids)
  }
  show(visible)
  const connection = {
    transport: { buffered: () => 0, drained: async () => {} },
    channel: {
      send: async (message: unknown) => {
        heard.push(message)
      },
    },
  }
  box.attach(connection)
  const append = (sessionId: string, seq: number, text = String(seq)) =>
    box.push({
      kind: 'json',
      value: {
        type: 'event',
        event: {
          type: 'session.patches',
          batch: {
            sessionId,
            seq,
            patches: [{ op: 'entry.appendText', id: 'e', text }],
          },
        },
      },
    })
  return { box, heard, append, show, connection }
}

it('batches offscreen text while visible text goes at once', async () => {
  const { box, heard, append, show } = phone()
  await append('other', 1)
  vi.advanceTimersByTime(32)
  await append(visible, 1)
  await append('other', 2)
  assert.equal(heard.length, 1)
  show('other')
  assert.equal(heard.length, 2)
  assert.deepEqual(heard[1], {
    kind: 'json',
    value: {
      type: 'event',
      event: {
        type: 'session.patches',
        batch: {
          sessionId: 'other',
          from: 1,
          seq: 2,
          patches: [{ op: 'entry.appendText', id: 'e', text: '12' }],
        },
      },
    },
  })
  box.close()
})

it('bounds the wait and replays unacknowledged text immediately', async () => {
  const { box, heard, append, connection } = phone()
  await append('other', 1)
  vi.advanceTimersByTime(100)
  await append('other', 2)
  assert.equal(heard.length, 0)
  vi.advanceTimersByTime(20)
  assert.equal(heard.length, 1)
  box.detach()
  box.attach(connection, 0)
  assert.deepEqual(heard, [heard[0], heard[0]])
  box.close()
})

it('sends interactive traffic without waiting for offscreen text', async () => {
  const { box, heard, append } = phone()
  let seq = 0
  for (const value of [
    { type: 'event', event: { type: 'terminal.data', id: 't', data: 'abc' } },
    { type: 'rd.prepared' },
    {
      type: 'event',
      event: { type: 'session.summary', rev: 1, summary: { id: 'other', permissionCount: 1 } },
    },
  ]) {
    await append('other', ++seq)
    await box.push({ kind: 'json', value })
    assert.ok(heard.some((message) => (message as { value: unknown }).value === value))
  }
  box.close()
})

it('sends pending text before its session page without waiting for the timer', async () => {
  const { box, heard, append } = phone()
  await append('other', 1)
  const page = { type: 'response', id: 1, result: {} }
  await box.push(
    { kind: 'json', value: page },
    { kind: 'answer', method: 'sessions.page', sessionId: 'other', startedAt: 0 },
  )
  assert.equal(heard.length, 2)
  assert.deepEqual(heard[1], { kind: 'json', value: page })
  box.close()
})

it('never holds large, structural or legacy updates for a batch', async () => {
  const { box, heard, append } = phone()
  await append('other', 1, 'x'.repeat(4096))
  assert.equal(heard.length, 1)
  await box.push({
    kind: 'json',
    value: {
      type: 'event',
      event: {
        type: 'session.patches',
        batch: { sessionId: 'other', seq: 2, patches: [{ op: 'thread.reset' }] },
      },
    },
  })
  assert.equal(heard.length, 2)
  box.showSessions(null)
  await append('other', 3)
  assert.equal(heard.length, 3)
  box.close()
})
