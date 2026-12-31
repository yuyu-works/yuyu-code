type Flush = () => Promise<boolean>

// Signal every new edit, but keep one listener per writer. Completing one
// writer must not clear another editor's work or advance its version.
const pending = new Map<Flush, (() => void) | undefined>()
const inputs = new Map<Flush, true | 'inbox'>()

export function setPendingFlush(flush: Flush, active: boolean | 'inbox' | 'background'): void {
  if (typeof window === 'undefined') return
  const app = window.kettu?.app
  const hasInbox = () => [...inputs.values()].includes('inbox')
  const hadInbox = hasInbox()
  if (active) {
    if (!pending.has(flush)) pending.set(flush, app?.onBeforeQuitFlush?.(flush))
    if (active !== 'background') {
      inputs.set(flush, active)
      app?.setPendingFlush?.(hasInbox() ? 'inbox' : true)
      return
    }
  } else {
    if (!pending.has(flush)) return
    pending.get(flush)?.()
    pending.delete(flush)
  }
  inputs.delete(flush)
  if (inputs.size === 0) app?.setPendingFlush?.(pending.size ? 'background' : false)
  else if (hadInbox && !hasInbox()) app?.setPendingFlush?.(true)
}
