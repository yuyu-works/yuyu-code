// What a Bot's record of its work takes from the session doing it, both for a change as it happens
// and for a look at the session later.

import type { SessionSummary } from '@shared/agent-host'
import { lastTurnError, type BotRequest } from '@shared/bots'
import type { SessionInterrupted, StopReason } from '@shared/thread'
import { setWorkErrorTemplate } from './manager-state'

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

/** Planned continuation timestamp (ms) when the last turn hit a plan limit and will continue. */
export function plannedLimitContinueAt(
  state:
    | {
        lastTurnReason?: StopReason | 'failed' | 'limit' | null
        lastTurnContinuesAt?: number | null
      }
    | null
    | undefined,
): number | null {
  if (!state || state.lastTurnReason !== 'limit') return null
  const at = state.lastTurnContinuesAt
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null
}

/** Records a work request as paused waiting for a planned plan-limit automatic continuation. */
export function markRequestWaitingLimit(
  request: BotRequest,
  continuesAt: number,
  lastTurnEndedAt: number | null | undefined,
  lastWorkTurnEndedAt: Map<string, number>,
): void {
  request.status = 'running'
  request.continuesAt = continuesAt
  setWorkErrorTemplate(request, null)
  if (lastTurnEndedAt != null) lastWorkTurnEndedAt.set(request.id, lastTurnEndedAt)
}

export function workStateOf(summary: SessionSummary) {
  const continuesAt =
    summary.lastTurn?.reason === 'limit' &&
    typeof summary.lastTurn.continuesAt === 'number' &&
    Number.isFinite(summary.lastTurn.continuesAt) &&
    summary.lastTurn.continuesAt > 0
      ? summary.lastTurn.continuesAt
      : null
  return {
    status: summary.status,
    permissionCount: summary.permissionCount,
    error: lastTurnError(summary.lastTurn) ?? summary.error ?? null,
    lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
    ...(summary.lastTurn?.botTurnId ? { lastTurnId: summary.lastTurn.botTurnId } : {}),
    lastTurnReason: summary.lastTurn?.reason ?? null,
    ...(continuesAt !== null ? { lastTurnContinuesAt: continuesAt } : {}),
    workPending: summary.workPending === true,
    outsideTurns: true as const,
    ...(summary.botDroppedCalls ? { droppedCalls: summary.botDroppedCalls } : {}),
  }
}

export type QueueChange = 'work' | 'writer' | 'slot'

/** Only queues with work waiting for the shared slot need to join the usual dependants. */
export function queuesAfter(
  request: BotRequest,
  requests: Iterable<BotRequest>,
  globalLimit: number | null,
  change: QueueChange,
): Set<string> {
  const botIds = new Set(change === 'work' ? [request.botId] : [])
  for (const other of requests) {
    if (other.status !== 'queued' || other.id === request.id || other.supersededBy) continue
    if (
      other.waitsFor === request.id ||
      (change !== 'writer' && (other.botId === request.botId || globalLimit !== null))
    ) {
      botIds.add(other.botId)
    }
  }
  return botIds
}
