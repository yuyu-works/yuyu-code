import { AnimatePresence, motion } from 'motion/react'
import { Spinner } from '@renderer/components/ui/spinner'
import { useWaitNote } from '@renderer/features/session/use-wait-note'
import { fadeExit } from '@renderer/lib/motion'
import { useSlowLineStore } from '@renderer/stores/slow-line'

/** Over the top bar, why a computer has not answered yet what the user asked of it. */
export function SlowLinePill() {
  const key = useSlowLineStore((s) => s.waiting[0] ?? null)
  const note = useWaitNote(key || null)
  return (
    <AnimatePresence initial={false}>
      {key !== null && note && (
        <motion.div
          key={key}
          role="status"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0, transition: { duration: 0.2 } }}
          exit={fadeExit}
          className="app-region-no-drag pointer-events-auto flex h-[26px] min-w-0 items-center gap-1.5 rounded-full bg-popover pr-3 pl-3 text-xs text-secondary shadow-menu"
        >
          <Spinner aria-hidden role={undefined} aria-label={undefined} className="size-3" />
          <span className="truncate">{note}</span>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
