// Whether anyone can see a figure: off screen, or in a window that is hidden or in the background,
// it holds still.

let watcher: IntersectionObserver | null = null

/** Marks an element off screen while it is, so its animations hold still. Serves as a ref too. */
export function watchOnScreen(el: Element | null): (() => void) | undefined {
  if (!el || typeof IntersectionObserver !== 'function') return undefined
  watcher ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      entry.target.toggleAttribute('data-offscreen', !entry.isIntersecting)
  })
  watcher.observe(el)
  return () => {
    watcher?.unobserve(el)
    el.removeAttribute('data-offscreen')
  }
}

export const quietPage = () =>
  document.visibilityState !== 'visible' ||
  document.documentElement.hasAttribute('data-page-hidden') ||
  document.documentElement.hasAttribute('data-window-blurred')
