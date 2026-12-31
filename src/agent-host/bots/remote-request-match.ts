// The work session another computer says it already has for a request.

import type { BotRemoteRequestSessionMatch, BotWorkSessionState } from '@shared/bots'
import { plannedLimitContinueAt } from './work-state'

export function parseRemoteRequestMatch(
  raw: unknown,
  excluded?: ReadonlySet<string>,
): BotRemoteRequestSessionMatch | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Partial<BotRemoteRequestSessionMatch>
  if (typeof record.sessionId !== 'string' || record.sessionId.trim().length === 0) return null
  if (excluded?.has(record.sessionId) || excluded?.has(record.sessionId.trim())) return null
  const rawState =
    record.state && typeof record.state === 'object'
      ? (record.state as Partial<BotWorkSessionState>)
      : null
  const continuesAt = plannedLimitContinueAt(rawState)
  const state: BotWorkSessionState = {
    status: typeof rawState?.status === 'string' ? rawState.status : 'running',
    permissionCount: typeof rawState?.permissionCount === 'number' ? rawState.permissionCount : 0,
    error: typeof rawState?.error === 'string' ? rawState.error : null,
    lastTurnEndedAt:
      typeof rawState?.lastTurnEndedAt === 'number' ? rawState.lastTurnEndedAt : null,
    ...(typeof rawState?.resumedAt === 'number' ? { resumedAt: rawState.resumedAt } : {}),
    ...(typeof rawState?.lastTurnId === 'string' ? { lastTurnId: rawState.lastTurnId } : {}),
    ...(rawState?.lastTurnReason !== undefined ? { lastTurnReason: rawState.lastTurnReason } : {}),
    ...(continuesAt !== null ? { lastTurnContinuesAt: continuesAt } : {}),
    workPending: rawState?.workPending === true,
    ...(rawState?.archivedAt !== undefined ? { archivedAt: rawState.archivedAt } : {}),
    ...(rawState?.pinnedAt !== undefined ? { pinnedAt: rawState.pinnedAt } : {}),
    ...(rawState?.interrupted !== undefined ? { interrupted: rawState.interrupted } : {}),
    ...(rawState?.received !== undefined ? { received: rawState.received } : {}),
  }
  return {
    sessionId: record.sessionId,
    branch: typeof record.branch === 'string' ? record.branch : null,
    ...(typeof record.worktree === 'boolean' ? { worktree: record.worktree } : {}),
    ...(typeof record.baseBranch === 'string' || record.baseBranch === null
      ? { baseBranch: record.baseBranch }
      : {}),
    createdAt: typeof record.createdAt === 'number' ? record.createdAt : 0,
    state,
    ...(typeof record.deliveryAt === 'number' || record.deliveryAt === null
      ? { deliveryAt: record.deliveryAt }
      : {}),
  }
}
