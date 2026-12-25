// Keeps the keyboard's place when the control that has the focus is taken off the page: its row moves
// to another group or is deleted, or it turns into the button for what comes next.

import { useLayoutEffect, useRef, type FocusEvent } from 'react'

export interface KeptFocus {
  onFocus: (event: FocusEvent<HTMLElement>) => void
  onBlur: (event: FocusEvent<HTMLElement>) => void
}

/** Whether nothing has the focus, so that giving it to something takes it from nothing. */
export function focusIsLost(): boolean {
  const { activeElement } = document
  return activeElement === null || activeElement === document.body
}

/**
 * The handlers go on what holds the controls. `find` names the one to go on from, given the one
 * that is gone, which still has the parents that went with it.
 */
export function useKeptFocus(
  find: (gone: HTMLElement) => HTMLElement | null | undefined,
): KeptFocus {
  const held = useRef<{ control: HTMLElement; byKeyboard: boolean } | null>(null)
  // After every render, since any of them can be the one that takes it away.
  useLayoutEffect(() => {
    if (!held.current || held.current.control.isConnected) return
    const { control, byKeyboard } = held.current
    held.current = null
    // The page does not scroll after a row that was clicked.
    if (focusIsLost()) find(control)?.focus({ preventScroll: !byKeyboard })
  })
  return {
    onFocus: ({ target, currentTarget }) => {
      // The focus of a menu or a dialog opened from here comes through here too.
      if (!currentTarget.contains(target)) return
      held.current = { control: target, byKeyboard: target.matches(':focus-visible') }
    },
    onBlur: ({ target }) => {
      // A button that turns disabled loses the focus as well, but nobody moved it.
      if (!target.matches(':disabled')) held.current = null
    },
  }
}
