// Keep the inbox store, styles and controls off the startup path when nothing needs attention.
import { useState } from 'react'
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import { useOverviewCount } from '@renderer/features/overview/use-overview'

const LazyRequestBarBody = lazyPart(() => import('./request-bar-body'))

export function RequestBar({
  variant = 'activity',
}: {
  variant?: 'activity' | 'classic' | 'narrow'
}) {
  const waiting = useOverviewCount()
  const [keepOpen, setKeepOpen] = useState(false)
  if (!waiting && !keepOpen) return null

  return (
    <PartBoundary>
      <LazyRequestBarBody variant={variant} onOpenChange={setKeepOpen} />
    </PartBoundary>
  )
}
