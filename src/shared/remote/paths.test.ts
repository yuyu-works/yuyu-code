import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COMPARE_AGAIN_MS,
  CompareTimer,
  FAILURE_BASE_PENALTY_MS,
  FAILURE_WINDOW_MS,
  JITTER_THRESHOLD_MS,
  JITTER_WEIGHT,
  MAX_JITTER_PENALTY_MS,
  MIN_MOVE_GAIN,
  NO_RELAY_MARGIN,
  PathPings,
  PathTimes,
  RECENT_DROP_COOLDOWN_MS,
  REPEATED_FAILURE_COOLDOWN_MS,
  SLOW_COMPARE_GAP_MS,
  SWEET_SPOT_RTT_MS,
  SWEET_SPOT_SLOPE,
  effectiveRtt,
  failurePenalty,
  jitterPenalty,
  rankPaths,
  shouldMove,
  type PathRef,
} from './paths'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/**
 * A timer whose comparisons open their handshakes as soon as they run, as a device's do; `again`
 * counts those that try only the paths in doubt.
 */
function timer(): { compares: CompareTimer; runs: () => number; again: () => number } {
  let runs = 0
  let seconds = 0
  const compares: CompareTimer = new CompareTimer((again) => {
    runs++
    if (again) seconds++
    compares.started()
  })
  return { compares, runs: () => runs, again: () => seconds }
}

describe('composite stability scoring and cooldown math', () => {
  it('compresses RTT inside the 150ms sweet spot and stays linear above it', () => {
    expect(SWEET_SPOT_RTT_MS).toBe(150)
    expect(SWEET_SPOT_SLOPE).toBe(0.35)
    expect(effectiveRtt(0)).toBe(0)
    expect(effectiveRtt(35)).toBeCloseTo(12.25, 6)
    expect(effectiveRtt(100)).toBeCloseTo(35, 6)
    expect(effectiveRtt(150)).toBeCloseTo(52.5, 6)
    expect(effectiveRtt(151)).toBeCloseTo(53.5, 6)
    expect(effectiveRtt(250)).toBeCloseTo(152.5, 6)
  })

  it('computes jitter penalty above 80ms and caps it at 300ms', () => {
    expect(JITTER_THRESHOLD_MS).toBe(80)
    expect(JITTER_WEIGHT).toBe(0.5)
    expect(MAX_JITTER_PENALTY_MS).toBe(300)
    expect(jitterPenalty([])).toBe(0)
    expect(jitterPenalty([40])).toBe(0)
    expect(jitterPenalty([20, 30, 30, 40, 110])).toBe(0)
    expect(jitterPenalty([20, 30, 30, 40, 190])).toBeCloseTo(40, 6)
    expect(jitterPenalty([20, 20, 20, 20, 900])).toBe(300)
  })

  it('applies fixed-step failure penalties capped at 3 doublings', () => {
    expect(FAILURE_BASE_PENALTY_MS).toBe(120)
    expect(failurePenalty(0)).toBe(0)
    expect(failurePenalty(1)).toBe(120)
    expect(failurePenalty(2)).toBe(240)
    expect(failurePenalty(3)).toBe(480)
    expect(failurePenalty(4)).toBe(480)
    expect(failurePenalty(10)).toBe(480)
  })

  it('tracks single-drop 90s cooldown and repeated-failure 15m cooldown accurately', () => {
    let clock = 1_000_000
    const times = new PathTimes(() => clock)

    expect(times.recentFailureCount('relay sh')).toBe(0)
    expect(times.isCoolingDown('relay sh')).toBe(false)
    expect(times.isRepeatedFailureCoolingDown('relay sh')).toBe(false)

    // First failure triggers 90s immediate cooldown but not repeated-failure cooldown.
    times.failed('relay sh')
    expect(times.recentFailureCount('relay sh')).toBe(1)
    expect(times.isCoolingDown('relay sh')).toBe(true)
    expect(times.isRepeatedFailureCoolingDown('relay sh')).toBe(false)

    clock += RECENT_DROP_COOLDOWN_MS - 1
    expect(times.isCoolingDown('relay sh')).toBe(true)

    clock += 1
    expect(times.isCoolingDown('relay sh')).toBe(false)
    expect(times.recentFailureCount('relay sh')).toBe(1)

    // Second failure 8 minutes after first (within 10m window) starts a full 15m cooldown.
    clock = 1_000_000 + 8 * 60_000
    times.failed('relay sh')
    expect(times.recentFailureCount('relay sh')).toBe(2)
    expect(times.isCoolingDown('relay sh')).toBe(true)
    expect(times.isRepeatedFailureCoolingDown('relay sh')).toBe(true)

    // 12 minutes after second failure (20m after first): recentFailureCount aged out, but
    // the 15-minute repeated-failure cooldown is still active.
    clock += 12 * 60_000
    expect(times.recentFailureCount('relay sh')).toBe(0)
    expect(times.isRepeatedFailureCoolingDown('relay sh')).toBe(true)
    expect(times.isCoolingDown('relay sh')).toBe(true)

    // Exactly 15 minutes after second failure: cooldown expires.
    clock = 1_000_000 + 8 * 60_000 + REPEATED_FAILURE_COOLDOWN_MS
    expect(times.isRepeatedFailureCoolingDown('relay sh')).toBe(false)
    expect(times.isCoolingDown('relay sh')).toBe(false)

    // Two failures spaced > 10m apart do NOT trigger the 15m repeated-failure cooldown.
    times.failed('relay bj')
    clock += FAILURE_WINDOW_MS + 1_000
    times.failed('relay bj')
    expect(times.recentFailureCount('relay bj')).toBe(1)
    expect(times.isRepeatedFailureCoolingDown('relay bj')).toBe(false)
    expect(times.isCoolingDown('relay bj')).toBe(true)
    clock += RECENT_DROP_COOLDOWN_MS
    expect(times.isCoolingDown('relay bj')).toBe(false)
  })

  it('scores relay and direct paths with penaltyMs, jitter, failures, and direct margin', () => {
    let clock = 10_000
    const times = new PathTimes(() => clock)

    for (const ms of [35, 35, 35, 35, 35]) times.sample('relay hot', ms)
    for (const ms of [140, 140, 140, 140, 140]) times.sample('relay overseas', ms)
    for (const ms of [30, 30, 30, 30, 210]) times.sample('relay jittery', ms)
    times.sample('direct lan', 100)

    const hot: PathRef = { key: 'relay hot', relay: true }
    const hotLoaded: PathRef = { key: 'relay hot', relay: true, penaltyMs: 150 }
    const overseas: PathRef = { key: 'relay overseas', relay: true }
    const jittery: PathRef = { key: 'relay jittery', relay: true }
    const lan: PathRef = { key: 'direct lan', relay: false, penaltyMs: 400 }

    expect(times.score(hot)).toBeCloseTo(12.25, 6)
    expect(times.score(hotLoaded)).toBeCloseTo(162.25, 6)
    expect(times.score(overseas)).toBeCloseTo(49, 6)
    // median=30, max=210, jitter=180 -> penalty=(180-80)*0.5=50; effectiveRtt(30)=10.5 -> 60.5
    expect(times.score(jittery)).toBeCloseTo(60.5, 6)
    // Direct ignores relay penaltyMs and divides by NO_RELAY_MARGIN.
    expect(times.score(lan)).toBeCloseTo(effectiveRtt(100) / NO_RELAY_MARGIN, 6)

    // A single failure pushes the 35ms hot relay (+120 => 132.25) well behind the 140ms healthy
    // overseas relay (49.0), and shouldMove switches smoothly.
    times.failed('relay hot')
    expect(times.score(hot)).toBeCloseTo(132.25, 6)
    expect(rankPaths([hot, overseas], times).map((p) => p.key)).toEqual([
      'relay overseas',
      'relay hot',
    ])
    expect(shouldMove(hot, overseas, times, false)).toBe(true)

    // Even without failures, server penaltyMs=150 moves off hot onto healthy overseas.
    clock += FAILURE_WINDOW_MS + 1
    expect(shouldMove(hotLoaded, overseas, times, false)).toBe(true)
  })

  it('enforces MIN_MOVE_GAIN hysteresis on composite score in shouldMove', () => {
    expect(MIN_MOVE_GAIN).toBe(25)
    const times = new PathTimes(() => 1_000)
    times.sample('relay a', 100) // effectiveRtt = 35.0
    times.sample('relay b', 40) // effectiveRtt = 14.0 (ratio 0.4 <= 0.7, gain 21 < 25)
    times.sample('relay c', 10) // effectiveRtt = 3.5 (ratio 0.1 <= 0.7, gain 31.5 >= 25)

    const a: PathRef = { key: 'relay a', relay: true }
    const b: PathRef = { key: 'relay b', relay: true }
    const c: PathRef = { key: 'relay c', relay: true }
    const unknown: PathRef = { key: 'relay unknown', relay: true }

    expect(shouldMove(a, a, times, true)).toBe(false)
    expect(shouldMove(a, b, times, false)).toBe(false)
    expect(shouldMove(a, c, times, false)).toBe(true)
    expect(shouldMove(a, b, times, true)).toBe(true)
    expect(shouldMove(a, unknown, times, false)).toBe(false)
    expect(shouldMove(unknown, b, times, false)).toBe(true)
  })
})

describe('a handshake that may have been held up', () => {
  const current: PathRef = { key: 'relay far', relay: true }
  const other: PathRef = { key: 'relay near', relay: true }
  const direct: PathRef = { key: 'direct lan', relay: false }

  /** The current path 200 ms away, and the others with the samples given. */
  function timed(samples: Record<string, number[]> = {}): PathTimes {
    const times = new PathTimes()
    for (const [key, kept] of Object.entries({ [current.key]: [200, 200, 200], ...samples })) {
      for (const ms of kept) times.sample(key, ms)
    }
    return times
  }

  it.each([
    ['a relay timed for the first time', other, []],
    ['a direct path timed for the first time', direct, []],
    ['a relay that was fast before', other, [40, 42, 41]],
  ])('counts only when the next is no faster: %s', (_name, path, before) => {
    const times = timed({ [path.key]: before })
    times.sample(path.key, 450)
    expect(shouldMove(current, path, times, false)).toBe(false)
    expect(times.doubt(path, current)).toBe(true)
    expect(times.inDoubt(path.key)).toBe(true)

    times.sample(path.key, 40)
    expect(times.inDoubt(path.key)).toBe(false)
    expect(shouldMove(current, path, times, false)).toBe(true)
  })

  it('takes a path that is slow twice for slow, and doubts it no more', () => {
    const times = timed({ [other.key]: [450] })
    expect(times.doubt(other, current)).toBe(true)
    times.sample(other.key, 460)
    expect(times.rtt(other.key)).toBe(450)
    expect(shouldMove(current, other, times, false)).toBe(false)

    times.sample(other.key, 470)
    expect(times.doubt(other, current)).toBe(false)
    expect(times.rtt(other.key)).toBe(460)
  })

  it('doubts no path that could not win anyway', () => {
    // The current one is near enough that nothing is clearly better.
    const near = timed({ [other.key]: [450] })
    for (let i = 0; i < 5; i++) near.sample(current.key, 60)
    expect(near.doubt(other, current)).toBe(false)
    expect(near.rtt(other.key)).toBe(450)

    // Once that one gets slow, something is.
    near.sample(current.key, 450)
    expect(near.doubt(other, current)).toBe(true)

    // Its penalty for a failure is larger than what it could win.
    const failed = timed({ [other.key]: [450] })
    failed.failed(other.key)
    expect(failed.doubt(other, current)).toBe(false)

    expect(timed().doubt(other, current)).toBe(false)
  })
})

describe('the pings that time the path a session is on', () => {
  const here: PathRef = { key: 'relay here', relay: true }

  /**
   * The pings on a path that took `samples`, 40 ms each unless given: how many went, and since when
   * any two in a row were slow.
   */
  function pinging(samples = [40, 40, 40]) {
    const times = new PathTimes()
    for (const ms of samples) times.sample(here.key, ms)
    const slow: number[] = []
    let sent = 0
    const pings = new PathPings(
      times,
      here.key,
      () => sent++,
      (since) => slow.push(since),
    )
    const answeredIn = (ms: number): void => {
      vi.advanceTimersByTime(ms)
      pings.pong()
    }
    return { times, pings, slow, sent: () => sent, answeredIn }
  }

  it('sends another at once after a slow one, and the faster of the two counts', () => {
    const { times, pings, slow, sent, answeredIn } = pinging()
    const score = times.score(here)
    pings.ping()
    answeredIn(500)
    expect(sent()).toBe(2)
    expect(times.score(here)).toBe(score)

    answeredIn(40)
    expect(times.score(here)).toBe(score)
    expect(slow).toEqual([])

    // Nothing of that is left when the next one goes, which is slow for as long as it takes.
    vi.advanceTimersByTime(400)
    pings.ping()
    answeredIn(90)
    expect(sent()).toBe(4)
  })

  it('finds the path slow when both are, by the faster', () => {
    const { times, pings, slow, sent, answeredIn } = pinging()
    const since = Date.now()
    pings.ping()
    answeredIn(500)
    // One of the keepalive's goes meanwhile, whose answer comes after the one awaited.
    vi.advanceTimersByTime(300)
    pings.ping()
    answeredIn(100)
    expect(slow).toEqual([since])
    expect(times.jitterPenalty(here.key)).toBe(jitterPenalty([40, 40, 40, 400]))
    answeredIn(500)
    expect(sent()).toBe(3)

    // The next slow one is checked by another of its own.
    pings.ping()
    answeredIn(500)
    expect(sent()).toBe(5)
    expect(slow).toHaveLength(1)
  })

  it('waits for the second no longer than the first took', () => {
    const { times, pings, slow, sent, answeredIn } = pinging()
    pings.ping()
    answeredIn(500)
    vi.advanceTimersByTime(499)
    expect(slow).toEqual([])
    // The time the computer sleeps meanwhile is not the ping's.
    vi.setSystemTime(Date.now() + 3_600_000)
    vi.advanceTimersByTime(1)
    expect(slow).toHaveLength(1)
    expect(times.jitterPenalty(here.key)).toBe(jitterPenalty([40, 40, 40, 500]))

    answeredIn(500)
    expect(sent()).toBe(2)
  })

  it('checks the handshake a session begins with, which the faster of the two counts for', () => {
    const fresh = pinging([500])
    fresh.pings.begin()
    expect(fresh.sent()).toBe(1)
    fresh.answeredIn(40)
    expect(fresh.times.rtt(here.key)).toBe(40)
    expect(fresh.slow).toEqual([])

    // Both are slow on a path known to be faster.
    const known = pinging([40, 40, 40, 500])
    const since = Date.now()
    known.pings.begin()
    known.answeredIn(400)
    expect(known.times.jitterPenalty(here.key)).toBe(jitterPenalty([40, 40, 40, 400]))
    expect(known.slow).toEqual([since])

    // One no slower than ever is not doubted for a ping that is.
    const quick = pinging([40])
    quick.pings.begin()
    vi.advanceTimersByTime(40)
    expect(quick.times.rtt(here.key)).toBe(40)
    expect(quick.sent()).toBe(1)
  })

  it('has a comparison wait for a check, though not once the session left the path', async () => {
    const { pings, answeredIn } = pinging([500])
    let compared = 0
    const compare = (): Promise<number> => pings.checked().then(() => ++compared)
    await compare()
    expect(compared).toBe(1)

    pings.begin()
    const waiting = compare()
    await Promise.resolve()
    expect(compared).toBe(1)
    answeredIn(40)
    await waiting
    expect(compared).toBe(2)

    pings.begin()
    const left = compare()
    pings.stop()
    await left
    expect(compared).toBe(3)
  })

  it('finds nothing once the session left the path', () => {
    const { pings, slow, answeredIn } = pinging()
    pings.ping()
    answeredIn(500)
    pings.stop()
    vi.advanceTimersByTime(1_000)
    expect(slow).toEqual([])
  })
})

describe('when a device compares its paths', () => {
  it('compares once per gap however often pings come back slow', () => {
    const { compares, runs } = timer()
    compares.slow(Date.now())
    vi.advanceTimersByTime(0)
    expect(runs()).toBe(1)

    // An idle connection pings about every 10 s; each of these is slow.
    for (let ping = 0; ping < 11; ping++) {
      vi.advanceTimersByTime(10_000)
      compares.slow(Date.now())
    }
    expect(runs()).toBe(1)

    // The slow pings are not dropped: one comparison follows once the gap is over.
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS - 110_000)
    expect(runs()).toBe(2)
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS)
    expect(runs()).toBe(2)
  })

  it('compares at once for slow pings long after the last comparison', () => {
    const { compares, runs } = timer()
    compares.started()
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS)
    compares.slow(Date.now())
    vi.advanceTimersByTime(0)
    expect(runs()).toBe(1)
  })

  it('compares again at once for slow pings that a comparison was begun during', () => {
    const { compares, runs } = timer()
    // Coming to the front pings and compares, which may be over before the pings are.
    const since = Date.now()
    compares.started()
    vi.advanceTimersByTime(1_000)
    compares.slow(since)
    vi.advanceTimersByTime(0)
    expect(runs()).toBe(1)
  })

  it('compares at once for a network change or coming to the front, inside the gap', () => {
    const { compares, runs } = timer()
    compares.slow(Date.now())
    vi.advanceTimersByTime(0)
    vi.advanceTimersByTime(10_000)
    compares.slow(Date.now())

    compares.soon(0)
    vi.advanceTimersByTime(0)
    expect(runs()).toBe(2)
    // That comparison took the slow pings' place, and the gap starts again from it.
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS / 2)
    expect(runs()).toBe(2)
    compares.slow(Date.now())
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS / 2 - 1)
    expect(runs()).toBe(2)
    vi.advanceTimersByTime(1)
    expect(runs()).toBe(3)
  })

  it('counts a comparison off a failing path toward the gap', () => {
    const { compares, runs } = timer()
    // A draining region compares at once without the timer, and says so.
    compares.started()
    vi.advanceTimersByTime(1)
    compares.slow(Date.now())
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS - 2)
    expect(runs()).toBe(0)
    vi.advanceTimersByTime(1)
    expect(runs()).toBe(1)
  })

  it('tries what a comparison left in doubt once more, unless another comes first', () => {
    const { compares, runs, again } = timer()
    compares.again()
    vi.advanceTimersByTime(COMPARE_AGAIN_MS - 1)
    expect(runs()).toBe(0)
    vi.advanceTimersByTime(1)
    expect([runs(), again()]).toEqual([1, 1])

    compares.again()
    compares.soon(1_000)
    vi.advanceTimersByTime(COMPARE_AGAIN_MS)
    expect([runs(), again()]).toEqual([2, 1])
  })

  it('compares no more once stopped', () => {
    const { compares, runs } = timer()
    compares.soon(1_000)
    compares.again()
    compares.stop()
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS)
    expect(runs()).toBe(0)
  })
})
