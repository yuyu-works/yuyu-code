// What a Bot's record of its work takes from the session doing it, both for a change as it happens
// and for a look at the session later.

import type { SessionSummary } from '@shared/agent-host'
import { lastTurnError, type BotRequest } from '@shared/bots'
import type { SessionInterrupted } from '@shared/thread'

/**
 * Whether the session still stands where its host's stop cut its turn off. Quitting stops the
 * agents, so that turn reads as failed as well, until the session's next one.
 */
export function cutByRestart(update: {
  status: string
  interrupted?: SessionInterrupted | null
}): boolean {
  return update.interrupted != null && (update.status === 'ready' || update.status === 'closed')
}

/** Whether work stands as waiting on a card. Read back from disk, only the times of it are left. */
export function hasCard(request: BotRequest): boolean {
  return (
    Boolean(request.escalatedEntryId || request.waitingTitle) ||
    request.waitingUserSince !== undefined ||
    request.askedAt !== undefined
  )
}

/** Work that failed only because the record of its session did not read, and still points at it. */
export function isUnreadWork(request: BotRequest): boolean {
  return (
    request.status === 'failed' &&
    request.errorCode === 'bot_session_damaged' &&
    request.sessionId !== null &&
    request.archivedAt === null &&
    !request.supersededBy
  )
}

export function workStateOf(summary: SessionSummary) {
  return {
    status: summary.status,
    permissionCount: summary.permissionCount,
    error: lastTurnError(summary.lastTurn) ?? summary.error ?? null,
    lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
    lastTurnReason: summary.lastTurn?.reason ?? null,
    workPending: summary.workPending === true,
    outsideTurns: true as const,
    ...(summary.botDroppedCalls ? { droppedCalls: summary.botDroppedCalls } : {}),
  }
}

/** The Bot's own queue and other Bots waiting on this work. */
export function queuesAfter(
  request: BotRequest,
  requests: Iterable<BotRequest>,
  options?: { waitersOnly?: boolean },
): Set<string> {
  const botIds = new Set(options?.waitersOnly ? [] : [request.botId])
  for (const other of requests) {
    if (other.status === 'queued' && other.waitsFor === request.id) botIds.add(other.botId)
  }
  return botIds
}
