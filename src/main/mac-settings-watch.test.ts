import { afterEach, expect, it, vi } from 'vitest'
import { superviseSettings, type SettingsWindow } from './mac-settings-watch'

afterEach(() => {
  vi.useRealTimers()
})

function harness() {
  vi.useFakeTimers()
  const update = vi.fn()
  const workers: {
    reply: (snapshot: SettingsWindow) => void
    fail: () => void
    stop: () => void
  }[] = []
  const launch = vi.fn(
    (_id: number, reply: (snapshot: SettingsWindow) => void, fail: () => void) => {
      const worker = { reply, fail, stop: vi.fn(), sample: vi.fn() }
      workers.push(worker)
      return worker
    },
  )
  const close = superviseSettings(
    update,
    () => true,
    launch,
    (run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
  )
  return { workers, launch, update, close }
}

it('allows slow startup, releases a drag on silence and follows the same window after restarting', () => {
  const h = harness()
  vi.advanceTimersByTime(5000)
  const first = h.workers[0]!
  expect(first.stop).not.toHaveBeenCalled()
  first.reply({ visibility: 'front', number: 42 })
  vi.advanceTimersByTime(2630)
  expect(first.stop).toHaveBeenCalledOnce()
  expect(h.update).toHaveBeenLastCalledWith({ visibility: 'unknown', released: true })
  vi.advanceTimersByTime(999)
  expect(h.launch).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1)
  expect(h.launch.mock.calls[1]?.[0]).toBe(42)
  h.workers[1]!.reply({ visibility: 'closed' })
  expect(h.update).toHaveBeenLastCalledWith({ visibility: 'closed' })
  h.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels pending restarts when closed and ignores old replies', () => {
  const h = harness()
  h.workers[0]!.fail()
  h.close()
  expect(vi.getTimerCount()).toBe(0)
  h.workers[0]!.reply({ visibility: 'front' })
  vi.advanceTimersByTime(12000)
  expect(h.launch).toHaveBeenCalledOnce()
  expect(h.update).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('gives up after five silent starts and resets that budget on a reply', () => {
  const h = harness()
  vi.advanceTimersByTime(44000)
  expect(h.workers).toHaveLength(5)
  h.workers[4]!.reply({ visibility: 'hidden' })
  h.workers[4]!.fail()
  vi.advanceTimersByTime(70000)
  expect(h.workers).toHaveLength(10)
  expect(vi.getTimerCount()).toBe(0)
  h.close()
})
