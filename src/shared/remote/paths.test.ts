import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BEAT_MS, DEVICE_RELAY_KEEPALIVE, Keepalive } from './keepalive'
import {
  ASK_AGAIN_MS,
  ASKED_MS,
  AWAY_COMPARE_MS,
  BACKLOG_MS,
  BEHIND_MS,
  BURST_BYTES,
  CARRIED_MS,
  CARRIES_ENOUGH,
  COMPARE_AGAIN_MS,
  CompareTimer,
  FAILURE_BASE_PENALTY_MS,
  FAILURE_WINDOW_MS,
  HOLD_MS,
  JITTER_THRESHOLD_MS,
  JITTER_WEIGHT,
  LATE_MS,
  LOAD_BYTES,
  MAX_JITTER_PENALTY_MS,
  MIN_MOVE_GAIN,
  NEAR_MS,
  NO_RELAY_MARGIN,
  PathPings,
  PathTimes,
  RECENT_DROP_COOLDOWN_MS,
  REPEATED_FAILURE_COOLDOWN_MS,
  RETURN_MS,
  SLOW_COMPARE_GAP_MS,
  SWEET_SPOT_RTT_MS,
  SWEET_SPOT_SLOPE,
  TRY_AGAIN_MS,
  UNTRIED_MS,
  WAIT_WEIGHT,
  WAITS_LEAST,
  WAITS_MS,
  WORSE_COMPARE_GAP_MS,
  effectiveRtt,
  failurePenalty,
  jitterPenalty,
  rankPaths,
  roundTrips,
  shouldCarry,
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

describe('what a path holds up and carries', () => {
  const KB = 1024
  const lossy: PathRef = { key: 'lossy', relay: true }
  const steady: PathRef = { key: 'steady', relay: true }

  /** Round trips of `ms`, every fifth of which took 400 ms longer at first when `held`. */
  function time(times: PathTimes, key: string, ms: number, held = false, count = WAITS_LEAST) {
    for (let i = 1; i <= count; i++) times.sample(key, ms, held && i % 5 === 0 ? ms + 400 : ms)
  }

  it('counts how much longer they take on average, once three were held up or twenty timed', () => {
    const times = new PathTimes()
    time(times, steady.key, 300, false, WAITS_LEAST - 1)
    expect(times.extraWait(steady.key)).toBeNull()
    times.sample(steady.key, 300)
    time(times, lossy.key, 230, true, 10)
    expect(times.extraWait(lossy.key)).toBeNull()
    time(times, lossy.key, 230, true, 5)
    expect(times.extraWait(lossy.key)).toBeCloseTo((3 * 400) / WAITS_LEAST)
    time(times, lossy.key, 230, true, 10)
    expect(times.extraWait(lossy.key)).toBeCloseTo((5 * 400) / 25)
    expect(times.extraWait(steady.key)).toBe(0)
    // The median is the nearer one's, and somebody still waits less for the other on average.
    time(times, lossy.key, 230, true, 60)
    expect(rankPaths([lossy, steady], times)).toEqual([steady, lossy])

    vi.advanceTimersByTime(WAITS_MS + 1)
    expect(times.extraWait(lossy.key)).toBeNull()
    expect(rankPaths([lossy, steady], times)).toEqual([lossy, steady])
  })

  it('takes one or two for chance, and a round trip that got longer for no such wait', () => {
    const times = new PathTimes()
    time(times, steady.key, 40)
    for (let i = 0; i < 2; i++) times.sample(steady.key, 40, 900)
    expect(times.extraWait(steady.key)).toBe(0)
    time(times, steady.key, 240, false, 10)
    expect(times.rtt(steady.key)).toBe(240)
    expect(times.extraWait(steady.key)).toBe(0)
  })

  it('expects of a relay not known yet what the best one holds up, and of no address any', () => {
    const times = new PathTimes()
    const held = 80 * WAIT_WEIGHT
    time(times, lossy.key, 230, true)
    expect(times.heldUp(lossy)).toBe(held)
    expect(times.heldUp({ key: 'new relay', relay: true })).toBe(held)
    expect(times.heldUp({ key: 'new address', relay: false })).toBe(0)
    time(times, steady.key, 250)
    expect(times.heldUp({ key: 'new relay', relay: true })).toBe(0)
  })

  it('goes for the line somebody waits least for, not for the shortest', () => {
    const times = new PathTimes()
    time(times, steady.key, 300)
    // Where packets are lost: three of twenty round trips take 430 ms longer.
    const lose = (key: string, ms: number, longer: number) => {
      for (let i = 0; i < 60; i++) times.sample(key, ms, i % 20 < 3 ? ms + longer : ms)
    }
    times.sample(lossy.key, 230)
    times.began(lossy.key)
    lose(lossy.key, 230, 430)
    expect(times.hasRisen(lossy.key)).toBe(true)
    expect(rankPaths([lossy, steady], times)).toEqual([steady, lossy])
    expect(shouldMove(lossy, steady, times, false)).toBe(true)
    // A path that is little more than the two ends is left for no such reason.
    const near = { key: 'near', relay: false }
    lose(near.key, 5, 205)
    expect(shouldMove(near, steady, times, false)).toBe(false)
    expect(times.heldUp(near)).toBeCloseTo((3 * 205) / 20)
  })

  it('goes back to a path it left only when that is better by far, for a while', () => {
    const times = new PathTimes()
    time(times, lossy.key, 230)
    times.sample(steady.key, 160)
    expect(shouldMove(lossy, steady, times, false)).toBe(true)
    times.moved(steady.key, lossy.key, false)
    expect(shouldMove(lossy, steady, times, false)).toBe(false)
    // Off a path that fails it is as good as any.
    expect(shouldMove(lossy, steady, times, true)).toBe(true)
    vi.advanceTimersByTime(RETURN_MS)
    expect(shouldMove(lossy, steady, times, false)).toBe(true)

    times.moved(steady.key, lossy.key, false)
    for (let i = 0; i < 3; i++) times.sample(steady.key, 40)
    expect(shouldMove(lossy, steady, times, false)).toBe(true)
  })

  it('goes back sooner off one that has got far slower since it moved there', () => {
    const times = new PathTimes()
    time(times, steady.key, 300)
    times.sample(lossy.key, 160)
    expect(shouldMove(steady, lossy, times, false)).toBe(true)
    times.moved(steady.key, lossy.key, false)
    times.began(lossy.key)
    time(times, lossy.key, 160, true)
    expect(shouldMove(lossy, steady, times, false)).toBe(true)
    // Not off one that was so when the session came, or as it was last compared.
    times.settled(lossy.key)
    expect(shouldMove(lossy, steady, times, false)).toBe(false)
  })

  it('says what is usual where most were held up, and takes two of twenty for chance', () => {
    const often = { usual: 310, extra: (3 * 590) / 5, sure: true }
    expect(roundTrips([300, 900, 310, 900, 900])).toEqual(often)
    const steady = Array.from({ length: WAITS_LEAST - 2 }, () => 300)
    expect(roundTrips([...steady, 900, 900])).toEqual({ usual: 300, extra: 0, sure: true })
    expect(roundTrips([...steady, 900, 900, 900]).extra).toBeCloseTo((3 * 600) / 21)
    // Few came as they were held up for most of the time there was.
    expect(roundTrips([300, 300, 4_300])).toEqual({ usual: 300, extra: 4_000 / 3, sure: false })
  })

  it('goes by what a path was asked, not by the pings of a session on it, for a while', () => {
    const times = new PathTimes()
    time(times, lossy.key, 230, true)
    times.sample(lossy.key, 900)
    expect(times.unsure(lossy.key)).toBe(true)
    times.answers(
      lossy.key,
      Array.from({ length: WAITS_LEAST }, () => 220),
    )
    expect(times.unsure(lossy.key)).toBe(false)
    expect(times.heldUp(lossy)).toBe(0)
    time(times, lossy.key, 230, true)
    expect(times.extraWait(lossy.key)).toBe(0)
    vi.advanceTimersByTime(ASKED_MS)
    expect(times.unsure(lossy.key)).toBe(true)
    expect(times.extraWait(lossy.key)).toBe(80)

    // One that took most of the time there was may have been held up by chance.
    times.answers(lossy.key, [230, 230, 4_230])
    expect(times.extraWait(lossy.key)).toBeCloseTo(4_000 / 3)
    vi.advanceTimersByTime(ASK_AGAIN_MS)
    expect(times.unsure(lossy.key)).toBe(true)
  })

  it('is usually as far as it was when asked, whatever held up a handshake since', () => {
    const times = new PathTimes()
    for (const ms of [230, 900, 900, 900]) times.sample(lossy.key, ms)
    times.answers(
      lossy.key,
      Array.from({ length: WAITS_LEAST }, () => 230),
    )
    for (const ms of [900, 900]) times.sample(lossy.key, ms)
    expect(times.rtt(lossy.key)).toBe(230)
  })

  it('has a path asked for one that was held up, not one that is known to do that', () => {
    const times = new PathTimes()
    time(times, steady.key, 230)
    expect(times.inQuestion(steady.key)).toBe(false)
    expect(times.question(steady.key)).toBe(true)
    expect(times.inQuestion(steady.key)).toBe(true)
    const none = Array.from({ length: WAITS_LEAST }, () => 230)
    times.answers(steady.key, none)
    expect(times.inQuestion(steady.key)).toBe(false)
    // Nor one that was asked just now.
    expect(times.question(steady.key)).toBe(false)
    vi.advanceTimersByTime(ASK_AGAIN_MS)
    expect(times.question(steady.key)).toBe(true)
    times.answers(steady.key, [...none, 630, 630, 630])
    vi.advanceTimersByTime(ASK_AGAIN_MS)
    expect(times.question(steady.key)).toBe(false)
    expect(times.inQuestion(steady.key)).toBe(false)
    // Nor one that is little more than the two ends.
    time(times, 'near', NEAR_MS - 1)
    expect(times.question('near')).toBe(false)
  })

  it('has a path asked again once the pings on it are held up far more than it was known to', () => {
    const times = new PathTimes()
    times.answers(
      lossy.key,
      Array.from({ length: 2 * WAITS_LEAST }, (_, i) => (i % 10 === 0 ? 630 : 230)),
    )
    times.settled(lossy.key)
    time(times, lossy.key, 230, false, WAITS_LEAST)
    expect(times.inQuestion(lossy.key)).toBe(false)
    for (let i = 0; i < 40; i++) times.sample(lossy.key, 230, i % 2 === 0 ? 630 : 230)
    expect(times.inQuestion(lossy.key)).toBe(true)
    // As a session's pings wait for what it loses as well, that alone excuses no way back.
    times.moved(steady.key, lossy.key, false)
    times.sample(steady.key, 100)
    expect(times.hasRisen(lossy.key)).toBe(true)
    expect(times.hasRisen(lossy.key, true)).toBe(false)
  })

  it('has a path asked again a while after it happened to hold nothing up', () => {
    const times = new PathTimes()
    times.answers(lossy.key, Array(WAITS_LEAST).fill(230))
    for (let i = 0; i < 40; i++) times.sample(lossy.key, 230, i % 5 === 0 ? 630 : 230)
    // It was no better when the session settled on it.
    times.settled(lossy.key)
    expect(times.inQuestion(lossy.key)).toBe(false)
    vi.advanceTimersByTime(ASK_AGAIN_MS)
    expect(times.hasRisen(lossy.key)).toBe(false)
    expect(times.inQuestion(lossy.key)).toBe(true)
    // What is known by now is no reason.
    times.answers(
      lossy.key,
      Array.from({ length: WAITS_LEAST }, (_, i) => (i % 5 === 0 ? 630 : 230)),
    )
    for (let i = 0; i < 40; i++) times.sample(lossy.key, 230, i % 5 === 0 ? 630 : 230)
    vi.advanceTimersByTime(ASK_AGAIN_MS)
    expect(times.inQuestion(lossy.key)).toBe(false)
  })

  it('takes one asked during a burst to hold nothing up for a while, then has it asked', () => {
    const times = new PathTimes()
    const held = Array.from({ length: 2 * WAITS_LEAST }, (_, i) => (i % 5 === 0 ? 630 : 230))
    for (const ms of held) times.sample(lossy.key, 230, ms)
    expect(times.extraWait(lossy.key)).toBeGreaterThan(0)
    times.disturbed(lossy.key)
    expect(times.extraWait(lossy.key)).toBe(0)
    expect(times.inQuestion(lossy.key)).toBe(false)
    expect(times.question(lossy.key)).toBe(false)
    vi.advanceTimersByTime(ASK_AGAIN_MS)
    expect(times.inQuestion(lossy.key)).toBe(true)
    expect(times.question(lossy.key)).toBe(true)
    // What an earlier answer said counts on.
    times.answers(lossy.key, held)
    const extra = times.extraWait(lossy.key)
    times.disturbed(lossy.key)
    expect(times.extraWait(lossy.key)).toBe(extra)
    vi.advanceTimersByTime(ASK_AGAIN_MS)
    expect(times.extraWait(lossy.key)).toBe(extra)
  })

  it('knows of a path on another network only what was usual on the last one', () => {
    const times = new PathTimes()
    time(times, lossy.key, 100, true)
    times.sample(lossy.key, 800)
    time(times, steady.key, 300)
    times.carries(lossy.key, 18 * KB)
    times.needs(20 * KB)
    times.moved(lossy.key, steady.key, true)
    expect(shouldMove(steady, lossy, times, false)).toBe(false)
    times.networkChanged()
    expect(times.rtt(lossy.key)).toBe(100)
    expect(times.heldUp(lossy)).toBe(0)
    expect(times.pace(lossy.key)).toBeNull()
    expect(shouldMove(steady, lossy, times, false)).toBe(true)
    // It may still turn out so by one round trip there that was held up.
    expect(times.awayFrom(steady.key)).toBe(true)
    // The first round trip there replaces what was usual on the last one.
    times.sample(lossy.key, 240)
    expect(times.rtt(lossy.key)).toBe(240)
    times.sample(lossy.key, 220)
    expect(times.rtt(lossy.key)).toBe(230)
  })

  it('looks for a way back for a while, or as long as the path it left has answered sooner', () => {
    const times = new PathTimes()
    expect(times.awayFrom(steady.key)).toBe(false)
    times.sample(lossy.key, 230)
    times.sample(steady.key, 160)
    times.moved(lossy.key, steady.key, false)
    expect(times.awayFrom(steady.key)).toBe(true)
    vi.advanceTimersByTime(RETURN_MS + AWAY_COMPARE_MS)
    expect(times.awayFrom(steady.key)).toBe(false)
    // Most of the handshakes there may have been held up since.
    for (const ms of [150, 600, 600, 600]) times.sample(lossy.key, ms)
    expect(times.awayFrom(steady.key)).toBe(true)
  })

  it('is not away from a path it came back to when the one it moved to went', () => {
    const times = new PathTimes()
    for (const ms of [200, 230, 260]) times.sample(lossy.key, ms)
    times.sample(steady.key, 160)
    times.moved(lossy.key, steady.key, false)
    times.failed(steady.key)
    times.began(lossy.key)
    expect(times.awayFrom(lossy.key)).toBe(false)
  })

  it('takes no path for its quick answers that carries too little for what came of late', () => {
    const times = new PathTimes()
    times.sample(lossy.key, 100)
    times.sample(steady.key, 400)
    times.carries(lossy.key, 18 * KB)
    times.needs(10 * KB)
    expect(shouldMove(steady, lossy, times, false)).toBe(true)
    times.needs(20 * KB)
    expect(shouldMove(steady, lossy, times, false)).toBe(false)
    expect(shouldMove(steady, lossy, times, true)).toBe(true)
    // It may carry more than a trial saw, but that is no reason to go there.
    times.carries(lossy.key, 100 * KB, 18 * KB)
    expect(shouldMove(steady, lossy, times, false)).toBe(false)
    times.carries(lossy.key, 18 * KB)
    // One that carries no more itself is no reason to stay.
    times.carries(steady.key, 18 * KB)
    expect(shouldMove(steady, lossy, times, false)).toBe(true)
    times.carries(steady.key, 40 * KB)
    expect(shouldMove(steady, lossy, times, false)).toBe(false)
    // Nor is what a path carried that gets through anything soon.
    times.needs(2 * CARRIES_ENOUGH)
    times.carries(lossy.key, CARRIES_ENOUGH)
    expect(shouldMove(steady, lossy, times, false)).toBe(true)
  })

  it('has a path tried again a while after a trial, not after a backlog there', () => {
    const times = new PathTimes()
    expect(times.mayTry(steady.key)).toBe(true)
    times.carries(steady.key, 20 * KB, 10 * KB)
    times.carries(lossy.key, 20 * KB)
    expect(times.mayTry(steady.key)).toBe(false)
    vi.advanceTimersByTime(TRY_AGAIN_MS)
    expect(times.mayTry(steady.key)).toBe(true)
    // It counts for no less until then.
    expect(times.pace(steady.key)).toBe(20 * KB)
    expect(times.mayTry(lossy.key)).toBe(false)
    vi.advanceTimersByTime(CARRIED_MS - TRY_AGAIN_MS)
    expect(times.mayTry(lossy.key)).toBe(true)
  })

  it('takes none that carries less than the one it moved to for a backlog', () => {
    const times = new PathTimes()
    times.sample(lossy.key, 100)
    times.sample(steady.key, 400)
    times.carries(lossy.key, 30 * KB)
    times.carries(steady.key, 280 * KB)
    times.needs(5 * KB)
    times.moved('direct', steady.key, true)
    expect(shouldMove(steady, lossy, times, false)).toBe(false)
    vi.advanceTimersByTime(RETURN_MS)
    expect(shouldMove(steady, lossy, times, false)).toBe(true)
  })

  it('gets a backlog through by the path that carries clearly the most', () => {
    const times = new PathTimes()
    const some = { key: 'some', relay: true }
    const most = { key: 'most', relay: true }
    const carry = (current: PathRef, lastedMs = 0) =>
      shouldCarry(current, [lossy, some, steady, most], times, lastedMs)
    for (const { key } of [lossy, some, steady, most]) times.sample(key, 300)
    expect(carry(lossy)).toBeNull()
    times.carries(lossy.key, 20 * KB)
    times.carries(some.key, 29 * KB)
    expect(carry(lossy)).toBeNull()
    times.carries(some.key, 30 * KB)
    times.carries(most.key, 200 * KB)
    expect(carry(lossy)).toBe(most)
    expect(carry(some)).toBe(most)
    expect(carry(most)).toBeNull()

    // Nobody knows of the last one, so it is the one to look at when it goes on and none is known.
    vi.advanceTimersByTime(CARRIED_MS)
    times.carries(lossy.key, 20 * KB)
    times.carries(some.key, 20 * KB)
    times.carries(most.key, 20 * KB)
    expect(carry(lossy, UNTRIED_MS - 1)).toBeNull()
    expect(carry(lossy, UNTRIED_MS)).toBe(steady)
  })
})

describe('the pings that time the path a session is on', () => {
  const here: PathRef = { key: 'relay here', relay: true }

  /**
   * The pings on a path that took `samples`, 40 ms each unless given: how many went, and when those
   * did that were held up, or slow two in a row.
   */
  function pinging(samples = [40, 40, 40]) {
    const times = new PathTimes()
    for (const ms of samples) times.sample(here.key, ms)
    const slow: number[] = []
    const heldUp: number[] = []
    let sent = 0
    const pings = new PathPings(
      times,
      here.key,
      () => sent++,
      (since) => slow.push(since),
      {
        relay: true,
        received: () => 0,
        backlog: () => {},
        heldUp: (since) => heldUp.push(since),
      },
    )
    const answeredIn = (ms: number): void => {
      vi.advanceTimersByTime(ms)
      pings.pong()
    }
    return { times, pings, slow, heldUp, sent: () => sent, answeredIn }
  }

  it('counts upload pings in order without timing them or moving to another path', () => {
    const { times, pings, slow, sent, answeredIn } = pinging()
    pings.untimed()
    answeredIn(900)
    pings.untimed()
    vi.advanceTimersByTime(500)
    pings.ping()
    pings.untimed()
    answeredIn(5)
    answeredIn(35)
    answeredIn(900)
    expect(sent()).toBe(4)
    expect(times.takeLast(here.key)).toBe(40)
    expect(times.rtt(here.key)).toBe(40)
    expect(slow).toEqual([])
  })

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

  it('tells of one that was held up though the second was quick, not of jitter', () => {
    const { pings, slow, heldUp, answeredIn } = pinging()
    const since = Date.now()
    pings.ping()
    answeredIn(500)
    expect(heldUp).toEqual([])
    answeredIn(40)
    expect(heldUp).toEqual([since])
    pings.ping()
    answeredIn(100)
    answeredIn(40)
    expect(heldUp).toEqual([since])
    expect(slow).toEqual([])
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
    expect([fresh.slow, fresh.heldUp]).toEqual([[], []])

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

  it('finds the path slow once it has risen from what it took when the session settled', () => {
    const { times, pings, slow, answeredIn } = pinging([150])
    const ping = (ms: number): number => {
      const since = Date.now()
      pings.ping()
      answeredIn(ms)
      return since
    }
    pings.begin()
    answeredIn(150)
    // Less than half as long again is no rise, and neither one ping nor two show one.
    for (const ms of [220, 220, 220, 220, 220, 290, 290]) ping(ms)
    expect(slow).toEqual([])
    const since = ping(290)
    expect(slow).toEqual([since])

    // It has until a comparison leaves the session there, and may rise again from then on.
    ping(290)
    expect(slow).toHaveLength(2)
    times.settled(here.key)
    for (const ms of [290, 290, 290, 430, 430, 430]) ping(ms)
    expect(slow).toHaveLength(2)
    for (const ms of [440, 440, 440]) ping(ms)
    expect(slow).toHaveLength(3)
  })

  it('has the path rise from where a comparison left it, however low its median gets by chance', () => {
    const { times } = pinging([])
    const samples = (...kept: number[]): void => kept.forEach((ms) => times.sample(here.key, ms))
    samples(100, 100, 100, 100, 100)
    times.began(here.key)
    samples(160, 160, 160)
    expect(times.hasRisen(here.key)).toBe(true)
    times.settled(here.key)
    expect(times.hasRisen(here.key)).toBe(false)

    // Three quick ones are chance, so 160 ms is no rise after them either.
    samples(100, 100, 100)
    times.settled(here.key)
    samples(160, 160, 160)
    expect(times.hasRisen(here.key)).toBe(false)

    // Five are not: the path is as fast as it was.
    samples(100, 100, 100, 100, 100)
    times.settled(here.key)
    samples(160, 160, 160)
    expect(times.hasRisen(here.key)).toBe(true)

    // Nor is what it took on another session's time anything to go by.
    times.began(here.key)
    samples(100, 100, 100)
    times.began(here.key)
    samples(160, 160, 160)
    expect(times.hasRisen(here.key)).toBe(true)
  })

  it('takes no jitter of a near path for a rise', () => {
    const { times, pings, slow, answeredIn } = pinging([20])
    pings.begin()
    answeredIn(20)
    for (const ms of [38, 38, 38, 55, 55, 55, 55]) {
      pings.ping()
      answeredIn(ms)
    }
    expect(times.rtt(here.key)).toBe(55)
    expect(slow).toEqual([])
  })

  it('learns nothing from an answer that waited behind something long', () => {
    const { times, pings, slow, sent, answeredIn } = pinging()
    const score = times.score(here)
    // It came while the ping was out, or shortly before.
    pings.ping()
    pings.hold()
    answeredIn(500)
    pings.hold()
    vi.advanceTimersByTime(HOLD_MS - 1)
    pings.ping()
    answeredIn(500)
    expect(sent()).toBe(2)

    // Or while a slow one was checked, whose own answer may have waited just as well.
    vi.advanceTimersByTime(HOLD_MS)
    pings.ping()
    answeredIn(500)
    expect(sent()).toBe(4)
    pings.hold()
    answeredIn(400)
    expect(times.score(here)).toBe(score)
    expect(slow).toEqual([])

    // Once that is over, two slow ones are the path's again.
    vi.advanceTimersByTime(HOLD_MS)
    pings.ping()
    answeredIn(500)
    answeredIn(400)
    expect(slow).toHaveLength(1)
  })

  it('counts each answer for the ping it is to', () => {
    const { times, pings, slow, answeredIn } = pinging([450, 450, 450])
    pings.beat()
    vi.advanceTimersByTime(300)
    pings.ping()
    answeredIn(150)
    expect(times.rtt(here.key)).toBe(450)
    answeredIn(300)
    for (let i = 0; i < 5; i++) {
      pings.ping()
      answeredIn(450)
    }
    expect(times.jitterPenalty(here.key)).toBe(0)
    expect(slow).toEqual([])
  })

  it('goes by the handshake of a new path when the check of it is held up', () => {
    const fresh = pinging([90])
    fresh.pings.begin()
    fresh.pings.hold()
    vi.advanceTimersByTime(90)
    expect(fresh.times.rtt(here.key)).toBe(90)

    // One that was held up itself is found out all the same.
    const stalled = pinging([900])
    stalled.pings.begin()
    stalled.pings.hold()
    stalled.answeredIn(110)
    expect(stalled.times.rtt(here.key)).toBe(110)

    // A path known to be faster is not taken for slow.
    const known = pinging([40, 40, 40, 900])
    known.pings.begin()
    known.pings.hold()
    known.answeredIn(400)
    expect(known.times.jitterPenalty(here.key)).toBe(0)
    expect([fresh.slow, stalled.slow, known.slow]).toEqual([[], [], []])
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

describe('the pings of a session whose host has more to say', () => {
  const KB = 1024

  /** The pings of a session on a path that takes `usual`, every 10 s, while `aSecond` comes. */
  function talking({ relay = true, usual = 230, aSecond = 18 * KB }) {
    const here: PathRef = { key: 'here', relay }
    const times = new PathTimes()
    for (let i = 0; i < 3; i++) times.sample(here.key, usual)
    let received = 0
    let sent = 0
    const slow = vi.fn()
    const backlog = vi.fn()
    const heldUp = vi.fn()
    const pings = new PathPings(times, here.key, () => sent++, slow, {
      relay,
      received: () => received,
      backlog,
      heldUp,
    })
    const pass = (ms: number): void => {
      vi.advanceTimersByTime(ms)
      received += (aSecond * ms) / 1000
    }
    /**
     * A ping that takes `ms`, by whose answer the host has been `behind` for so long and `more`
     * bytes came than always do. One that goes at once to check it takes as long as usual.
     */
    const ping = (ms: number, behind?: number, more = 0): void => {
      const before = sent
      pings.ping()
      pass(ms)
      received += more
      pings.pong(behind)
      if (sent > before + 1) {
        pass(usual)
        pings.pong(behind)
      }
      pass(10_000 - ms)
    }
    return { times, here, pings, slow, backlog, heldUp, ping, pass }
  }

  it('says nothing of the path by one that waited behind it, but that it may be asked', () => {
    const { times, here, slow, heldUp, ping } = talking({})
    const score = times.score(here)
    ping(1_500)
    expect(heldUp).toHaveBeenCalledTimes(1)
    // Nor that, once the host has been behind for a while, as it says or as one before was late too.
    for (const behind of [undefined, 60_000]) ping(1_500, behind)
    expect(heldUp).toHaveBeenCalledTimes(1)
    ping(1_500, 0)
    expect(heldUp).toHaveBeenCalledTimes(2)
    // Nor behind a burst.
    ping(1_500, 0, BURST_BYTES)
    expect(heldUp).toHaveBeenCalledTimes(2)
    expect(times.score(here)).toBe(score)
    expect(slow).not.toHaveBeenCalled()
    // Unless even so it was quicker than known.
    for (let i = 0; i < 5; i++) ping(200, 60_000)
    expect(times.rtt(here.key)).toBe(200)
  })

  it('counts one that was held up while no more came than always does', () => {
    const { times, here, ping } = talking({ aSecond: 6 * KB })
    for (let i = 0; i < 30; i++) ping(i % 5 === 4 ? 1_000 : 230, 0)
    const extra = times.extraWait(here.key)
    expect(extra).toBeCloseTo((6 * 770) / 33)
    // Not one that waited behind something longer, or while more waits than the path carries.
    ping(1_000, 0, LOAD_BYTES)
    ping(1_000, LATE_MS)
    expect(times.extraWait(here.key)).toBe(extra)
  })

  it('takes for a burst what comes beyond what always does', () => {
    const { pings, ping } = talking({ aSecond: 20 * KB })
    const first = pings.countMore()
    ping(230, 0)
    // Nobody knows yet what always comes.
    expect(first()).toBe(200 * KB)
    ping(230, 0)
    ping(230, 0)
    const more = pings.countMore()
    ping(230, 0)
    expect(more()).toBeCloseTo(0)
    ping(230, 0, BURST_BYTES)
    expect(more()).toBeCloseTo(BURST_BYTES)
  })

  it.each([
    ['its host says so', 300, [BACKLOG_MS - 10_000, BACKLOG_MS - 1, BACKLOG_MS]],
    ['an older host answers late each time', 230 + BEHIND_MS, [undefined, undefined, undefined]],
  ])('is behind once for 20 s %s', (_, ms, behind) => {
    const { times, here, pings, backlog, ping } = talking({})
    ping(ms, behind[0])
    ping(ms, behind[1])
    expect(pings.backlogMs).toBe(0)
    expect(times.pace(here.key)).toBeNull()
    ping(ms, behind[2])
    expect(backlog).toHaveBeenCalledTimes(1)
    expect(pings.backlogMs).toBeGreaterThanOrEqual(BACKLOG_MS)
    expect(times.pace(here.key)).toBeCloseTo(18 * KB)
    // It is over with the first ping that found nothing waiting, or of an older host the second.
    if (behind[0] === undefined) ping(230)
    ping(230, behind[0] && 0)
    expect(pings.backlogMs).toBe(0)
  })

  it.each([
    ['its host says so', 300, BACKLOG_MS],
    ['an older host answers late each time', 230 + BEHIND_MS, undefined],
  ])('is behind though only long messages come, when %s', (_, ms, behind) => {
    const { times, here, pings, slow, backlog, pass, ping } = talking({})
    const score = times.score(here)
    ping(230, behind && 0)
    // While they do, its keepalive beats and pings no more.
    for (let beat = 0; beat < 30; beat++) {
      pings.beat()
      pings.hold()
      pass(ms)
      pings.pong(behind)
      pass(BEAT_MS - ms)
    }
    expect(pings.backlogMs).toBeGreaterThanOrEqual(BACKLOG_MS)
    expect(backlog).toHaveBeenCalled()
    expect(times.pace(here.key)).toBeCloseTo(18 * KB)
    // It says nothing else of the path.
    expect(times.score(here)).toBe(score)
    expect(slow).not.toHaveBeenCalled()
  })

  it('goes on at an older host though one of its answers was in time', () => {
    const { pings, ping } = talking({})
    const late = 230 + BEHIND_MS
    for (const ms of [late, 230, late, late, 230, late]) ping(ms)
    expect(pings.backlogMs).toBeGreaterThanOrEqual(50_000)
    // One late now and then is none.
    for (const ms of [230, 230, late, 230, 230, late, late]) ping(ms)
    expect(pings.backlogMs).toBe(0)
  })

  it('is not while its host says so, however late the answers are', () => {
    const { times, here, pings, backlog, ping } = talking({ aSecond: 8 * KB })
    for (let i = 0; i < 6; i++) ping(900, 0)
    expect(pings.backlogMs).toBe(0)
    expect(backlog).not.toHaveBeenCalled()
    expect(times.pace(here.key)).toBeNull()
  })

  it.each([
    ['carries a lot', { aSecond: CARRIES_ENOUGH }],
    ['is direct and near', { relay: false, usual: 3 }],
  ])('looks for no other path while this one %s', (_, path) => {
    const { pings, backlog, ping } = talking(path)
    for (let i = 0; i < 6; i++) ping(900, i * 10_000)
    expect(pings.backlogMs).toBe(0)
    expect(backlog).not.toHaveBeenCalled()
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

  it('compares at once for a backlog however soon after slow pings, then once per gap', () => {
    const { compares, runs } = timer()
    compares.slow(Date.now())
    vi.advanceTimersByTime(30_000)
    expect(runs()).toBe(1)
    for (let ping = 0; ping < 11; ping++) {
      compares.backlog()
      vi.advanceTimersByTime(10_000)
    }
    expect(runs()).toBe(2)
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS - 110_000)
    expect(runs()).toBe(3)
  })

  it('compares at once for a path that got worse however soon after slow pings, then again', () => {
    const { compares, runs } = timer()
    compares.slow(Date.now())
    vi.advanceTimersByTime(10_000)
    expect(runs()).toBe(1)
    compares.worse(Date.now())
    vi.advanceTimersByTime(10_000)
    expect(runs()).toBe(2)
    compares.worse(Date.now())
    vi.advanceTimersByTime(WORSE_COMPARE_GAP_MS - 10_001)
    expect(runs()).toBe(2)
    vi.advanceTimersByTime(1)
    expect(runs()).toBe(3)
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

  it('holds slow pings back for no comparison that something else asked for', () => {
    const { compares, runs } = timer()
    // The one soon after connecting, and one off a draining region, which goes without the timer.
    compares.soon(0)
    vi.advanceTimersByTime(1_000)
    compares.started()
    vi.advanceTimersByTime(1_000)
    expect(runs()).toBe(1)

    compares.slow(Date.now())
    vi.advanceTimersByTime(0)
    expect(runs()).toBe(2)
    // That one does, whatever else is compared meanwhile.
    vi.advanceTimersByTime(60_000)
    compares.soon(0)
    vi.advanceTimersByTime(1_000)
    expect(runs()).toBe(3)
    compares.slow(Date.now())
    vi.advanceTimersByTime(SLOW_COMPARE_GAP_MS - 61_001)
    expect(runs()).toBe(3)
    vi.advanceTimersByTime(1)
    expect(runs()).toBe(4)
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

describe('a session whose path gets slower', () => {
  const here: PathRef = { key: 'relay here', relay: true }
  const there: PathRef = { key: 'relay there', relay: true }

  /**
   * A session on a path `ms` long beside one that takes `other`, wired as the clients wire theirs,
   * whose host sends something every `everyMs` when given.
   */
  function session(ms: number, other: number, everyMs = 0) {
    // What the next ping takes longer than the path, and when the last answer comes.
    const line = { ms, extra: 0, last: 0 }
    const seen = { compared: 0, moved: false }
    const times = new PathTimes()
    const compares: CompareTimer = new CompareTimer(() => {
      compares.started()
      seen.compared++
      setTimeout(() => {
        times.sample(there.key, other)
        if (shouldMove(here, there, times, false)) seen.moved = true
        else times.settled(here.key)
      }, other)
    })
    const send = (): void => {
      line.last = Math.max(line.last, Date.now() + line.ms + line.extra)
      line.extra = 0
      setTimeout(() => {
        keepalive.heard()
        pings.pong()
      }, line.last - Date.now())
    }
    const slow = (since: number, risen: boolean): void =>
      risen ? compares.worse(since) : compares.slow(since)
    const pings: PathPings = new PathPings(times, here.key, send, slow)
    const keepalive: Keepalive = new Keepalive({
      ...DEVICE_RELAY_KEEPALIVE,
      ping: () => pings.ping(),
      beat: () => pings.beat(),
      silent: () => {},
    })
    times.sample(here.key, ms)
    pings.begin()
    if (everyMs > 0) setInterval(() => keepalive.heard(), everyMs)
    return { line, seen, pings, keepalive }
  }

  /** The most seconds until the session moves, its path changing at any time between two pings. */
  function slowestMove(run: () => ReturnType<typeof session>, ms: number): number {
    const waits = Array.from({ length: 12 }, (_, second) => {
      vi.clearAllTimers()
      const { line, seen } = run()
      vi.advanceTimersByTime(300_000 + second * 1_000)
      expect(seen).toEqual({ compared: 0, moved: false })
      line.ms = ms
      let waited = 0
      while (!seen.moved && waited < 300) {
        vi.advanceTimersByTime(1_000)
        waited++
      }
      return waited
    })
    return Math.max(...waits)
  }

  it.each([0, 2_000, 8_000])('moves in 15 s when it slows, hearing something every %i ms', (ms) => {
    expect(slowestMove(() => session(60, 90, ms), 400)).toBeLessThanOrEqual(15)
  })

  it.each([0, 2_000, 8_000])(
    'moves in 40 s when it takes less than twice as long, hearing something every %i ms',
    (ms) => {
      expect(slowestMove(() => session(150, 120, ms), 290)).toBeLessThanOrEqual(40)
    },
  )

  it.each([0, 2_000])('stays for a slow ping now and then, hearing something every %i ms', (ms) => {
    const { line, seen } = session(60, 20, ms)
    for (let i = 0; i < 60; i++) {
      line.extra = 500
      vi.advanceTimersByTime(30_000)
    }
    // It is compared as it gets known to hold up many, and nobody knows the other to do better.
    expect(seen).toEqual({ compared: 2, moved: false })
  })

  it.each([
    ['a long message', 500, 'coming'],
    ['a picture', 500, 'heard'],
    ['the pings of a host that takes one', BEAT_MS, 'heard'],
  ] as const)('stays while pings wait behind %s', (_name, everyMs, hears) => {
    // Whenever it begins between two pings, and while the host goes on sending.
    for (let second = 0; second < 12; second++) {
      vi.clearAllTimers()
      const { line, seen, pings, keepalive } = session(60, 20, 2_000)
      vi.advanceTimersByTime(60_000 + second * 1_000)
      line.ms = 1_200
      const coming = setInterval(() => {
        keepalive[hears]()
        pings.hold()
      }, everyMs)
      vi.advanceTimersByTime(60_000)
      clearInterval(coming)
      line.ms = 60
      vi.advanceTimersByTime(60_000)
      expect(seen).toEqual({ compared: 0, moved: false })
    }
  })

  it('starts comparing within seconds when an idle path slows after a slight RTT rise', () => {
    const { line, seen } = session(50, 90, 0)
    vi.advanceTimersByTime(100)
    line.ms = 60
    vi.advanceTimersByTime(56_900)
    expect(seen).toEqual({ compared: 0, moved: false })
    line.ms = 400
    let waitedMs = 0
    while (seen.compared === 0 && waitedMs < 20_000) {
      vi.advanceTimersByTime(100)
      waitedMs += 100
    }
    expect(seen.compared).toBe(1)
    expect(waitedMs).toBeLessThanOrEqual(5_000)
  })
})
