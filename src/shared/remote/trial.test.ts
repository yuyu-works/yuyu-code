import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceChannel } from './device-channel'
import { PathTimes } from './paths'
import { AsideConnection } from './standby'
import { MAX_PAD, padAsked, TRIAL_PINGS, TRIAL_TIMEOUT_MS, tryChannel, tryPaths } from './trial'

const KB = 1024

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** A connection to a host `ms` away that answers each ping as asked, `bytesPerSec` at most. */
function path(ms: number, bytesPerSec: number) {
  let received = 0
  let free = 0
  let listener: (value: unknown) => void = () => {}
  let end = (): void => {}
  const asked: number[] = []
  const closed = new Promise<null>((resolve) => (end = () => resolve(null)))
  const channel = {
    handshakeMs: ms,
    get received() {
      return received
    },
    closed,
    onMessage: (next: typeof listener) => (listener = next),
    onBytes: () => {},
    close: () => end(),
    send: async (value: unknown) => {
      const pad = padAsked(value)
      asked.push(pad)
      const length = pad + 100
      free = Math.max(free, Date.now() + ms) + (length * 1000) / bytesPerSec
      setTimeout(() => {
        received += length
        listener({ type: 'pong', ...(pad > 0 ? { pad: 'x'.repeat(pad) } : {}) })
      }, free - Date.now())
    },
  }
  const say = (): void => listener({ type: 'event' })
  return { channel: channel as unknown as DeviceChannel, asked, end, say }
}

describe('trying how much a path carries', () => {
  it('finds it by a few long answers, however far the host is', async () => {
    for (const [ms, carries] of [
      [20, 400 * KB],
      [600, 100 * KB],
    ] as const) {
      const { channel, asked } = path(ms, carries)
      const trial = tryChannel(channel)
      await vi.advanceTimersByTimeAsync(TRIAL_TIMEOUT_MS)
      expect((await trial)! / carries).toBeCloseTo(1, 1)
      expect(asked).toEqual(Array(TRIAL_PINGS).fill(MAX_PAD))
    }
  })

  it('goes by what came until then on a path that takes too long', async () => {
    const trial = tryChannel(path(200, 8 * KB).channel)
    await vi.advanceTimersByTimeAsync(TRIAL_TIMEOUT_MS)
    const found = (await trial)!
    expect(found).toBeGreaterThan(5 * KB)
    expect(found).toBeLessThan(9 * KB)
  })

  it('knows nothing of one that ends first, and tries none that is known', async () => {
    const times = new PathTimes()
    const ending = path(200, 8 * KB)
    const known = path(200, 8 * KB)
    times.carries('known', 1)
    const trials = tryPaths(times, [
      { key: 'ending', run: () => tryChannel(ending.channel) },
      { key: 'known', run: () => tryChannel(known.channel) },
    ])
    ending.end()
    await vi.advanceTimersByTimeAsync(0)
    await trials
    expect(times.pace('ending')).toBeNull()
    expect(times.pace('known')).toBe(1)
    expect(known.asked).toEqual([])
  })
})

describe('a standby', () => {
  it('times each ping by its own answer, and no trial', async () => {
    const { channel, asked, say } = path(450, 400 * KB)
    const rtts: number[] = []
    const timings = { quietMs: 200, answerMs: 5_000, steady: true }
    const standby = new AsideConnection(channel, null, { timings, rtt: (ms) => rtts.push(ms) })
    // What the session a move took away had left on the way has the next ping go before the answer.
    const saying = setInterval(say, 100)
    await vi.advanceTimersByTimeAsync(2_000)
    clearInterval(saying)
    expect(asked.length).toBeGreaterThan(rtts.length + 1)
    const trial = standby.tryPath(450)
    await vi.advanceTimersByTimeAsync(3_000)
    expect((await trial)! / KB).toBeGreaterThan(200)
    expect(rtts.length).toBeGreaterThan(5)
    for (const ms of rtts) expect(ms).toBeCloseTo(450, -1)
    standby.close()
  })
})
