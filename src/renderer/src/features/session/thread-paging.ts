import { useCallback, useMemo, useState } from 'react'
import { loadOlder, useThreadsStore } from '@renderer/stores/threads'
import { entryFrom, firstEntryOf } from './kept-page-scroll'
import type { ViewportScrollFollowState } from './reading-position'
import type { Item } from './thread-items'

// Few, since they mount in one frame; more follow in the next ones while the top is still near.
export const MORE_ITEMS = 4

export function readerScrolledUp(
  state: ViewportScrollFollowState,
  previousTop: number,
  upUntil: number,
): boolean {
  return (
    state.userScrolled &&
    state.detached &&
    !state.returnPending &&
    !state.gapOpen &&
    state.lastTop < previousTop &&
    (state.held !== null || performance.now() < upUntil)
  )
}

/** Count the loaded rows above the rendered slice too, without measuring any new DOM. */
export function prefetchOlder(
  sessionId: string,
  view: HTMLElement,
  shownFrom: number,
  heightAt: (index: number) => number,
): void {
  // The last batch can mount while the request travels. Earlier batches may never be read.
  if (shownFrom > MORE_ITEMS) return
  const replica = useThreadsStore.getState().replicas[sessionId]
  if (replica?.status !== 'ready' || replica.stale || replica.gap) return
  if (replica.loadingOlder || replica.olderFailure) return
  let remaining = 1.5 * view.clientHeight - view.scrollTop
  if (remaining <= 0) return
  for (let i = shownFrom - 1; i >= 0; i--) {
    remaining -= heightAt(i)
    if (remaining <= 0) return
  }
  void loadOlder(sessionId)
}

/**
 * The index of the first rendered item. The rendered items start at an entry rather than an
 * index, so items arriving at the end never push older ones out, and a page loaded before them
 * shows only as the view comes near it. The first render starts at `first` at the latest.
 */
export function useShownFrom(
  items: readonly Item[],
  order: readonly string[],
  first: number,
  defaultStart: number,
): { shownFrom: number; showFrom: (index: number) => void } {
  const [from, setFrom] = useState(() => entryFrom(items, Math.min(first, defaultStart)))
  const shownFrom = useMemo(() => {
    if (from === null) return defaultStart
    const start = order.indexOf(from)
    if (start < 0) return defaultStart
    for (let i = 0; i < items.length; i++) {
      if (firstEntryOf(items[i]) === from) return i
    }
    let cursor = 0
    for (let i = 0; i < items.length; i++) {
      const id = firstEntryOf(items[i])
      if (id === null) continue
      const pos = order.indexOf(id, cursor)
      if (pos >= 0) {
        cursor = pos
        if (pos >= start) return i
      }
    }
    return items.length
  }, [from, order, items, defaultStart])
  const showFrom = useCallback((index: number) => setFrom(entryFrom(items, index)), [items])
  return { shownFrom, showFrom }
}
