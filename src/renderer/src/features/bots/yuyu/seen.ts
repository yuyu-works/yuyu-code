// Whether anyone can see a figure: off screen, or in a window that is hidden or in the background,
// it holds still.
import { subscribePageVisibility, subscribeWindowBlurred } from '@renderer/lib/page-visibility'

let watcher: IntersectionObserver | null = null
/** What to run once an element is back on screen. */
const returns = new WeakMap<Element, () => void>()

/** Marks an element off screen while it is, so its animations hold still. Serves as a ref too. */
export function watchOnScreen(el: Element | null, back?: () => void): (() => void) | undefined {
  if (!el || typeof IntersectionObserver !== 'function') return undefined
  watcher ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const returned = isIntersecting && target.hasAttribute('data-offscreen')
      target.toggleAttribute('data-offscreen', !isIntersecting)
      if (returned) returns.get(target)?.()
    }
  })
  if (back) returns.set(el, back)
  watcher.observe(el)
  return () => {
    watcher?.unobserve(el)
    returns.delete(el)
    el.removeAttribute('data-offscreen')
  }
}

export const quietPage = () =>
  document.visibilityState !== 'visible' ||
  document.documentElement.hasAttribute('data-page-hidden') ||
  document.documentElement.hasAttribute('data-window-blurred')

/** Runs `tell` with whether the page is quiet each time that changes, until told to stop. */
export function watchPage(tell: (quiet: boolean) => void): () => void {
  let last = quietPage()
  const check = () => {
    const quiet = quietPage()
    if (quiet === last) return
    last = quiet
    tell(quiet)
  }
  const stops = [subscribeWindowBlurred(check), subscribePageVisibility(check)]
  return () => {
    for (const stop of stops) stop()
  }
}
