import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import { onProtectedSurfaceReveal } from '@renderer/lib/protected-surface'

export interface RequestFoldRegistration {
  folded: boolean | (() => boolean)
  open: () => void
  element?: () => HTMLElement | null
}

interface StoredFold extends RequestFoldRegistration {
  opened: boolean
}

/** True when `el` vertically clips part of its content behind a scroll or line-clamp box. */
export function isVerticallyClipped(el: HTMLElement | null): boolean {
  return el !== null && el.scrollHeight > el.clientHeight + 1
}

function isFoldedNow(entry: StoredFold): boolean {
  if (entry.opened) return false
  return typeof entry.folded === 'function' ? entry.folded() : entry.folded
}

function pickFirstElement(entries: readonly StoredFold[]): HTMLElement | null {
  const elements = entries
    .map((entry) => entry.element?.() ?? null)
    .filter((el): el is HTMLElement => el !== null)
  if (elements.length === 0) return null
  elements.sort((a, b) => {
    if (a === b) return 0
    const pos = a.compareDocumentPosition(b)
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1
    return 0
  })
  return elements[0] ?? null
}

/**
 * Tracks every folded or clipped section inside a waiting approval card so no allow action fires
 * while part of what it approves is still hidden. Rejecting or cancelling is never blocked.
 */
export class RequestFolds {
  private readonly entries = new Map<symbol, StoredFold>()
  private allowPausedUntil = 0

  /** Records whether `key` currently hides content, how to expand it, and where to scroll. */
  update(key: symbol, entry: RequestFoldRegistration): void {
    if (entry.folded === false) {
      this.entries.delete(key)
      return
    }
    this.entries.set(key, { ...entry, opened: false })
  }

  /** Stops tracking `key` when its component unmounts. */
  remove(key: symbol): void {
    this.entries.delete(key)
  }

  /** Clears all tracked sections. */
  clear(): void {
    this.entries.clear()
    this.allowPausedUntil = 0
  }

  /** Whether any registered section in this card still hides content. */
  hasFolded(): boolean {
    for (const entry of this.entries.values()) {
      if (isFoldedNow(entry)) return true
    }
    return false
  }

  /**
   * Expands every currently folded section and scrolls the first one into view.
   * Returns true when at least one section was folded and opened.
   */
  openAll(): boolean {
    const folded: StoredFold[] = []
    for (const entry of this.entries.values()) {
      if (isFoldedNow(entry)) folded.push(entry)
    }
    if (folded.length === 0) return false
    const firstEl = pickFirstElement(folded)
    for (const entry of folded) {
      entry.opened = true
      entry.open()
    }
    this.allowPausedUntil = performance.now() + ANSWER_PAUSE_MS
    firstEl?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    return true
  }

  /**
   * Guards an answer: when `allows` is true and any section is still folded, expands all folded
   * sections, scrolls to the first one, and returns true so the caller does not send the approval
   * yet. Denials and cancellations (`allows === false`) always return false.
   */
  interceptAllow(allows: boolean): boolean {
    if (!allows) return false
    if (this.openAll()) return true
    return performance.now() < this.allowPausedUntil
  }
}

/** The `RequestFolds` governing the surrounding approval surface, or null outside approval cards. */
export const RequestFoldsContext = createContext<RequestFolds | null>(null)

export function useRequestFolds(): RequestFolds | null {
  return useContext(RequestFoldsContext)
}

/** Creates a stable `RequestFolds` instance owned by one component. */
export function useNewRequestFolds(): RequestFolds {
  const [folds] = useState(() => new RequestFolds())
  return folds
}

/** Reuses a surrounding approval surface's `RequestFolds`, or creates one for this card. */
export function useCardRequestFolds(): RequestFolds {
  const outer = useContext(RequestFoldsContext)
  const own = useNewRequestFolds()
  return outer ?? own
}

/**
 * Registers a collapsible or clipped section with `options.folds` or the nearest
 * `RequestFoldsContext`. Set `active` to false when the section is expanded or has no hidden items.
 */
export function useRegisterRequestFold(
  active: boolean,
  onOpen: () => void,
  options?: {
    folds?: RequestFolds | null
    element?: () => HTMLElement | null
    isFolded?: () => boolean
    /** Resets `opened` whenever the section's underlying content changes in place. */
    contentKey?: unknown
  },
): void {
  const contextFolds = useContext(RequestFoldsContext)
  const folds = options?.folds !== undefined ? options.folds : contextFolds
  const contentKey = options?.contentKey
  const [key] = useState(() => Symbol('request-fold'))
  const openRef = useRef(onOpen)
  const elementRef = useRef(options?.element)
  const isFoldedRef = useRef(options?.isFolded)

  useLayoutEffect(() => {
    openRef.current = onOpen
    elementRef.current = options?.element
    isFoldedRef.current = options?.isFolded
  })

  useLayoutEffect(() => {
    if (!folds) return
    if (!active) {
      folds.update(key, { folded: false, open: () => {} })
      return
    }
    folds.update(key, {
      folded: () => (isFoldedRef.current ? isFoldedRef.current() : true),
      open: () => openRef.current(),
      element: () => elementRef.current?.() ?? null,
    })
  }, [folds, key, active, contentKey])

  useLayoutEffect(() => {
    if (!folds) return
    return () => folds.remove(key)
  }, [folds, key])
}

function isZeroLayoutBox(el: HTMLElement): boolean {
  const box = el.getBoundingClientRect()
  return box.width === 0 && box.height === 0 && el.clientWidth === 0 && el.clientHeight === 0
}

/** Tracks whether a fixed-height scroll container clips its content while collapsed. */
export function useMeasuredOverflow(
  ref: RefObject<HTMLElement | null>,
  expanded: boolean,
  content: unknown,
): boolean {
  const [overflows, setOverflows] = useState(false)

  useLayoutEffect(() => {
    if (expanded) return
    let live = true
    let observed: HTMLElement | null = null
    let observer: ResizeObserver | null = null
    const ensureObserved = (current: HTMLElement) => {
      if (observed === current || typeof ResizeObserver === 'undefined') return
      observer?.disconnect()
      observer = new ResizeObserver(measure)
      observer.observe(current)
      observed = current
    }
    const measure = () => {
      if (!live) return
      const current = ref.current
      if (!current) return
      ensureObserved(current)
      // Offscreen or hidden (display: none) surfaces collapse to 0x0; never erase known overflow.
      if (isZeroLayoutBox(current)) return
      setOverflows(isVerticallyClipped(current))
    }
    measure()
    queueMicrotask(measure)
    const stopReveal = onProtectedSurfaceReveal(measure)
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => {
        live = false
        stopReveal()
        window.removeEventListener('resize', measure)
      }
    }
    return () => {
      live = false
      stopReveal()
      observer?.disconnect()
    }
  }, [ref, expanded, content])

  return expanded ? false : overflows
}
