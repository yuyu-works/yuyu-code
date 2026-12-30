import type { BotHandoffView, BotRequest } from '@shared/bots'
import { canArchiveBotRequest } from './bot-tasks'

export function dismissalTargets(
  items: readonly BotRequest[],
  handoffs: readonly BotHandoffView[],
  canDismissHandoffs: boolean,
) {
  const reqIds = items.filter(canArchiveBotRequest).map((item) => item.id)
  const handoffIds = canDismissHandoffs
    ? handoffs
        .filter((item) => item.status === 'failed' && item.dismissedAt === undefined)
        .map((item) => item.id)
    : []
  if (reqIds.length === 0 && handoffIds.length === 0) return null
  const total = reqIds.length + handoffIds.length
  const key =
    total === 1
      ? reqIds.length === 1
        ? reqIds[0]!
        : `handoff:${handoffIds[0]!}`
      : 'archive-all'
  return { reqIds, handoffIds, key }
}
