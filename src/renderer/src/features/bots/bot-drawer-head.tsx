import type { CSSProperties, ReactNode } from 'react'
import { useCornered } from '@renderer/features/shell/corner'
import { useToolbarStore } from '@renderer/features/shell/toolbar-model'
import { cn } from '@renderer/lib/utils'

/**
 * The head of a drawer over a Bot's page. The window's corner controls lie over the page's top left,
 * so the head of a drawer that reaches under them starts after them. `left` is the drawer's distance
 * from the page's left edge.
 */
export function BotDrawerHead({ left, children }: { left: number; children: ReactNode }) {
  const cornered = useCornered()
  const measured = useToolbarStore((s) => s.cornerControlsWidth)
  return (
    <header
      className={cn(
        'kbp-browser__head app-region-no-drag',
        cornered && 'kbp-browser__head--cornered',
      )}
      style={
        cornered
          ? ({
              '--kbp-drawer-left': `${left}px`,
              ...(measured != null ? { '--corner-controls': `${measured}px` } : {}),
            } as CSSProperties)
          : undefined
      }
    >
      {children}
    </header>
  )
}
