// What comes with visiting a routine's own page, as with New routine's: the ways out of it to the
// Routines list, which routine that was, and the place each one was scrolled to.

import { useEffect, useLayoutEffect, useRef, type RefObject, type UIEvent } from 'react'
import { backTo } from '@renderer/app/history'
import { isEditable } from '@renderer/features/artifacts/keys'
import {
  openRoutines,
  returnedTo,
  useViewStore,
  type RoutinesSectionView,
} from '@renderer/stores/view'

let visited: string | null = null

/** Remembers the routine whose page shows, for the list it goes back to. */
export function useVisit(routineId: string): void {
  useEffect(() => {
    visited = routineId
  }, [routineId])
}

/** The routine whose page was open before the list, said once. */
export function takeVisit(): string | null {
  const routineId = visited
  visited = null
  return routineId
}

/** The page's Back: to the Routines list. */
export function leaveRoutine(): void {
  backTo({ kind: 'routines' }, () => openRoutines({ toList: true, restoreScroll: true }))
}

/** Esc leaves the page for the Routines list, as the back link does. */
export function useBackOnEscape(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (isEditable(event.target)) return
      if (document.querySelector('[data-open][data-slot$="-content"]')) return
      if (useViewStore.getState().settings.open) return
      event.preventDefault()
      leaveRoutine()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

/** How many pages' places are remembered at most. */
const REMEMBERED_SCROLL = 30
const places = new Map<string, number>()

function remember(key: string, top: number): void {
  places.delete(key)
  places.set(key, top)
  if (places.size > REMEMBERED_SCROLL) places.delete(places.keys().next().value!)
}

/** Going back to a page finds it where it was left; opening it anew starts at its top. */
export function useKeptScroll(
  key: string | undefined,
  view: RoutinesSectionView | undefined,
): { ref: RefObject<HTMLDivElement | null>; onScroll: (event: UIEvent<HTMLDivElement>) => void } {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!key || !view) return
    ref.current?.scrollTo({ top: returnedTo(view) ? (places.get(key) ?? 0) : 0 })
    // Only as the page opens or turns to another routine; `view` is a new object each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return {
    ref,
    onScroll: (event) => {
      if (key) remember(key, event.currentTarget.scrollTop)
    },
  }
}
