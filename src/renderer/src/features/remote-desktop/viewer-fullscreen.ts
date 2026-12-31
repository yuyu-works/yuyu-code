import { useCallback, useEffect, useRef, useState, type FocusEvent, type RefObject } from 'react'

/** The pointer rests this long on the handle first: it also passes there on its way to a menu bar. */
const OPEN_AFTER_MS = 180
const HIDE_AFTER_MS = 500
/** The bar stays this long as full screen begins, to show where it goes. */
const SHOW_AT_START_MS = 2_000

interface KeyboardLock {
  lock?(keys?: string[]): Promise<void>
  unlock?(): void
}

// While it is locked, Esc and the system's shortcuts reach the page, and holding Esc leaves.
const keyboard = (): KeyboardLock | undefined =>
  (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard

/** Shows a viewer's page on the whole display, with its bar out of the way until it is asked for. */
export function useViewerFullscreen(pageRef: RefObject<HTMLElement | null>) {
  const [active, setActive] = useState(false)
  const [barShown, setBarShown] = useState(false)
  const [barFocused, setBarFocused] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showBar = useCallback((shown: boolean, afterMs: number) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setBarShown(shown), afterMs)
  }, [])

  useEffect(() => {
    const sync = (): void => {
      const now =
        document.fullscreenElement !== null && document.fullscreenElement === pageRef.current
      setActive(now)
      if (now) {
        setBarFocused(
          !!document.activeElement?.matches(':focus-visible') &&
            !!pageRef.current?.querySelector('header')?.contains(document.activeElement),
        )
        setBarShown(true)
        showBar(false, SHOW_AT_START_MS)
        keyboard()
          ?.lock?.()
          .catch(() => {})
      } else {
        setBarFocused(false)
        keyboard()?.unlock?.()
      }
    }
    document.addEventListener('fullscreenchange', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [pageRef, showBar])

  const toggle = useCallback(async (): Promise<void> => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await pageRef.current?.requestFullscreen({ navigationUI: 'hide' })
    } catch (error) {
      console.error('Could not change full screen', error)
    }
  }, [pageRef])

  const focus = {
    onFocus: (event: FocusEvent<HTMLElement>) =>
      setBarFocused(event.target.matches(':focus-visible')),
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setBarFocused(false)
    },
  }

  return {
    available: typeof document !== 'undefined' && document.fullscreenEnabled,
    active,
    barShown: barShown || barFocused,
    toggle,
    /** For the handle at the top edge, which brings the bar out. */
    edge: {
      ...focus,
      onPointerEnter: () => showBar(true, OPEN_AFTER_MS),
      onPointerLeave: () => showBar(false, HIDE_AFTER_MS),
      onPointerDown: () => {
        setBarFocused(false)
        showBar(true, 0)
      },
    },
    /** For the bar, which stays while it is used. */
    bar: active
      ? {
          ...focus,
          // Clicking an already keyboard-focused control does not fire focus again.
          onPointerDown: () => setBarFocused(false),
          onPointerEnter: () => showBar(true, 0),
          onPointerLeave: () => showBar(false, HIDE_AFTER_MS),
        }
      : {},
  }
}
