import type { BotDeliverable } from '@shared/bots'
import type { PushPrimaryDeliverable } from '@shared/remote/push'

export function primaryPushDeliverableOf(
  deliverables: readonly BotDeliverable[],
): PushPrimaryDeliverable | undefined {
  const artifact = deliverables.find(
    (item): item is Extract<BotDeliverable, { kind: 'artifact' }> => item.kind === 'artifact',
  )
  if (artifact) {
    return {
      kind: 'artifact',
      title: artifact.title.slice(0, 120),
      artifactId: artifact.artifactId,
      hostId: artifact.hostId,
    }
  }
  const file = deliverables.find(
    (item): item is Extract<BotDeliverable, { kind: 'file' }> => item.kind === 'file',
  )
  if (file) {
    return {
      kind: 'file',
      title: file.name.slice(0, 120),
      hostId: file.hostId,
    }
  }
  return undefined
}

/** What a Bot chat got or made, until the notice of the turn that had it. */
export interface PendingPushDelivery {
  requestId?: string
  deliverables: BotDeliverable[]
  /** The report that brings it; none when the chat made it itself. */
  report?: string
}
