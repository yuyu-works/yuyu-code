import { useEffect, useState, type RefObject } from 'react'

/**
 * Whether text is selected in the thread. MessageScroller follows the end again once it is near
 * it, which would move the selection away while a reply streams, so a selection holds the thread.
 */
export function useSelectedText(viewport: RefObject<HTMLElement | null>): boolean {
  const [selected, setSelected] = useState(false)
  useEffect(() => {
    // A refreshed page can replace the selected node. Let the browser report a new selection
    // before resuming auto-scroll, and check it again when a hidden thread becomes visible.
    const changed = (): void => {
      const view = viewport.current
      const selection = document.getSelection()
      setSelected(
        !!view && !!selection && !selection.isCollapsed && view.contains(selection.anchorNode),
      )
    }
    changed()
    document.addEventListener('selectionchange', changed)
    return () => document.removeEventListener('selectionchange', changed)
  }, [viewport])
  return selected
}
