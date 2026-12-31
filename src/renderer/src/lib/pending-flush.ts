type Flush = () => Promise<boolean>

// The main process tracks one flag per window. Completing a draft must not clear
// an Inbox reply, or a write from an editor that has already unmounted.
const pending = new Map<Flush, (() => void) | undefined>()

export function setPendingFlush(flush: Flush, active: boolean): void {
  if (active === pending.has(flush) || typeof window === 'undefined') return
  const app = window.kettu?.app
  if (active) {
    pending.set(flush, app?.onBeforeQuitFlush?.(flush))
    if (pending.size === 1) app?.setPendingFlush?.(true)
  } else {
    pending.get(flush)?.()
    pending.delete(flush)
    if (pending.size === 0) app?.setPendingFlush?.(false)
  }
}
