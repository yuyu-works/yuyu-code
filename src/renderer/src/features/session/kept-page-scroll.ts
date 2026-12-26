import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { useThreadsStore } from '@renderer/stores/threads'
import { itemAtTop, STICK_TO_BOTTOM_THRESHOLD, type ReadingPosition } from './reading-position'
import type { Item } from './thread-items'

/** The entry an item starts with; a reply's footer and the turn's status start with none. */
export function firstEntryOf(item: Item | undefined): string | null {
  if (item?.type === 'entry') return item.id
  if (item?.type === 'run' || item?.type === 'group' || item?.type === 'turn_steps') {
    return item.ids[0] ?? null
  }
  return null
}

/** The entry that starts the first item at or after `index` that starts with one. */
export function entryFrom(items: readonly Item[], index: number): string | null {
  for (let i = Math.max(0, index); i < items.length; i++) {
    const id = firstEntryOf(items[i])
    if (id !== null) return id
  }
  return null
}

export function findRenderedItem(column: HTMLElement, itemKey: string): HTMLElement | null {
  if (
    typeof column.querySelector === 'function' &&
    typeof CSS !== 'undefined' &&
    typeof CSS.escape === 'function'
  ) {
    return column.querySelector<HTMLElement>(`:scope > [data-message-id="${CSS.escape(itemKey)}"]`)
  }
  for (const child of column.children) {
    if (child instanceof HTMLElement && child.dataset.messageId === itemKey) return child
  }
  return null
}

export interface UseKeptPageScrollOptions {
  sessionId: string
  items: readonly Item[]
  shownFrom: number
  returning: ReadingPosition | null
  selected: boolean
  viewport: RefObject<HTMLDivElement | null>
  content: RefObject<HTMLDivElement | null>
  detachedRef: RefObject<boolean>
  userScrolledRef: RefObject<boolean>
  returnToRef: RefObject<ReadingPosition | null>
  followBottomRef: RefObject<boolean>
  setFollowBottom: Dispatch<SetStateAction<boolean>>
  setReturnTo: Dispatch<SetStateAction<ReadingPosition | null>>
  setReturnPositioned: Dispatch<SetStateAction<boolean>>
  setReturnFailure: Dispatch<SetStateAction<{ kept: boolean } | null>>
}

export interface KeptPageScrollControls {
  keptPage: boolean
  showedKeptPage: boolean
  followEndAfterReplace: number
  rememberVisiblePosition: (options?: { allowBottom?: boolean }) => void
  rememberRevealedOnKeptPage: (itemKey: string, index: number) => void
  recordKeptPageScroll: (detached: boolean) => void
  resetKeptPageToBottom: () => void
}

/**
 * Tracks reading position and bottom-follow state while a cached (kept) session page is shown, and
 * smoothly hands off to either end-following or the remembered item once the live snapshot replaces
 * the kept page.
 */
export function useKeptPageScroll({
  sessionId,
  items,
  shownFrom,
  returning,
  selected,
  viewport,
  content,
  detachedRef,
  userScrolledRef,
  returnToRef,
  followBottomRef,
  setFollowBottom,
  setReturnTo,
  setReturnPositioned,
  setReturnFailure,
}: UseKeptPageScrollOptions): KeptPageScrollControls {
  const keptPage = useKeptPage(sessionId)
  const [shownKeptPageFor, setShownKeptPageFor] = useState<string | null>(null)
  if (keptPage && shownKeptPageFor !== sessionId) setShownKeptPageFor(sessionId)
  const showedKeptPage = keptPage || shownKeptPageFor === sessionId

  const lastReadingPosition = useRef<ReadingPosition | null>(returning)
  const keptPageAtBottomRef = useRef(returning === null)
  const wasKeptPage = useRef(keptPage)
  // Incremented once when a kept page is replaced while the reader stays at the end, so
  // MessageScroller resumes following the end even if wheel/key input at the end paused it.
  const [followEndAfterReplace, setFollowEndAfterReplace] = useState(0)

  const rememberVisiblePosition = useCallback(
    (options?: { allowBottom?: boolean }) => {
      if (!pageIsKept(sessionId)) return
      const view = viewport.current
      const column = content.current
      if (!view || !column) return
      const allowBottom = options?.allowBottom === true
      const top = itemAtTop(view, column, {
        edgeThreshold: allowBottom ? -1 : STICK_TO_BOTTOM_THRESHOLD,
        detached: true,
      })
      if (!allowBottom) keptPageAtBottomRef.current = top === null
      if (!top) {
        if (!allowBottom) lastReadingPosition.current = null
        return
      }
      const item = items.find((each) => each.key === top.item)
      lastReadingPosition.current = {
        ...top,
        entry: firstEntryOf(item),
        from: entryFrom(items, shownFrom),
        older: useThreadsStore.getState().replicas[sessionId]?.older ?? null,
      }
    },
    [items, sessionId, shownFrom, viewport, content],
  )

  const rememberRevealedOnKeptPage = useCallback(
    (itemKey: string, index: number) => {
      if (!pageIsKept(sessionId)) return
      keptPageAtBottomRef.current = false
      const column = content.current
      const inset = column ? Number.parseFloat(getComputedStyle(column).paddingTop) || 0 : 0
      const position: ReadingPosition = {
        item: itemKey,
        entry: firstEntryOf(items[index]),
        offset: inset,
        from: entryFrom(items, shownFrom),
        older: useThreadsStore.getState().replicas[sessionId]?.older ?? null,
      }
      lastReadingPosition.current = position
      requestAnimationFrame(() => {
        if (!pageIsKept(sessionId) || userScrolledRef.current) return
        if (lastReadingPosition.current !== position) return
        const view = viewport.current
        const col = content.current
        const el = col ? findRenderedItem(col, itemKey) : null
        if (!view || !el) return
        lastReadingPosition.current = {
          ...position,
          offset: el.getBoundingClientRect().top - view.getBoundingClientRect().top,
        }
      })
    },
    [items, sessionId, shownFrom, viewport, content, userScrolledRef],
  )

  const recordKeptPageScroll = useCallback(
    (detached: boolean) => {
      if (!keptPage || !viewport.current || !content.current) return
      const top = itemAtTop(viewport.current, content.current, {
        edgeThreshold: STICK_TO_BOTTOM_THRESHOLD,
        detached,
      })
      if (top) {
        keptPageAtBottomRef.current = false
        const item = items.find((each) => each.key === top.item)
        const older = useThreadsStore.getState().replicas[sessionId]?.older ?? null
        lastReadingPosition.current = {
          ...top,
          entry: firstEntryOf(item ?? undefined),
          from: entryFrom(items, shownFrom),
          older,
        }
      } else {
        keptPageAtBottomRef.current = true
        lastReadingPosition.current = null
      }
    },
    [keptPage, items, sessionId, shownFrom, viewport, content],
  )

  const resetKeptPageToBottom = useCallback(() => {
    keptPageAtBottomRef.current = true
    lastReadingPosition.current = null
  }, [])

  useLayoutEffect(() => {
    const wasKept = wasKeptPage.current
    wasKeptPage.current = keptPage
    if (!wasKept || keptPage) return
    const leftBottom = detachedRef.current || !keptPageAtBottomRef.current
    if (!leftBottom && !selected && followBottomRef.current) {
      setFollowEndAfterReplace((count) => count + 1)
    }
    if ((leftBottom || selected) && followBottomRef.current) {
      followBottomRef.current = false
      setFollowBottom(false)
    }
    if ((leftBottom || selected) && !followBottomRef.current && returnToRef.current === null) {
      const position = lastReadingPosition.current
      if (position) {
        requestAnimationFrame(() => {
          const view = viewport.current
          const column = content.current
          const target = column ? findRenderedItem(column, position.item) : null
          if (view && target) {
            const delta =
              target.getBoundingClientRect().top -
              view.getBoundingClientRect().top -
              position.offset
            if (Math.abs(delta) > 0.5) view.scrollTop = Math.max(0, view.scrollTop + delta)
            setReturnPositioned(true)
            return
          }
          returnToRef.current = position
          setReturnTo(position)
          setReturnPositioned(false)
        })
        setReturnFailure(null)
      }
    }
    setReturnFailure(null)
  }, [
    keptPage,
    selected,
    detachedRef,
    followBottomRef,
    returnToRef,
    viewport,
    content,
    setFollowBottom,
    setReturnTo,
    setReturnPositioned,
    setReturnFailure,
  ])

  return {
    keptPage,
    showedKeptPage,
    followEndAfterReplace,
    rememberVisiblePosition,
    rememberRevealedOnKeptPage,
    recordKeptPageScroll,
    resetKeptPageToBottom,
  }
}
