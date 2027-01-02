// Shared IntersectionObserver per scroll container for lazy row filling.
// Uses the nearest scrolling ancestor as root so outer `overflow: clip` wrappers
// never trim the 600px preload band; when falling back to viewport root, passes
// both `rootMargin` and `scrollMargin`.

const MARGIN = '600px 0px'

type NearObserverInit = IntersectionObserverInit & { scrollMargin?: string }

interface RootEntry {
  observer: IntersectionObserver
  watched: Map<Element, () => void>
}

const entriesByRoot = new Map<Element | null, RootEntry>()
const scrollRootCache = new Map<Element, Element | null>()
let cacheClearScheduled = false
let observerCtor: typeof IntersectionObserver | null = null

export function hasNearObserver(): boolean {
  return typeof IntersectionObserver === 'function'
}

const MIN_EAGER_ROWS = 30

/** Computes how many leading rows to fill up front for the current viewport height. */
export function eagerRowCount(minRowHeight: number): number {
  if (
    typeof window === 'undefined' ||
    !Number.isFinite(window.innerHeight) ||
    window.innerHeight <= 0
  ) {
    return MIN_EAGER_ROWS
  }
  return Math.max(MIN_EAGER_ROWS, Math.ceil(window.innerHeight / minRowHeight) + 2)
}

function findScrollRoot(element: Element): Element | null {
  const parent = element.parentElement
  if (!parent || typeof getComputedStyle !== 'function') return null
  if (scrollRootCache.has(parent)) return scrollRootCache.get(parent) ?? null
  if (!cacheClearScheduled) {
    cacheClearScheduled = true
    queueMicrotask(() => {
      scrollRootCache.clear()
      cacheClearScheduled = false
    })
  }
  let cur: Element | null = parent
  while (cur && cur !== document.documentElement && cur !== document.body) {
    const oy = getComputedStyle(cur).overflowY
    if (oy === 'auto' || oy === 'scroll') {
      scrollRootCache.set(parent, cur)
      return cur
    }
    cur = cur.parentElement
  }
  scrollRootCache.set(parent, null)
  return null
}

function disconnectIfEmpty(root: Element | null, entry: RootEntry): void {
  if (entry.watched.size === 0 && entriesByRoot.get(root) === entry) {
    entry.observer.disconnect()
    entriesByRoot.delete(root)
  }
}

function getRootEntry(root: Element | null): RootEntry | null {
  if (typeof IntersectionObserver !== 'function') return null
  if (observerCtor !== IntersectionObserver) {
    for (const existing of entriesByRoot.values()) {
      existing.observer.disconnect()
      existing.watched.clear()
    }
    entriesByRoot.clear()
    observerCtor = IntersectionObserver
  }
  let entry = entriesByRoot.get(root)
  if (entry) return entry

  const watched = new Map<Element, () => void>()
  const init: NearObserverInit = root
    ? { root, rootMargin: MARGIN }
    : { rootMargin: MARGIN, scrollMargin: MARGIN }
  const observer = new IntersectionObserver((records, active) => {
    const obs = active ?? observer
    for (const record of records) {
      if (!record.isIntersecting) continue
      const el = record.target
      const onNear = watched.get(el)
      if (!onNear) continue
      watched.delete(el)
      obs.unobserve(el)
      onNear()
    }
    if (entry) disconnectIfEmpty(root, entry)
  }, init)
  entry = { observer, watched }
  entriesByRoot.set(root, entry)
  return entry
}

/**
 * Watches `element` through a shared IntersectionObserver for its scroll container.
 * Calls `onNear` once when it enters the 600px near margin and immediately stops observing it.
 */
export function observeNear(element: Element, onNear: () => void): () => void {
  const root = findScrollRoot(element)
  const entry = getRootEntry(root)
  if (!entry) {
    onNear()
    return () => {}
  }
  entry.watched.set(element, onNear)
  entry.observer.observe(element)
  return () => {
    if (entry.watched.get(element) !== onNear) return
    entry.watched.delete(element)
    entry.observer.unobserve(element)
    disconnectIfEmpty(root, entry)
  }
}
