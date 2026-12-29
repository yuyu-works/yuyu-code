// Keep the inbox store, styles and controls off the startup path when nothing needs attention.
import { useState } from 'react'
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
import { useOverviewCount } from '@renderer/features/overview/use-overview'
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
import { useSessionsStore, waitingSessionSummaries } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { useInboxUiStore } from './inbox-store'
=======
import { useSessionsStore, waitingSessionSummaries } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { useViewStore } from '@renderer/stores/view'
import { useInboxUiStore } from './inbox-store'
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9

const LazyRequestBarBody = lazyPart(() => import('./request-bar-body'))

export function RequestBar({
  variant = 'activity',
}: {
  variant?: 'activity' | 'classic' | 'narrow'
}) {
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
  const waiting = useOverviewCount()
  const [keepOpen, setKeepOpen] = useState(false)
  if (!waiting && !keepOpen) return null
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
  const hasWaitingSessions = useSessionsStore((s) => waitingSessionSummaries(s.byId).length > 0)
  const hasWaitingTasks = useTasksStore((s) => {
    for (const task of Object.values(s.summaries)) {
      if (hasOwnBlockingTaskNeed(task)) return true
    }
    return false
  })
  const open = useInboxUiStore((s) => s.requestCardOpen)
  const hasUndo = useInboxUiStore((s) => s.requestCardHasUndo)

  if (!hasWaitingSessions && !hasWaitingTasks && !open && !hasUndo) return null
=======
  const isOverviewPageOpen = useViewStore((s) => s.main.kind === 'overview' && !s.settings.open)
  const hasWaitingSessions = useSessionsStore((s) => waitingSessionSummaries(s.byId).length > 0)
  const hasWaitingTasks = useTasksStore((s) => {
    for (const task of Object.values(s.summaries)) {
      if (hasOwnBlockingTaskNeed(task)) return true
    }
    return false
  })
  const open = useInboxUiStore((s) => s.requestCardOpen)
  const hasUndo = useInboxUiStore((s) => s.requestCardHasUndo)

  if (isOverviewPageOpen && !open && !hasUndo) return null
  if (!hasWaitingSessions && !hasWaitingTasks && !open && !hasUndo) return null
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9

  return (
    <PartBoundary>
      <LazyRequestBarBody variant={variant} onOpenChange={setKeepOpen} />
    </PartBoundary>
  )
}
