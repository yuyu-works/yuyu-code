import { afterEach, expect, it, vi } from 'vitest'
import { UploadQueue } from './upload-queue'
import vectors from './relay-pace-vectors.json'

afterEach(() => void vi.useRealTimers())

it.each(vectors.cases)('replays the $name main connection trace', async (trace) => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const pieces: number[][] = []
  const delays: number[] = []
  let free = 0
  const queue: UploadQueue = new UploadQueue({
    routeKind: 'own-relay',
    protocol: 3,
    ping() {
      const pace = queue.pinged()!
      const delay = Math.ceil(Math.max(0, free - performance.now())) + 40
      delays.push(delay)
      setTimeout(() => pace.answered(), delay)
    },
  })
  const wire = {
    buffered: () => 0,
    drained: async () => {},
    async sendBytes(_stream: number, data: Uint8Array) {
      pieces.push([performance.now(), data.length])
      free = Math.max(free, performance.now())
      let left = data.length
      while (left > 0) {
        const i = trace.line.findLastIndex(([at]) => at! <= free)
        const rate = trace.line[i]![1]!
        const until = trace.line[i + 1]?.[0] ?? Infinity
        if (!rate) {
          free = until
          continue
        }
        const n = Math.min(left, (until - free) * rate)
        left -= n
        free = left > 0 ? until : free + n / rate
      }
    },
  }
  let complete = 0
  for (const [i, [at, size]] of trace.uploads.entries()) {
    const owner = {}
    const start = () =>
      queue.run(owner, {
        count: 1,
        refused: () => {
          throw new Error('Unexpected refusal')
        },
        async send() {
          await queue.upload(owner, i * 2 + 1, new Uint8Array(size!), wire, () => {})
          queue.posted(owner)
          queue.answered(owner)
          complete++
        },
      })
    if (at) setTimeout(start, at)
    else start()
  }
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  await tick()
  while (complete < trace.uploads.length && vi.getTimerCount() && performance.now() < 120_000) {
    vi.advanceTimersToNextTimer()
    await tick()
  }
  queue.close()
  expect(complete).toBe(trace.uploads.length)
  expect(delays).toEqual(trace.delays)
  expect(pieces).toEqual(trace.pieces)
})
