import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = {
  idle: 'active' as 'active' | 'idle' | 'locked' | 'unknown',
  powerMonitor: new EventEmitter(),
}

vi.mock('electron', () => ({
  app: { dock: { bounce: vi.fn() } },
  powerMonitor: Object.assign(state.powerMonitor, {
    getSystemIdleState: vi.fn(() => state.idle),
  }),
}))

vi.mock('./window', () => ({
  isFrontWindow: () => true,
}))

const { isUserPresent, recheckPresence, watchPresence } = await import('./presence')

describe('watchPresence', () => {
  afterEach(() => {
    vi.useRealTimers()
    state.idle = 'active'
    state.powerMonitor.removeAllListeners()
  })

  it('reports initial presence, lock/suspend transitions, idle polling, and immediate recheck', () => {
    vi.useFakeTimers()
    const changes: boolean[] = []
    const stop = watchPresence((present) => changes.push(present))
    try {
      expect(changes).toEqual([true])
      expect(isUserPresent()).toBe(true)

      // Locking or suspending marks the user away right away.
      state.powerMonitor.emit('lock-screen')
      expect(changes).toEqual([true, false])
      expect(isUserPresent()).toBe(false)

      // Duplicate away signals are deduplicated.
      state.powerMonitor.emit('suspend')
      expect(changes).toEqual([true, false])

      // Unlocking re-reads OS idle state and wakes immediately.
      state.idle = 'active'
      state.powerMonitor.emit('unlock-screen')
      expect(changes).toEqual([true, false, true])
      expect(isUserPresent()).toBe(true)

      // Two-minute idle is detected on the existing 15s poll.
      state.idle = 'idle'
      vi.advanceTimersByTime(15_000)
      expect(changes).toEqual([true, false, true, false])
      expect(isUserPresent()).toBe(false)

      // Rechecking on focus/input wakes immediately without waiting for the next 15s poll.
      state.idle = 'active'
      recheckPresence()
      expect(changes).toEqual([true, false, true, false, true])
      expect(isUserPresent()).toBe(true)
    } finally {
      stop()
    }

    // After stop, events and recheck no longer fire the callback.
    state.idle = 'idle'
    recheckPresence()
    state.powerMonitor.emit('lock-screen')
    expect(changes).toEqual([true, false, true, false, true])
  })
})
