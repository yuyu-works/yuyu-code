// Helpers for projecting active handoffs and dismissing/restoring ended failed handoffs.

import type { BotDeliverable, BotHandoffView } from '@shared/bots'
import { historyView, type HandoffHistoryEntry } from './handoff-ledger'
import type { BotHandoffRecord } from './storage'

export interface HandoffDismissalResult {
  updated: BotHandoffView[]
  affectedBots: Set<string>
  /** Reverts only unchanged entries modified by this call; skips deleted or reassigned ones. */
  rollback: (currentHistory?: readonly HandoffHistoryEntry[]) => void
}

interface DismissedChange {
  entry: HandoffHistoryEntry
  previousDismissedAt: number | undefined
  writtenDismissedAt: number | undefined
}

function makeRollback(
  initialHistory: readonly HandoffHistoryEntry[],
  changes: DismissedChange[],
): (currentHistory?: readonly HandoffHistoryEntry[]) => void {
  return (currentHistory = initialHistory) => {
    if (changes.length === 0) return
    const live = new Set(currentHistory)
    for (const { entry, previousDismissedAt, writtenDismissedAt } of changes.splice(0)) {
      if (!live.has(entry)) continue
      if (entry.status !== 'failed' || entry.reassignedTo !== undefined) continue
      if (entry.dismissedAt !== writtenDismissedAt) continue
      if (previousDismissedAt === undefined) delete entry.dismissedAt
      else entry.dismissedAt = previousDismissedAt
    }
  }
}

/** Projects an active hand-off record into the view shown by Tasks and Collaboration. */
export function buildActiveHandoffView(
  record: BotHandoffRecord,
  deliverables: BotDeliverable[],
): BotHandoffView {
  return {
    id: record.id,
    fromBotId: record.fromBotId,
    toBotId: record.botId,
    fromSessionId: record.sourceSessionId,
    ...(record.entryId ? { entryId: record.entryId } : {}),
    title: record.title,
    chain: [...record.chain],
    status: 'running',
    ...(deliverables.length > 0 ? { deliverables } : {}),
    ...(record.routingReason ? { routingReason: record.routingReason } : {}),
    ...(record.targetHostId !== undefined ? { targetHostId: record.targetHostId } : {}),
    ...(record.targetHostName ? { targetHostName: record.targetHostName } : {}),
    ...(record.projectPath !== undefined ? { projectPath: record.projectPath } : {}),
    ...(record.projectName ? { projectName: record.projectName } : {}),
    ...(record.workspace ? { workspace: true as const } : {}),
    createdAt: record.createdAt,
    endedAt: null,
    ...(record.reassignedTo ? { reassignedTo: record.reassignedTo } : {}),
    ...(record.reassignedFrom ? { reassignedFrom: record.reassignedFrom } : {}),
  }
}

/** Collects every Bot touched by an ended handoff so all views and windows stay in sync. */
export function handoffInvolvedBotIds(
  entry: Pick<HandoffHistoryEntry, 'chain' | 'fromBotId' | 'toBotId'>,
): string[] {
  const ids = new Set<string>(entry.chain)
  if (entry.fromBotId) ids.add(entry.fromBotId)
  ids.add(entry.toBotId)
  return [...ids]
}

function toReturnedView(
  entry: HandoffHistoryEntry,
  hasOriginalPrompt: (id: string) => boolean,
): BotHandoffView {
  const view = historyView(entry)
  if (!hasOriginalPrompt(entry.id)) view.originalPromptUnavailable = true
  return view
}

/**
 * Marks ended, failed handoffs in `history` as dismissed (`dismissedAt = now`).
 * Skips active, completed, unknown, and already-dismissed IDs without error.
 */
export function dismissFailedHandoffs(
  history: readonly HandoffHistoryEntry[],
  handoffIds: readonly string[],
  now: number,
  hasOriginalPrompt: (id: string) => boolean,
  isActive: (id: string) => boolean,
): HandoffDismissalResult {
  const updated: BotHandoffView[] = []
  const affectedBots = new Set<string>()
  const changes: DismissedChange[] = []
  const rollback = makeRollback(history, changes)
  if (handoffIds.length === 0) return { updated, affectedBots, rollback }
  const byId = new Map<string, HandoffHistoryEntry>()
  for (const entry of history) byId.set(entry.id, entry)
  const seen = new Set<string>()
  for (const id of handoffIds) {
    if (seen.has(id)) continue
    seen.add(id)
    if (isActive(id)) continue
    const entry = byId.get(id)
    if (!entry || entry.status !== 'failed' || entry.dismissedAt !== undefined) continue
    changes.push({ entry, previousDismissedAt: entry.dismissedAt, writtenDismissedAt: now })
    entry.dismissedAt = now
    updated.push(toReturnedView(entry, hasOriginalPrompt))
    for (const botId of handoffInvolvedBotIds(entry)) affectedBots.add(botId)
  }
  return { updated, affectedBots, rollback }
}

/**
 * Clears `dismissedAt` on previously dismissed failed handoffs in `history`.
 * Skips active, completed, unknown, and non-dismissed IDs without error.
 */
export function restoreDismissedHandoffs(
  history: readonly HandoffHistoryEntry[],
  handoffIds: readonly string[],
  hasOriginalPrompt: (id: string) => boolean,
  isActive: (id: string) => boolean,
): HandoffDismissalResult {
  const updated: BotHandoffView[] = []
  const affectedBots = new Set<string>()
  const changes: DismissedChange[] = []
  const rollback = makeRollback(history, changes)
  if (handoffIds.length === 0) return { updated, affectedBots, rollback }
  const byId = new Map<string, HandoffHistoryEntry>()
  for (const entry of history) byId.set(entry.id, entry)
  const seen = new Set<string>()
  for (const id of handoffIds) {
    if (seen.has(id)) continue
    seen.add(id)
    if (isActive(id)) continue
    const entry = byId.get(id)
    if (!entry || entry.status !== 'failed' || entry.dismissedAt === undefined) continue
    changes.push({ entry, previousDismissedAt: entry.dismissedAt, writtenDismissedAt: undefined })
    delete entry.dismissedAt
    updated.push(toReturnedView(entry, hasOriginalPrompt))
    for (const botId of handoffInvolvedBotIds(entry)) affectedBots.add(botId)
  }
  return { updated, affectedBots, rollback }
}

/**
 * Persists handoff dismissal/restoration edits, rolling back only this call's in-memory changes
 * if persistence fails while still notifying Bots whose requests were already persisted.
 */
export async function persistAndNotifyHandoffDismissal(params: {
  result: HandoffDismissalResult
  requestAffectedBots: ReadonlySet<string>
  currentHistory: () => readonly HandoffHistoryEntry[]
  persistHandoffs: () => Promise<void>
  notifyBots: (botIds: Iterable<string>) => Promise<void>
}): Promise<void> {
  const { result, requestAffectedBots, currentHistory, persistHandoffs, notifyBots } = params
  if (result.updated.length === 0) {
    if (requestAffectedBots.size > 0) await notifyBots(requestAffectedBots)
    return
  }
  try {
    await persistHandoffs()
  } catch (error) {
    result.rollback(currentHistory())
    if (requestAffectedBots.size > 0) {
      try {
        await notifyBots(requestAffectedBots)
      } catch {
        // Keep the original persistence failure as the rejected error.
      }
    }
    throw error
  }
  const allAffected = new Set<string>(requestAffectedBots)
  for (const botId of result.affectedBots) allAffected.add(botId)
  await notifyBots(allAffected)
}

/** Runs dismissal or restoration, persists with rollback on failure, and notifies affected Bots. */
export async function applyAndPersistHandoffDismissal(params: {
  mode: 'dismiss' | 'restore'
  handoffIds: readonly string[]
  now: number
  requestAffectedBots: ReadonlySet<string>
  currentHistory: () => readonly HandoffHistoryEntry[]
  hasOriginalPrompt: (id: string) => boolean
  isActive: (id: string) => boolean
  persistHandoffs: () => Promise<void>
  notifyBots: (botIds: Iterable<string>) => Promise<void>
}): Promise<BotHandoffView[]> {
  const {
    mode,
    handoffIds,
    now,
    requestAffectedBots,
    currentHistory,
    hasOriginalPrompt,
    isActive,
    persistHandoffs,
    notifyBots,
  } = params
  const result =
    mode === 'dismiss'
      ? dismissFailedHandoffs(currentHistory(), handoffIds, now, hasOriginalPrompt, isActive)
      : restoreDismissedHandoffs(currentHistory(), handoffIds, hasOriginalPrompt, isActive)
  await persistAndNotifyHandoffDismissal({
    result,
    requestAffectedBots,
    currentHistory,
    persistHandoffs,
    notifyBots,
  })
  return result.updated
}

/** Lists handoffs along a chain `botId` is on, active or ended since `since`, newest first. */
export function listHandoffViewsFor(params: {
  botId: string
  active: Iterable<BotHandoffRecord>
  history: readonly HandoffHistoryEntry[]
  since: number
  limit: number
  projectActive: (record: BotHandoffRecord) => BotHandoffView
  hasOriginalPrompt: (id: string) => boolean
}): BotHandoffView[] {
  const { botId, active, history, since, limit, projectActive, hasOriginalPrompt } = params
  const live = [...active]
    .filter((record) => record.chain.includes(botId) || record.fromBotId === botId)
    .map(projectActive)
  const ended = history
    .filter(
      (item) =>
        (item.chain.includes(botId) || item.fromBotId === botId) &&
        (item.endedAt ?? item.createdAt) >= since,
    )
    .map((item) => toReturnedView(item, hasOriginalPrompt))
  return [...live, ...ended]
    .sort((a, b) => (b.endedAt ?? b.createdAt) - (a.endedAt ?? a.createdAt))
    .slice(0, limit)
}
