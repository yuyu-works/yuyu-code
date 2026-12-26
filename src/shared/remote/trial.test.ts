import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceChannel } from './device-channel'
import { BURST_BYTES, PathTimes, shouldMove, WAITS_LEAST } from './paths'
import { AsideConnection } from './standby'
import {
  MAX_PAD,
  padAsked,
  PathTrial,
  TIMED_MS,
  TIMED_PINGS,
  timePaths,
  TRIAL_PADS,
  TRIAL_TIMEOUT_MS,
  tryPath,
  tryPaths,
} from './trial'

const KB = 1024

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/**
 * A connection to a host `ms` away that answers each ping as asked, `bytesPerSec` at most. As TCP
 * does, after a pause it has 14 KB on its way at first, then twice as much each round trip. The
 * answer to the n-th ping is `heldUp` ms late, and those after it wait for it.
 */
function path(ms: number, bytesPerSec: number, heldUp: (n: number) => number = () => 0) {
  let received = 0
  // When all so far is there, when the first of this round trip was, and how much more may go in it.
  let free = 0
  let round = 0
  let window = 0
  let left = 0
  let due = 0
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
      if (free < Date.now() + ms) {
        free = round = Date.now() + ms
        left = window = 14 * KB
      }
      let rest = length
      for (; rest > left; left = window *= 2) {
        rest -= left
        free = round = Math.max(round + ms, free + (left * 1000) / bytesPerSec)
      }
      left -= rest
      free += (rest * 1000) / bytesPerSec
      due = Math.max(due, free + heldUp(asked.length))
      setTimeout(() => {
        received += length
        listener({ type: 'pong', ...(pad > 0 ? { pad: 'x'.repeat(pad) } : {}) })
      }, due - Date.now())
    },
  }
  const say = (): void => listener({ type: 'event' })
  return { channel: channel as unknown as DeviceChannel, asked, end, say }
}

describe('trying how much a path carries', () => {
  it.each([
    [20, 100],
    [250, 20],
    [600, 100],
  ])('finds it by a few long answers, the host %i ms away', async (ms, carries) => {
    const { channel, asked } = path(ms, carries * KB)
    const trial = tryPath(channel, ms)
    await vi.advanceTimersByTimeAsync(TRIAL_TIMEOUT_MS)
    const { seen, likely } = (await trial)!
    expect(likely / KB).toBeGreaterThan(carries * 0.9)
    expect(likely / KB).toBeLessThan(carries * 1.3)
    expect(seen / KB).toBeLessThan(carries * 1.01)
    expect(asked).toEqual(TRIAL_PADS)
  })

  it('has one far away that loses nothing carry as much as came each round trip', async () => {
    const trial = tryPath(path(600, 10_000 * KB).channel, 600)
    await vi.advanceTimersByTimeAsync(TRIAL_TIMEOUT_MS)
    expect((await trial)!.likely).toBeGreaterThan((4 * MAX_PAD) / 0.6)
  })

  it('goes by the short answer when the handshake was held up', async () => {
    const trial = tryPath(path(250, 20 * KB).channel, 700)
    await vi.advanceTimersByTimeAsync(TRIAL_TIMEOUT_MS)
    expect((await trial)!.likely / KB).toBeLessThan(25)
  })

  it('goes by what came until then on a path that takes too long', async () => {
    const trial = tryPath(path(200, 8 * KB).channel, 200)
    await vi.advanceTimersByTimeAsync(TRIAL_TIMEOUT_MS)
    const { seen, likely } = (await trial)!
    expect(seen).toBeGreaterThan(5 * KB)
    expect(likely).toBeLessThan(9 * KB)
  })

  it('knows nothing of one that ends first, and tries none that is known', async () => {
    const times = new PathTimes()
    const ending = path(200, 8 * KB)
    const known = path(200, 8 * KB)
    times.carries('known', 1)
    const trials = tryPaths(times, [
      { key: 'ending', relay: true, channel: ending.channel },
      { key: 'known', relay: true, channel: known.channel },
    ])
    ending.end()
    await vi.advanceTimersByTimeAsync(0)
    await trials
    expect(times.pace('ending')).toBeNull()
    expect(times.pace('known')).toBe(1)
    expect(known.asked).toEqual([])
  })

  it('learns nothing once it is given up', async () => {
    const times = new PathTimes()
    const cut = new AbortController()
    const { channel } = path(200, 20 * KB)
    const trials = tryPaths(times, [{ key: 'path', relay: true, channel }], cut.signal)
    await vi.advanceTimersByTimeAsync(1_000)
    cut.abort()
    await trials
    await vi.advanceTimersByTimeAsync(TRIAL_TIMEOUT_MS)
    expect(times.pace('path')).toBeNull()
  })
})

describe('timing a path a session would move to', () => {
  const current = { key: 'current', relay: true }
  const other = { key: 'other', relay: true }

  /** Of a path whose handshake took `ms`, while the session's holds nothing up and takes 300 ms. */
  function timing(heldUp: (n: number) => number, ms = 200) {
    const times = new PathTimes()
    for (let i = 0; i < WAITS_LEAST; i++) times.sample(current.key, 300)
    times.sample(other.key, ms)
    const line = path(ms, 100 * KB, heldUp)
    const done = vi.fn()
    const time = () => timePaths(times, current, [{ ...other, channel: line.channel }]).then(done)
    void time()
    return { ...line, times, done, time, moves: () => shouldMove(current, other, times, false) }
  }

  it.each([
    { heldUp: 'none is', every: Infinity, within: 2_500, moves: true },
    { heldUp: 'one or two are, by chance', every: 15, within: TIMED_MS, moves: true },
    { heldUp: 'more are', every: 6, within: TIMED_MS, moves: false },
  ])('tells whether round trips are held up there: $heldUp', async ({ every, within, moves }) => {
    const t = timing((n) => (n % every === 0 ? 500 : 0))
    await vi.advanceTimersByTimeAsync(within)
    expect(t.done).toHaveBeenCalled()
    expect(t.moves()).toBe(moves)
    expect(new Set(t.asked)).toEqual(new Set([1]))
    expect(t.asked.length).toBeLessThanOrEqual(TIMED_PINGS)
  })

  it('counts one that is held up once, not those that wait for it', async () => {
    const t = timing((n) => (n === 5 ? 1_000 : 0))
    // No more go meanwhile, as they would wait too.
    await vi.advanceTimersByTimeAsync(1_500)
    expect(t.asked.length).toBeLessThan(10)
    await vi.advanceTimersByTimeAsync(TIMED_MS)
    expect(t.times.extraWait(other.key)).toBe(0)
    expect(t.moves()).toBe(true)
  })

  it('asks no more on one it knows by then', async () => {
    const t = timing(() => 0)
    await vi.advanceTimersByTimeAsync(TIMED_MS)
    const { length } = t.asked
    void t.time()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.done).toHaveBeenCalledTimes(2)
    // But for the host to wait for the hello there.
    expect(t.asked.length).toBeLessThanOrEqual(length + 1)
  })

  it('asks nothing on one the session would not move to anyway', async () => {
    const t = timing(() => 0, 290)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.done).toHaveBeenCalled()
    expect(t.asked).toEqual([])
  })

  it('has the host wait for the hello on the others meanwhile', async () => {
    const times = new PathTimes()
    times.sample(current.key, 300)
    times.sample(other.key, 200)
    times.answers(
      'known',
      Array.from({ length: WAITS_LEAST }, () => 100),
    )
    const known = path(100, 100 * KB)
    const { channel } = path(200, 100 * KB)
    const paths = [
      { key: 'known', relay: true, channel: known.channel },
      { ...other, channel },
    ]
    void timePaths(times, current, paths)
    await vi.advanceTimersByTimeAsync(TIMED_MS)
    expect(known.asked).toEqual([1])
  })

  it('takes one that falls silent for held up that long, and learns nothing of one that ends', async () => {
    const silent = timing((n) => (n > 5 ? 60_000 : 0))
    await vi.advanceTimersByTimeAsync(TIMED_MS)
    expect(silent.done).toHaveBeenCalled()
    expect(silent.asked.length).toBeLessThan(WAITS_LEAST)
    expect(silent.times.extraWait(other.key)).toBeGreaterThan(500)
    expect(silent.moves()).toBe(false)
    // A late answer is nobody's.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(silent.times.rtt(other.key)).toBeCloseTo(200, -1)

    const ending = timing(() => 0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ending.done).not.toHaveBeenCalled()
    ending.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(ending.done).toHaveBeenCalled()
    expect(ending.times.unsure(other.key)).toBe(true)
  })

  /**
   * The same with the session's path asked beside it, on which one took `usual` so far, while
   * `aSecond` bytes more than always come over the session.
   */
  function beside(usual: number, ms: number, heldUp: (n: number) => number, aSecond = 0) {
    const times = new PathTimes()
    for (let i = 0; i < WAITS_LEAST; i++) times.sample(current.key, usual)
    times.sample(other.key, 290)
    const lines = { current: path(ms, 100 * KB, heldUp), other: path(290, 100 * KB) }
    const done = vi.fn()
    const others = [{ ...other, channel: lines.other.channel }]
    const from = Date.now()
    const burst = (): number => ((Date.now() - from) * aSecond) / 1000
    void timePaths(times, current, others, { ...lines.current, burst }).then(done)
    return { ...lines, times, done, moves: () => shouldMove(current, other, times, false) }
  }

  it('asks the path in use as well when that is in question, and any other then', async () => {
    const t = beside(300, 300, (n) => (n % 5 === 0 ? 500 : 0))
    expect(t.moves()).toBe(false)
    await vi.advanceTimersByTimeAsync(TIMED_MS)
    expect(t.done).toHaveBeenCalled()
    expect(t.other.asked.length).toBeGreaterThanOrEqual(WAITS_LEAST - 1)
    expect(t.times.extraWait(current.key)).toBeGreaterThan(50)
    expect(t.moves()).toBe(true)
  })

  it('learns nothing of the path in use while a burst comes over it', async () => {
    const t = beside(300, 300, (n) => (n % 5 === 0 ? 500 : 0), BURST_BYTES / 4)
    expect(t.times.question(current.key)).toBe(true)
    await vi.advanceTimersByTimeAsync(TIMED_MS)
    expect(t.done).toHaveBeenCalled()
    expect(t.times.extraWait(current.key)).toBe(0)
    expect(t.moves()).toBe(false)
    // Nor is it asked again right away.
    expect(t.times.inQuestion(current.key)).toBe(false)
    expect(t.times.question(current.key)).toBe(false)
  })

  it('waits for no answer of the path in use where another is better anyway', async () => {
    const t = beside(900, 900, (n) => (n > 2 ? 60_000 : 0))
    await vi.advanceTimersByTimeAsync(2_500)
    expect(t.done).toHaveBeenCalled()
    expect(t.moves()).toBe(true)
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
    const trial = tryPath(channel, 450, standby.pings)
    await vi.advanceTimersByTimeAsync(3_000)
    expect((await trial)!.likely / KB).toBeGreaterThan(100)
    expect(rtts.length).toBeGreaterThan(5)
    for (const ms of rtts) expect(ms).toBeCloseTo(450, -1)
    standby.close()
  })

  it('takes what a trial given up still gets for no answer of the next', async () => {
    const times = new PathTimes()
    const { channel, asked } = path(450, 400 * KB)
    const standby = new AsideConnection(channel, null)
    const time = (cut?: AbortSignal): Promise<void> => {
      const paths = [{ key: 'standby', relay: true, channel, pings: standby.pings }]
      return timePaths(times, { key: 'current', relay: true }, paths, null, cut)
    }
    times.sample('current', 900)
    times.sample('standby', 450)
    const cut = new AbortController()
    const given = time(cut.signal)
    await vi.advanceTimersByTimeAsync(300)
    cut.abort()
    await given
    const { length } = asked
    await vi.advanceTimersByTimeAsync(100)
    expect(asked).toHaveLength(length)
    void time()
    await vi.advanceTimersByTimeAsync(TIMED_MS)
    expect(times.least('standby')).toBeCloseTo(450, -1)
    standby.close()
  })
})

describe('what a comparison waits for', () => {
  /** The handshakes of a comparison, which `open` finishes. */
  function comparing(urgent: boolean) {
    const trial = new PathTrial()
    const close = vi.fn()
    let open = (): void => {}
    const opening = new Promise<string>((resolve) => (open = () => resolve('opened')))
    trial.begin(urgent)
    return { trial, close, open, opened: trial.handshakes(opening, close) }
  }

  it('is given up at once, what opens later closed', async () => {
    const { trial, close, open, opened } = comparing(false)
    trial.giveUp()
    expect(await opened).toBeNull()
    open()
    await vi.advanceTimersByTimeAsync(0)
    expect(close).toHaveBeenCalledWith('opened')
  })

  it('is given up while it leaves a failing path only once the session is gone', async () => {
    const leaving = comparing(true)
    leaving.trial.giveUp()
    leaving.open()
    expect(await leaving.opened).toBe('opened')
    const gone = comparing(true)
    gone.trial.over()
    expect(await gone.opened).toBeNull()
  })
})
