// The fake clock of a test that lets automatic sync run. It goes from one timer to the next and
// waits for what each one starts, so that a slow computer changes nothing but how long that takes.

import { vi, type MockInstance } from 'vitest'
import { AutoSync } from '../auto-sync'

type Work = (...args: unknown[]) => Promise<void>

/** Longer than all the tries of a file that does not read, which wait for the clock. */
const LAST_TRIES_MS = 2_000
/** As long as the shortest wait between two of them. */
const TRY_MS = 50
/** How often a test is looked at in real time, and after how many looks in a row it stands still. */
const LOOK_MS = 10
const STILL_LOOKS = 5

export class SyncClock {
  /** What was started here and has not ended yet. */
  private readonly working = new Set<Promise<unknown>>()
  private readonly spies: MockInstance[] = []
  private readonly looks: ReturnType<typeof setInterval>
  private stillLooks = 0
  /** The clock waits for what it started, so the test does not wait for the clock. */
  private settling = false
  private ended = false

  constructor(toFake: NonNullable<Parameters<typeof vi.useFakeTimers>[0]>['toFake']) {
    // Set before the timers are faked, so it runs in real time.
    this.looks = setInterval(() => this.look(), LOOK_MS)
    vi.useFakeTimers({ toFake })
    // All that the timers of automatic sync start, a sync included; nothing else waits for it.
    const auto = AutoSync.prototype as unknown as Record<'syncIf' | 'lookAtRest', Work>
    for (const name of ['syncIf', 'lookAtRest'] as const) {
      const start = auto[name]
      const track = <T>(work: Promise<T>) => this.track(work)
      const spy = vi.spyOn(auto, name).mockImplementation(function (this: AutoSync, ...args) {
        return track(start.apply(this, args))
      })
      this.spies.push(spy)
    }
  }

  /** Has the clock wait for this too, which the test starts and leaves running. */
  track<T>(work: Promise<T>): Promise<T> {
    const end = () => this.working.delete(work)
    this.working.add(work)
    work.then(end, end)
    return work
  }

  /** A test goes on when its time is up, but then the clock belongs to the one that follows. */
  ensureRuns(): void {
    if (this.ended) throw new Error('The time of this test is up')
  }

  /** Waits until all of it has ended, or until only the test or the clock can end what is left. */
  async settle(): Promise<void> {
    this.settling = true
    try {
      await this.untilIdle()
    } finally {
      this.settling = false
    }
    this.ensureRuns()
  }

  /** Fires the next timer. */
  async step(): Promise<void> {
    this.ensureRuns()
    vi.advanceTimersToNextTimer()
    await this.settle()
  }

  /** Lets time pass, one timer after the other. */
  async pass(ms: number): Promise<void> {
    await this.settle()
    const end = performance.now() + ms
    for (let over = false; !over;) {
      // Set anew each time, so that whatever else is due by then comes first.
      const last = setTimeout(() => (over = true), end - performance.now())
      vi.advanceTimersToNextTimer()
      clearTimeout(last)
      await this.settle()
    }
  }

  /** Stops the test if it still runs, and gives the next one its own clock. */
  async end(): Promise<void> {
    this.ended = true
    try {
      await this.untilIdle()
      // The next test may wait for the same files, so nothing may be left waiting for this clock.
      for (let passed = 0; this.working.size > 0 && passed < LAST_TRIES_MS; passed += TRY_MS) {
        vi.advanceTimersByTime(TRY_MS)
        await this.untilIdle()
      }
    } finally {
      for (const spy of this.spies) spy.mockRestore()
      vi.useRealTimers()
      clearInterval(this.looks)
    }
  }

  /**
   * Lets a moment pass once the test stands still. A file that does not read is tried again after
   * a wait for this clock, which nothing would move while the test itself waits for that file.
   */
  private look(): void {
    const goesOn = this.ended || this.settling || usesFiles()
    this.stillLooks = goesOn ? 0 : this.stillLooks + 1
    if (this.stillLooks < STILL_LOOKS) return
    this.stillLooks = 0
    vi.advanceTimersByTime(TRY_MS)
  }

  private async untilIdle(): Promise<void> {
    while (this.working.size > 0) {
      // Whatever can go on does so in this turn: it ends, asks for a file or waits for the others.
      await new Promise((resolve) => setImmediate(resolve))
      if (!usesFiles()) return
    }
  }
}

/** Whether a file is being read or written, which the fake clock does not drive. */
function usesFiles(): boolean {
  return process.getActiveResourcesInfo().some((name) => /^(FSReq|CloseReq)/.test(name))
}
