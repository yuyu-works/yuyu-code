import { useLayoutEffect, type RefObject } from 'react'
import { REVEAL_TTL_MS, useRevealStore } from '@renderer/stores/reveal'
import { useViewerStore } from '@renderer/stores/viewer'
import { readDraftComments } from './composer/drafts'
import { useTurnStepsExpandedStore } from './entries/turn-steps-model'
import {
  distanceFromEnd,
  itemAtTop,
  readingPosition,
  STICK_TO_BOTTOM_THRESHOLD,
} from './reading-position'

type Guard = (dropped: ReadonlySet<string>) => boolean
const guards = new Map<string, Set<Guard>>()

// A session can be shown in more than one place, each with its own scroll position and holds.
function register(sessionId: string, guard: Guard): () => void {
  const readers = guards.get(sessionId) ?? new Set<Guard>()
  readers.add(guard)
  guards.set(sessionId, readers)
  return () => {
    readers.delete(guard)
    if (readers.size === 0) guards.delete(sessionId)
  }
}

export function useHistoryHold(sessionId: string, active: boolean): void {
  useLayoutEffect(() => {
    if (active) return register(sessionId, () => false)
  }, [sessionId, active])
}

export function hasPendingReveal(sessionId: string): boolean {
  const target = useRevealStore.getState().target
  return (
    target !== null && target.sessionId === sessionId && Date.now() - target.at <= REVEAL_TTL_MS
  )
}

// Runs, groups and reply footers take their key from the first entry they cover.
function losesItem(key: string, dropped: ReadonlySet<string>): boolean {
  return dropped.has(key) || dropped.has(key.replace(/^(?:run|group|turn_steps|reply):/, ''))
}

const OPEN = [
  ':focus',
  'details[open]',
  '.ui-tcc[data-open]',
  '.ui-tcc-group[data-open]',
  '[aria-expanded="true"]',
  '[data-diff-block]',
  '[data-popup-open]',
  '[data-popover-open]',
  '[data-sticky-open]',
  '[data-elevated-open]',
].join(',')

function canTrimViewport(view: HTMLElement, column: HTMLElement, dropped: ReadonlySet<string>) {
  // Selection changes and scrollbar moves can precede their React updates by a frame.
  const selection = view.ownerDocument.getSelection()
  if (selection && !selection.isCollapsed) return false
  const distance = distanceFromEnd(view, column)
  if (distance === null || distance > STICK_TO_BOTTOM_THRESHOLD) return false

  // Even at the bottom a folded turn can fit several pages in the visible area.
  const top = itemAtTop(view, column, { detached: true, edgeThreshold: -1 })
  if (top && losesItem(top.item, dropped)) return false
  for (const node of column.querySelectorAll(OPEN)) {
    const key = node.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    if (key && losesItem(key, dropped)) return false
  }
  return true
}

export function useHistoryViewport(
  sessionId: string,
  viewport: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  following: () => boolean,
): void {
  useLayoutEffect(
    () =>
      register(sessionId, (dropped) => {
        const view = viewport.current
        const column = content.current
        return !!view && !!column && following() && canTrimViewport(view, column, dropped)
      }),
    [sessionId, viewport, content, following],
  )
}

/** Only called once a recoverable page boundary is known, never on each streamed token. */
export function canTrimHistory(sessionId: string, dropped: ReadonlySet<string>): boolean {
  const viewer = useViewerStore.getState().request
  if (hasPendingReveal(sessionId) || viewer?.sessionId === sessionId) return false
  // Inline SVGs open a standalone canvas without a session id.
  if (viewer?.sessionId === null) {
    const key = viewer.from?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    if (key && losesItem(key, dropped)) return false
  }
  const readers = guards.get(sessionId)
  if (!readers && readingPosition(sessionId)) return false
  for (const allows of readers ?? []) if (!allows(dropped)) return false
  if (readDraftComments(sessionId).some((comment) => dropped.has(comment.entryId))) return false
  // A manually opened group can be virtualized, with no disclosure left in the DOM to inspect.
  const prefix = sessionId + '\0'
  for (const [key, open] of Object.entries(useTurnStepsExpandedStore.getState().overrides)) {
    if (open && key.startsWith(prefix) && losesItem(key.slice(prefix.length), dropped)) return false
  }
  return true
}
