type Flush = () => Promise<boolean>

// Signal every new edit, but keep one listener per writer. Completing one
// writer must not clear another editor's work or advance its version.
const pending = new Map<Flush, (() => void) | undefined>()
const inputs = new Set<Flush>()

export function setPendingFlush(flush: Flush, active: boolean | 'background'): void {
  if (typeof window === 'undefined') return
  const app = window.kettu?.app
  if (active) {
    if (!pending.has(flush)) pending.set(flush, app?.onBeforeQuitFlush?.(flush))
    if (active === true) {
      inputs.add(flush)
      app?.setPendingFlush?.(true)
      return
    }
  } else {
    if (!pending.has(flush)) return
    pending.get(flush)?.()
    pending.delete(flush)
  }
  inputs.delete(flush)
  if (inputs.size === 0) app?.setPendingFlush?.(pending.size ? 'background' : false)
}
