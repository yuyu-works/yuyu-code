// The plush set's felt, painted by felt-paint.ts. Shapes are drawn one at a time in short slices
// while the page is idle: a whole shape takes tens of milliseconds, which would stall the figures'
// motion.
import { useEffect, useSyncExternalStore } from 'react'
import type { BotAvatarPreset } from '@shared/bots'
import {
  isPageHidden,
  isWindowBlurred,
  subscribePageVisibility,
  subscribeWindowBlurred,
} from '@renderer/lib/page-visibility'
import { paint, type Felt } from './felt-paint'
import { createFeltQueue } from './felt-queue'

const made = new Map<BotAvatarPreset, Felt>()
const listeners = new Set<() => void>()
let version = 0

const felts = createFeltQueue<BotAvatarPreset, Felt>({
  draw: paint,
  idle: (run) =>
    typeof window.requestIdleCallback === 'function'
      ? window.requestIdleCallback(run, { timeout: 2000 })
      : window.setTimeout(run, 60),
  quiet: () => isPageHidden() || isWindowBlurred(),
  onWake: (run) => {
    const stopVisibility = subscribePageVisibility(run)
    const stopBlur = subscribeWindowBlurred(run)
    return () => {
      stopVisibility()
      stopBlur()
    }
  },
  done: (preset, felt) => {
    made.set(preset, felt)
    version += 1
    for (const listener of listeners) listener()
  },
})

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => version

/** The felt for a plush shape, or null until it is drawn; the flat shape stands in till then. */
export function useFelt(preset: BotAvatarPreset): Felt | null {
  useSyncExternalStore(subscribe, snapshot, snapshot)
  useEffect(() => felts.want(preset), [preset])
  return made.get(preset) ?? null
}
