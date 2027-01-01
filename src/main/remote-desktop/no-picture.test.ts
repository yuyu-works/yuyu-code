import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NoPicture } from './no-picture'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('times one continuous wait per viewer and cancels on a picture or a new cause', () => {
  const tell = vi.fn()
  const a = new NoPicture(() => true, tell)
  const b = new NoPicture(() => true, tell)
  a.notice('display_waiting', '')
  b.notice('display_waiting', '')
  vi.advanceTimersByTime(9900)
  a.notice('display_waiting', '')
  b.picture()
  vi.advanceTimersByTime(100)
  expect(tell).toHaveBeenCalledExactlyOnceWith('capture_failed', '')
  a.notice('display_waiting', '')
  vi.advanceTimersByTime(60_000)
  expect(tell).toHaveBeenCalledTimes(1)
  a.notice('display_ready', '')
  a.notice('display_waiting', '')
  expect(vi.getTimerCount()).toBe(1)
  a.cancel()
  expect(vi.getTimerCount()).toBe(0)
})

it('checks availability at the deadline and suppresses late waits while asleep', () => {
  let available = true
  const tell = vi.fn()
  const state = new NoPicture(() => available, tell)
  state.notice('display_waiting', '')
  available = false
  vi.advanceTimersByTime(10_000)
  available = true
  state.notice('display_asleep', '')
  state.notice('display_waiting', '')
  vi.advanceTimersByTime(10_000)
  expect(tell).not.toHaveBeenCalled()
})
