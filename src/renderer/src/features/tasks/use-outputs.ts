import { useEffect, useMemo } from 'react'
import type { TaskDeliverable } from '@shared/workflow'
import { artifactListShown, useArtifactsStore } from '@renderer/stores/artifacts'

/** The outputs that are still there: a document the user deleted leaves the list. */
export function useOutputs(items: readonly TaskDeliverable[] | undefined): TaskDeliverable[] {
  const documents = !!items?.some((item) => item.kind === 'document')
  useEffect(() => {
    if (!documents) return
    artifactListShown(true)
    return () => artifactListShown(false)
  }, [documents])
  const hidden = useArtifactsStore((s) => (documents ? s.hidden : null))
  return useMemo(
    () => (items ?? []).filter((i) => i.kind !== 'document' || !hidden?.has(i.artifactId)),
    [items, hidden],
  )
}
