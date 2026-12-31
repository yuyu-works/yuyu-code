type Flush = () => Promise<boolean>

// Signal every new edit, but keep one listener per writer. Completing one
// writer must not clear another editor's work or advance its version.
const pending = new Map<Flush, (() => void) | undefined>()

export function setPendingFlush(flush: Flush, active: boolean): void {
  if (typeof window === 'undefined') return
  const app = window.kettu?.app
  if (active) {
    if (!pending.has(flush)) pending.set(flush, app?.onBeforeQuitFlush?.(flush))
    app?.setPendingFlush?.(true)
  } else if (pending.has(flush)) {
    pending.get(flush)?.()
    pending.delete(flush)
    if (pending.size === 0) app?.setPendingFlush?.(false)
  }
}
