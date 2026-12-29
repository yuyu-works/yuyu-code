<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
// Regression tests for pausing rAF loops, beat timers, and frame flushes while hidden.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { BEAT_MS, clearBeat, holdBeat, nextLoopFrame, setBeatInterval } from '@renderer/lib/beat'
import {
  followPageVisibility,
  isPageHidden,
  setHostWindowHidden,
  subscribePageVisibility,
} from '@renderer/lib/page-visibility'
import {
  enqueueSessionSummary,
  flushFrame,
  registerThreadFrameFlush,
  scheduleFrameFlush,
  trackSessionChanges,
} from '@renderer/stores/frame-batch'

// yuyu: List reads must still see changes on arrival and turn-end callbacks must follow summaries.
it('parks a queued frame on hide but commits the latest summary and turn end after 100 ms', () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const updates: string[] = []
  const reading = trackSessionChanges()
  const running = { id: 'session', status: 'running' } as SessionSummary
  registerThreadFrameFlush((mode) => updates.push(mode))
  try {
    enqueueSessionSummary(running)
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    enqueueSessionSummary(
      { ...running, status: 'ready' },
      () => updates.push('ended'),
      (summary) => updates.push(summary.status),
    )
    expect(reading.changed.has(running.id)).toBe(true)
    vi.advanceTimersByTime(99)
    expect(updates).toEqual([])
    vi.advanceTimersByTime(1)
    expect(updates).toEqual(['ready', 'ended'])
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(updates).toEqual(['ready', 'ended', 'all'])
  } finally {
    reading.stop()
    hidden.mockRestore()
    document.dispatchEvent(new Event('visibilitychange'))
    flushFrame('all')
    vi.useRealTimers()
  }
})

describe('hidden window renderer rAF and DOMTimer pause', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setHostWindowHidden(false)
  })

  afterEach(() => {
    setHostWindowHidden(false)
    flushFrame('all')
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('resumes only when both the document and the host window are visible', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const changes: boolean[] = []
    const stop = subscribePageVisibility((value) => changes.push(value))
    try {
      setHostWindowHidden(true)
      hidden.mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
      setHostWindowHidden(false)
      expect(isPageHidden()).toBe(true)
      expect(changes).toEqual([true])
      hidden.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
      expect(changes).toEqual([true, false])
    } finally {
      stop()
    }
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
=======
// Regression tests for #13470: pausing rAF loops, beat timers, and frame flushes while hidden.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BEAT_MS, clearBeat, holdBeat, nextLoopFrame, setBeatInterval } from '@renderer/lib/beat'
import {
  followPageVisibility,
  isPageHidden,
  setHostWindowHidden,
} from '@renderer/lib/page-visibility'
import {
  flushFrame,
  registerThreadFrameFlush,
  scheduleFrameFlush,
} from '@renderer/stores/frame-batch'

describe('hidden window renderer rAF and DOMTimer pause (#13470)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setHostWindowHidden(false)
  })

  afterEach(() => {
    setHostWindowHidden(false)
    flushFrame('all')
    vi.restoreAllMocks()
    vi.useRealTimers()
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  })

  it('mirrors window-hidden onto data-page-hidden and pauses beat intervals and nextLoopFrame even when document.hidden stays false', () => {
    const stopFollow = followPageVisibility()
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame')
    const intervalTicks = vi.fn()
    const loopTicks = vi.fn()

    const beatId = setBeatInterval(intervalTicks, BEAT_MS)
    let cancelLoop: (() => void) | undefined
    const stepLoop = (): void => {
      loopTicks()
      cancelLoop = nextLoopFrame(stepLoop)
    }
    cancelLoop = nextLoopFrame(stepLoop)

    try {
      // Active while visible.
      vi.advanceTimersByTime(BEAT_MS * 3)
      expect(intervalTicks.mock.calls.length).toBeGreaterThan(0)
      expect(loopTicks.mock.calls.length).toBeGreaterThan(0)

      // Host signals window-hidden (macOS hide / hideOnClose where document.hidden can stay false).
      setHostWindowHidden(true)
      expect(isPageHidden()).toBe(true)
      expect(document.documentElement.hasAttribute('data-page-hidden')).toBe(true)

      const intervalCountBefore = intervalTicks.mock.calls.length
      const loopCountBefore = loopTicks.mock.calls.length
      const rafCallsBefore = rafSpy.mock.calls.length

      // Holding the beat (active running task) must also stay silent while hidden.
      const releaseHold = holdBeat()
      try {
        vi.advanceTimersByTime(10_000)
        expect(intervalTicks.mock.calls.length).toBe(intervalCountBefore)
        expect(loopTicks.mock.calls.length).toBe(loopCountBefore)
        expect(rafSpy.mock.calls.length).toBe(rafCallsBefore)
      } finally {
        releaseHold()
      }

      // Showing the window resumes timers and loop frames cleanly without burst-replaying missed beats.
      setHostWindowHidden(false)
      expect(isPageHidden()).toBe(false)
      expect(document.documentElement.hasAttribute('data-page-hidden')).toBe(false)

      vi.advanceTimersByTime(BEAT_MS * 2)
      expect(intervalTicks.mock.calls.length).toBeGreaterThan(intervalCountBefore)
      expect(loopTicks.mock.calls.length).toBeGreaterThan(loopCountBefore)
    } finally {
      cancelLoop?.()
      clearBeat(beatId)
      stopFollow()
    }
  })

  it('defers frame-batch requestAnimationFrame flushes while hidden and flushes once visible again', () => {
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame')
    const flushed: string[] = []
    registerThreadFrameFlush((mode) => flushed.push(mode))

    setHostWindowHidden(true)
    const rafBefore = rafSpy.mock.calls.length

    scheduleFrameFlush()
    scheduleFrameFlush()
    vi.advanceTimersByTime(5_000)

    expect(rafSpy.mock.calls.length).toBe(rafBefore)
    expect(flushed).toEqual([])

    setHostWindowHidden(false)
    expect(flushed).toEqual(['all'])
  })
})
