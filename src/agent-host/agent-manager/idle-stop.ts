import type { AgentSessionHooks } from './deps'
import { busySessionCount, liveSessionCount } from './hidden-activity'
import type { Slot } from './slot'

export function clearIdleTimer(slot: Slot): void {
  if (slot.idleTimer) clearTimeout(slot.idleTimer)
  slot.idleTimer = null
}

/** Hold the timer through the probe so a new session can invalidate even an outstanding check. */
export function scheduleIdleStop(
  slot: Slot,
  hooks: AgentSessionHooks,
  delay: number,
  quitting: () => boolean,
  stop: (guard?: () => boolean) => Promise<void>,
): void {
  const { runtime, launched } = slot
  if (!runtime || quitting() || liveSessionCount(slot, hooks) || slot.def.external?.keepRunning()) {
    clearIdleTimer(slot)
    return
  }
  if (slot.idleTimer) return
  const { connection } = runtime
  const timer = setTimeout(() => {
    if (slot.idleTimer !== timer) return
    if (!connection.canStopIdle) {
      slot.idleTimer = null
      if (!liveSessionCount(slot, hooks) && !slot.signInAbort) void stop()
      return
    }

    const { runtimeUses } = slot
    const idle = (): boolean =>
      !quitting() &&
      slot.runtime === runtime &&
      slot.launched === launched &&
      slot.runtimeUses === runtimeUses &&
      !slot.stopping &&
      !slot.starting &&
      !slot.intentionalStop &&
      !slot.signInAbort &&
      !slot.optionsRemoval &&
      !connection.isClosed &&
      connection.isIdle?.() !== false &&
      liveSessionCount(slot, hooks) === 0 &&
      busySessionCount(slot, hooks) === 0 &&
      !hooks.hasQueuedPrompts?.(slot.id)

    const checked = (allowed: boolean): void => {
      if (slot.idleTimer !== timer) return
      slot.idleTimer = null
      if (allowed && idle()) void stop(idle)
      else scheduleIdleStop(slot, hooks, delay, quitting, stop)
    }
    if (!idle()) checked(false)
    else void connection.canStopIdle().then(checked, () => checked(false))
  }, delay)
  slot.idleTimer = timer
}
