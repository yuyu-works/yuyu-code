import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BEAT_MS,
  COMING_MS,
  DEVICE_KEEPALIVE,
  DEVICE_RELAY_KEEPALIVE,
  DIRECT_WAITING_ANSWER_MS,
  DIRECT_WAITING_QUIET_MS,
  HOST_KEEPALIVE,
  Keepalive,
  RELAY_WAITING_ANSWER_MS,
  RELAY_WAITING_EARLY_COMPARE_MS,
  RELAY_WAITING_QUIET_MS,
  type KeepaliveTimings,
} from './keepalive'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a ping asked for now', () => {
  it('goes though the last one was only just answered, but not beside an unanswered one', () => {
    let pings = 0
    const silent = vi.fn()
    const keepalive = new Keepalive({ ...HOST_KEEPALIVE, ping: () => pings++, silent })
    vi.advanceTimersByTime(HOST_KEEPALIVE.quietMs)
    expect(pings).toBe(1)
    keepalive.pingNow()
    expect(pings).toBe(1)

    vi.advanceTimersByTime(100)
    keepalive.heard()
    vi.advanceTimersByTime(100)
    keepalive.pingNow()
    expect(pings).toBe(2)
    vi.advanceTimersByTime(HOST_KEEPALIVE.answerMs)
    expect(silent).toHaveBeenCalledOnce()
  })
})

describe('two-tier waiting-request keepalive', () => {
  it('keeps direct waiting keepalive at 2s quiet -> ping -> 3s answer (5s hard drop)', () => {
    expect(DIRECT_WAITING_QUIET_MS).toBe(2_000)
    expect(DIRECT_WAITING_ANSWER_MS).toBe(3_000)
    expect(DEVICE_KEEPALIVE).toMatchObject({
      quietMs: 10_000,
      answerMs: 5_000,
      waitingQuietMs: 2_000,
      waitingAnswerMs: 3_000,
    })

    let pings = 0
    let earlyCompares = 0
    let silents = 0
    const keepalive = new Keepalive({
      ...DEVICE_KEEPALIVE,
      ping: () => pings++,
      earlyCompare: () => earlyCompares++,
      silent: () => silents++,
    })

    keepalive.setWaiting(true)
    vi.advanceTimersByTime(1_999)
    expect(pings).toBe(0)
    expect(keepalive.pingPending).toBe(false)

    vi.advanceTimersByTime(1)
    expect(pings).toBe(1)
    expect(keepalive.pingPending).toBe(true)

    vi.advanceTimersByTime(2_999)
    expect(silents).toBe(0)
    expect(earlyCompares).toBe(0)

    vi.advanceTimersByTime(1)
    expect(silents).toBe(1)
    expect(earlyCompares).toBe(0)
    keepalive.stop()
  })

  it('uses 3s quiet -> ping -> 5s early compare -> 15s hard drop on waiting relay sessions', () => {
    expect(RELAY_WAITING_QUIET_MS).toBe(3_000)
    expect(RELAY_WAITING_EARLY_COMPARE_MS).toBe(2_000)
    expect(RELAY_WAITING_ANSWER_MS).toBe(12_000)
    expect(DEVICE_RELAY_KEEPALIVE).toEqual({
      quietMs: 10_000,
      answerMs: 5_000,
      waitingQuietMs: 3_000,
      waitingAnswerMs: 12_000,
      waitingEarlyCompareMs: 2_000,
      steady: true,
    })

    let pings = 0
    let earlyCompares = 0
    let silents = 0
    const keepalive = new Keepalive({
      ...DEVICE_RELAY_KEEPALIVE,
      ping: () => pings++,
      earlyCompare: () => earlyCompares++,
      silent: () => silents++,
    })

    keepalive.setWaiting(true)
    vi.advanceTimersByTime(2_999)
    expect(pings).toBe(0)

    // 3s: ping sent.
    vi.advanceTimersByTime(1)
    expect(pings).toBe(1)
    expect(keepalive.pingPending).toBe(true)
    expect(earlyCompares).toBe(0)

    // 5s (2s after ping): non-destructive early compare fires, no hard drop yet.
    vi.advanceTimersByTime(1_999)
    expect(earlyCompares).toBe(0)
    vi.advanceTimersByTime(1)
    expect(earlyCompares).toBe(1)
    expect(silents).toBe(0)
    expect(keepalive.pingPending).toBe(true)

    // 15s (12s after ping): hard drop fires once, earlyCompare does not fire again.
    vi.advanceTimersByTime(9_999)
    expect(silents).toBe(0)
    vi.advanceTimersByTime(1)
    expect(silents).toBe(1)
    expect(earlyCompares).toBe(1)
    keepalive.stop()
  })

  it('cancels hard drop when traffic arrives between early compare (5s) and 15s', () => {
    let pings = 0
    let earlyCompares = 0
    let silents = 0
    const keepalive = new Keepalive({
      ...DEVICE_RELAY_KEEPALIVE,
      ping: () => pings++,
      earlyCompare: () => earlyCompares++,
      silent: () => silents++,
    })

    keepalive.setWaiting(true)
    vi.advanceTimersByTime(5_000)
    expect(pings).toBe(1)
    expect(earlyCompares).toBe(1)
    expect(silents).toBe(0)

    // Host finally replies at 12s: pingPending clears and the 15s check does not disconnect.
    vi.advanceTimersByTime(7_000)
    keepalive.heard()
    keepalive.setWaiting(false)
    expect(keepalive.pingPending).toBe(false)

    vi.advanceTimersByTime(3_000)
    expect(silents).toBe(0)
    keepalive.stop()
  })

  it('does not immediately ping when entering waiting mode after partial idle time', () => {
    let pings = 0
    const keepalive = new Keepalive({
      ...DEVICE_RELAY_KEEPALIVE,
      ping: () => pings++,
      silent: () => {},
    })

    // Idle for 6s, then send a request: should wait 3s (until 9s), not ping at 6s.
    vi.advanceTimersByTime(6_000)
    keepalive.setWaiting(true)
    vi.advanceTimersByTime(2_999)
    expect(pings).toBe(0)
    vi.advanceTimersByTime(1)
    expect(pings).toBe(1)
    keepalive.stop()
  })

  it('probes immediately via pingNow() once the previous ping was answered by heard()', () => {
    let pings = 0
    let silents = 0
    const keepalive = new Keepalive({
      quietMs: 10_000,
      answerMs: 5_000,
      ping: () => pings++,
      silent: () => silents++,
    })

    // First idle ping goes at 10s and is answered 50ms later.
    vi.advanceTimersByTime(10_000)
    expect(pings).toBe(1)
    expect(keepalive.pingPending).toBe(true)

    vi.advanceTimersByTime(50)
    keepalive.heard()
    expect(keepalive.pingPending).toBe(false)

    // Network switch / wake happens 50ms later (well inside the old 5s answer window).
    vi.advanceTimersByTime(50)
    keepalive.pingNow()
    expect(pings).toBe(2)
    expect(keepalive.pingPending).toBe(true)

    // Repeated pingNow() calls while that probe is unanswered must not spam pings.
    keepalive.pingNow()
    vi.advanceTimersByTime(1_000)
    keepalive.pingNow()
    expect(pings).toBe(2)

    // Silence is detected answerMs after the new probe, not delayed to the next idle cycle.
    vi.advanceTimersByTime(3_999)
    expect(silents).toBe(0)
    vi.advanceTimersByTime(1)
    expect(silents).toBe(1)
    keepalive.stop()
  })

  it('tracks pingPending and prevents spam even when heard() and pingNow() occur in the same ms', () => {
    let pings = 0
    let silents = 0
    const keepalive = new Keepalive({
      quietMs: 10_000,
      answerMs: 5_000,
      ping: () => pings++,
      silent: () => silents++,
    })

    vi.advanceTimersByTime(10_000)
    expect(pings).toBe(1)
    keepalive.heard()
    expect(keepalive.pingPending).toBe(false)

    // Same millisecond as heard(): first pingNow sends, second does not, and silence still fires.
    keepalive.pingNow()
    expect(pings).toBe(2)
    expect(keepalive.pingPending).toBe(true)
    keepalive.pingNow()
    expect(pings).toBe(2)

    vi.advanceTimersByTime(5_000)
    expect(silents).toBe(1)
    keepalive.stop()
  })

  it('switches to waitingQuietMs promptly when setWaiting(true) follows an answered ping', () => {
    let pings = 0
    let silents = 0
    const keepalive = new Keepalive({
      ...DEVICE_KEEPALIVE,
      ping: () => pings++,
      silent: () => silents++,
    })

    // Idle ping at 10s, answered immediately at 10.05s.
    vi.advanceTimersByTime(10_000)
    expect(pings).toBe(1)
    vi.advanceTimersByTime(50)
    keepalive.heard()
    expect(keepalive.pingPending).toBe(false)

    // A request starts at 10.1s: waiting ping must fire after waitingQuietMs (2s), not wait
    // until the stale 15s idle answer check runs.
    vi.advanceTimersByTime(50)
    keepalive.setWaiting(true)
    vi.advanceTimersByTime(1_999)
    expect(pings).toBe(1)
    vi.advanceTimersByTime(1)
    expect(pings).toBe(2)

    // Silence follows waitingAnswerMs (3s) later.
    vi.advanceTimersByTime(2_999)
    expect(silents).toBe(0)
    vi.advanceTimersByTime(1)
    expect(silents).toBe(1)
    keepalive.stop()
  })
})

describe('while something long comes in', () => {
  const start = (): { keepalive: Keepalive; pings: () => number; silents: () => number } => {
    let pings = 0
    let silents = 0
    const keepalive = new Keepalive({
      ...HOST_KEEPALIVE,
      ping: () => pings++,
      silent: () => silents++,
    })
    return { keepalive, pings: () => pings, silents: () => silents }
  }

  it('pings at once, then sooner than the side that sends it waits', () => {
    const { keepalive, pings } = start()
    keepalive.coming()
    expect(pings()).toBe(1)
    for (let second = 0; second < 30; second += 3) {
      keepalive.coming()
      const before = pings()
      vi.advanceTimersByTime(DIRECT_WAITING_QUIET_MS)
      expect(pings()).toBeGreaterThan(before)
      vi.advanceTimersByTime(1_000)
    }
    keepalive.stop()
  })

  it('goes on a while after the last part, as more may follow it', () => {
    const { keepalive, pings } = start()
    keepalive.coming()
    vi.advanceTimersByTime(COMING_MS - BEAT_MS)
    const before = pings()
    vi.advanceTimersByTime(BEAT_MS)
    expect(pings()).toBeGreaterThan(before)
    const all = pings()
    vi.advanceTimersByTime(HOST_KEEPALIVE.quietMs - COMING_MS - 1)
    expect(pings()).toBe(all)
    keepalive.stop()
  })

  it('beats with pings of their own where it has them, whose answers time nothing', () => {
    let pings = 0
    let beats = 0
    const keepalive = new Keepalive({
      ...HOST_KEEPALIVE,
      ping: () => pings++,
      beat: () => beats++,
      silent: () => {},
    })
    keepalive.coming()
    vi.advanceTimersByTime(3 * BEAT_MS)
    expect({ pings, beats }).toEqual({ pings: 0, beats: 4 })
    keepalive.stop()
  })

  it('gives up a side that stopped halfway as any other', () => {
    const { keepalive, silents } = start()
    keepalive.coming()
    vi.advanceTimersByTime(HOST_KEEPALIVE.quietMs + HOST_KEEPALIVE.answerMs)
    expect(silents()).toBe(1)
    keepalive.stop()
  })
})

describe('a device whose pings time its path', () => {
  const PLAIN: KeepaliveTimings = { ...DEVICE_RELAY_KEEPALIVE, steady: false }

  /** One side of a connection whose other side is 50 ms away and answers until it `hangs`. */
  function side(timings: KeepaliveTimings) {
    const began = Date.now()
    const pinged: number[] = []
    const seen = { hangs: false, rttMs: 50, silentAt: null as number | null, beats: 0 }
    const keepalive: Keepalive = new Keepalive({
      ...timings,
      ping: () => {
        pinged.push(Date.now() - began)
        setTimeout(() => {
          if (!seen.hangs) keepalive.heard()
        }, seen.rttMs)
      },
      beat: () => seen.beats++,
      silent: () => (seen.silentAt = Date.now() - began),
    })
    return { keepalive, pinged, seen }
  }

  it.each([
    ['DEVICE_KEEPALIVE', DEVICE_KEEPALIVE],
    ['DEVICE_RELAY_KEEPALIVE', DEVICE_RELAY_KEEPALIVE],
  ])('goes on pinging while the host keeps sending: %s', (_name, timings) => {
    const { keepalive, pinged } = side(timings)
    setInterval(() => keepalive.heard(), 100)
    vi.advanceTimersByTime(61_000)
    expect(pinged).toHaveLength(6)
  })

  it('goes on pinging while one request follows another', () => {
    const { keepalive, pinged } = side(DEVICE_RELAY_KEEPALIVE)
    setInterval(() => {
      keepalive.setWaiting(true)
      setTimeout(() => {
        keepalive.heard()
        keepalive.setWaiting(false)
      }, 50)
    }, 1_000)
    vi.advanceTimersByTime(61_000)
    expect(pinged).toHaveLength(6)
  })

  it('pings an idle host as often as one that only looks for a sign of life', () => {
    const [device, plain] = [side(DEVICE_RELAY_KEEPALIVE), side(PLAIN)]
    vi.advanceTimersByTime(10 * 60_000)
    expect(plain.pinged).toHaveLength(59)
    expect(device.pinged).toEqual(plain.pinged)
  })

  it('leaves it to the beats while something long comes in', () => {
    const { keepalive, pinged, seen } = side(DEVICE_RELAY_KEEPALIVE)
    setInterval(() => keepalive.coming(), 500)
    vi.advanceTimersByTime(60_000)
    expect(pinged).toEqual([])
    expect(seen.beats).toBe(40)
  })

  it('waits as long for a host that stops while it sends', () => {
    // Whenever that is between two pings.
    for (let second = 0; second < 12; second++) {
      for (const timings of [DEVICE_RELAY_KEEPALIVE, PLAIN]) {
        const { keepalive, seen } = side(timings)
        const sending = setInterval(() => keepalive.heard(), 500)
        vi.advanceTimersByTime(60_000 + second * 1_000)
        clearInterval(sending)
        seen.hangs = true
        vi.advanceTimersByTime(30_000)
        expect(seen.silentAt).toBe(75_000 + second * 1_000)
      }
    }
  })

  it('has no host ping a device it hears', () => {
    const { keepalive, pinged } = side(HOST_KEEPALIVE)
    setInterval(() => keepalive.heard(), DEVICE_KEEPALIVE.quietMs)
    vi.advanceTimersByTime(10 * 60_000)
    expect(pinged).toEqual([])
  })

  it('does not double-ping an idle host when round trips rise from 50 ms to 60 ms', () => {
    const [device, plain] = [side(DEVICE_RELAY_KEEPALIVE), side(PLAIN)]
    // An initial 50 ms reply (such as the opening handshake check) offsets heardAt from answeredAt.
    vi.advanceTimersByTime(50)
    device.keepalive.heard()
    plain.keepalive.heard()
    device.seen.rttMs = 60
    plain.seen.rttMs = 60
    vi.advanceTimersByTime(10 * 60_000)
    expect(plain.pinged).toHaveLength(59)
    expect(device.pinged).toHaveLength(59)
    for (let i = 1; i < device.pinged.length; i++) {
      expect(device.pinged[i]! - device.pinged[i - 1]!).toBeGreaterThanOrEqual(
        DEVICE_RELAY_KEEPALIVE.quietMs,
      )
    }
  })

  it('keeps exact drop and early-compare timings when reusing an unanswered steady ping', () => {
    // Idle drop: unanswered steady ping at 10_000 ms is reused at 10_050 ms; silent fires at 15_050 ms.
    const [idleDevice, idlePlain] = [side(DEVICE_RELAY_KEEPALIVE), side(PLAIN)]
    vi.advanceTimersByTime(50)
    idleDevice.keepalive.heard()
    idlePlain.keepalive.heard()
    idleDevice.seen.hangs = true
    idlePlain.seen.hangs = true
    vi.advanceTimersByTime(14_999)
    expect(idleDevice.pinged).toEqual([10_000])
    expect(idleDevice.seen.silentAt).toBeNull()
    expect(idlePlain.seen.silentAt).toBeNull()
    vi.advanceTimersByTime(1)
    expect(idleDevice.seen.silentAt).toBe(15_050)
    expect(idleDevice.seen.silentAt).toBe(idlePlain.seen.silentAt)

    // Waiting-request drop and early-compare: exact millisecond parity with steady: false.
    const cases: Array<{
      timings: KeepaliveTimings
      expectedEarlyAt: number | null
      expectedSilentAt: number
    }> = [
      { timings: DEVICE_KEEPALIVE, expectedEarlyAt: null, expectedSilentAt: 15_020 },
      { timings: DEVICE_RELAY_KEEPALIVE, expectedEarlyAt: 15_020, expectedSilentAt: 25_020 },
    ]
    for (const { timings, expectedEarlyAt, expectedSilentAt } of cases) {
      const results = [timings, { ...timings, steady: false }].map((t) => {
        vi.clearAllTimers()
        const began = Date.now()
        const pinged: number[] = []
        let earlyAt: number | null = null
        let silentAt: number | null = null
        const ka = new Keepalive({
          ...t,
          ping: () => pinged.push(Date.now() - began),
          earlyCompare: () => (earlyAt = Date.now() - began),
          silent: () => (silentAt = Date.now() - began),
        })
        vi.advanceTimersByTime(9_500)
        ka.heard()
        vi.advanceTimersByTime(520)
        ka.setWaiting(true)
        vi.advanceTimersByTime(20_000)
        ka.stop()
        return { pinged, earlyAt, silentAt }
      })
      const [steadyResult, plainResult] = results as [
        { pinged: number[]; earlyAt: number | null; silentAt: number | null },
        { pinged: number[]; earlyAt: number | null; silentAt: number | null },
      ]
      expect(steadyResult.pinged).toEqual([10_000])
      expect(steadyResult.earlyAt).toBe(expectedEarlyAt)
      expect(steadyResult.earlyAt).toBe(plainResult.earlyAt)
      expect(steadyResult.silentAt).toBe(expectedSilentAt)
      expect(steadyResult.silentAt).toBe(plainResult.silentAt)
    }
  })

  it('still sends a fresh ping on pingNow while a steady ping is unanswered', () => {
    const { keepalive, pinged, seen } = side(DEVICE_RELAY_KEEPALIVE)
    vi.advanceTimersByTime(50)
    keepalive.heard()
    seen.hangs = true
    vi.advanceTimersByTime(9_950)
    expect(pinged).toEqual([10_000])
    vi.advanceTimersByTime(20)
    keepalive.pingNow()
    expect(pinged).toEqual([10_000, 10_020])
    vi.advanceTimersByTime(DEVICE_RELAY_KEEPALIVE.answerMs - 1)
    expect(seen.silentAt).toBeNull()
    vi.advanceTimersByTime(1)
    expect(seen.silentAt).toBe(15_020)
  })
})
