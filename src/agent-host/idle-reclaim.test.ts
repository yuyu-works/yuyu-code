import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_IDLE_RECLAIM_MS, IdleReclaimer, MAX_IDLE_GC_PAUSE_MS } from './idle-reclaim'

afterEach(() => {
  vi.useRealTimers()
})

describe('IdleReclaimer', () => {
  it('does not count the startup heap as growth on the first idle pass', async () => {
    vi.useFakeTimers()
    const mib = 1024 * 1024
    let heap = 96 * mib
    const shrink = vi.fn()
    const gc = vi.fn()
    const reclaimer = new IdleReclaimer({
      isBusy: () => false,
      shrinkDatabases: shrink,
      gc,
      heapUsed: () => heap,
      log: () => {},
    })

    heap += 2 * mib
    reclaimer.checkIdle()
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_RECLAIM_MS)
    expect(shrink).toHaveBeenCalledTimes(1)
    expect(gc).not.toHaveBeenCalled()

    // V8 can collect startup allocations before the first explicit pass.
    heap = 64 * mib
    reclaimer.noteActivity()
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_RECLAIM_MS)
    expect(gc).not.toHaveBeenCalled()
    heap += 32 * mib
    reclaimer.noteActivity()
    await vi.advanceTimersByTimeAsync(DEFAULT_IDLE_RECLAIM_MS)
    expect(gc).toHaveBeenCalledTimes(1)
    reclaimer.stop()
  })

  it('runs SQLite shrink and GC once after 60 s continuous idle, then stays quiet until new activity', async () => {
    vi.useFakeTimers()
    let busy = false
    let clock = 0
    let heap = 128 * 1024 * 1024
    const shrink = vi.fn(async () => {})
    const gc = vi.fn(() => {
      clock += 12
    })
    const logs: { level: string; message: string }[] = []

    const reclaimer = new IdleReclaimer({
      idleMs: DEFAULT_IDLE_RECLAIM_MS,
      maxGcPauseMs: MAX_IDLE_GC_PAUSE_MS,
      isBusy: () => busy,
      shrinkDatabases: shrink,
      gc,
      now: () => clock,
      heapUsed: () => heap,
      log: (level, message) => logs.push({ level, message }),
    })

    // Startup completes and host settles into idle.
    heap += 32 * 1024 * 1024
    reclaimer.checkIdle()
    await vi.advanceTimersByTimeAsync(59_999)
    expect(shrink).not.toHaveBeenCalled()
    expect(gc).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(shrink).toHaveBeenCalledTimes(1)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(reclaimer.isGcDisabled).toBe(false)
    expect(reclaimer.lastPauseMs).toBe(12)

    // Staying idle for hours must not fire again until another busy-to-idle transition.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shrink).toHaveBeenCalledTimes(1)
    expect(gc).toHaveBeenCalledTimes(1)

    // New request arrives, runs, then finishes -> arms a fresh 60 s idle cycle.
    busy = true
    reclaimer.noteActivity()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(shrink).toHaveBeenCalledTimes(1)
    expect(gc).toHaveBeenCalledTimes(1)

    busy = false
    heap += 64 * 1024 * 1024
    reclaimer.checkIdle()
    await vi.advanceTimersByTimeAsync(59_999)
    expect(gc).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(shrink).toHaveBeenCalledTimes(2)
    expect(gc).toHaveBeenCalledTimes(2)

    reclaimer.stop()
  })

  it('aborts synchronous GC if activity arrives while shrinking databases', async () => {
    vi.useFakeTimers()
    let busy = false
    let heap = 96 * 1024 * 1024
    let releaseShrink!: () => void
    const shrink = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseShrink = resolve
        }),
    )
    const gc = vi.fn()

    const reclaimer = new IdleReclaimer({
      idleMs: 60_000,
      isBusy: () => busy,
      shrinkDatabases: shrink,
      gc,
      heapUsed: () => heap,
      log: () => {},
    })

    heap += 32 * 1024 * 1024
    reclaimer.checkIdle()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(shrink).toHaveBeenCalledTimes(1)
    expect(gc).not.toHaveBeenCalled()

    // A new turn starts while SQLite shrink is awaiting worker replies.
    busy = true
    reclaimer.noteActivity()
    releaseShrink()
    await Promise.resolve()
    await Promise.resolve()
    expect(gc).not.toHaveBeenCalled()

    // Once the turn finishes and 60 s of idle pass, reclaim runs cleanly.
    busy = false
    reclaimer.checkIdle()
    shrink.mockImplementationOnce(async () => {})
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gc).toHaveBeenCalledTimes(1)

    reclaimer.stop()
  })

  it('backs off after a long pause and retries once idle with enough growth', async () => {
    vi.useFakeTimers()
    let clock = 0
    let heap = 128 * 1024 * 1024
    const shrink = vi.fn(async () => {})
    const gc = vi.fn(() => {
      clock += 135
    })
    const logs: { level: string; message: string }[] = []

    const reclaimer = new IdleReclaimer({
      idleMs: 60_000,
      maxGcPauseMs: 100,
      isBusy: () => false,
      shrinkDatabases: shrink,
      gc,
      now: () => clock,
      heapUsed: () => heap,
      log: (level, message) => logs.push({ level, message }),
    })

    heap += 32 * 1024 * 1024
    reclaimer.checkIdle()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gc).toHaveBeenCalledTimes(1)
    expect(reclaimer.isGcDisabled).toBe(true)
    expect(logs.some((entry) => entry.level === 'warn' && entry.message.includes('135 ms'))).toBe(
      true,
    )

    heap += 64 * 1024 * 1024
    clock += 60_000
    reclaimer.noteActivity()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(shrink).toHaveBeenCalledTimes(2)
    expect(gc).toHaveBeenCalledTimes(1)

    clock += 29 * 60_000
    await vi.advanceTimersByTimeAsync(29 * 60_000)
    expect(gc).toHaveBeenCalledTimes(2)
    reclaimer.stop()
  })

  it('compares growth with the heap after collection, including across small idle cycles', async () => {
    vi.useFakeTimers()
    const mib = 1024 * 1024
    let heap = 192 * mib
    const gc = vi.fn(() => {
      heap = 96 * mib
    })
    const reclaimer = new IdleReclaimer({
      isBusy: () => false,
      gc,
      heapUsed: () => heap,
      log: () => {},
    })
    heap += 32 * mib
    reclaimer.checkIdle()
    await vi.advanceTimersByTimeAsync(60_000)
    heap += 16 * mib
    reclaimer.noteActivity()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gc).toHaveBeenCalledTimes(1)
    heap += 16 * mib
    reclaimer.noteActivity()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gc).toHaveBeenCalledTimes(2)
    reclaimer.stop()
  })
})
