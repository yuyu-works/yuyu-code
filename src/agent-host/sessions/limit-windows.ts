// Reading a plan's limits from turns and usage windows.

import { createHash } from 'node:crypto'
import type {
  AgentStatus,
  LastTurn,
  LastTurnLimit,
  PlanLimit,
  SessionSummary,
} from '@shared/agent-host'
import type { Patch, ThreadState } from '@shared/thread'
import type { CancelledLimitWindow, SessionRecord } from '../storage'

/** Bind the pause to one turn without keeping the signed-in account id in session history. */
export function limitActivityOwner(
  account: string | null | undefined,
  sessionId: string,
  endedAt: number,
): string | undefined {
  if (!account) return undefined
  return createHash('sha256')
    .update(JSON.stringify([account, sessionId, endedAt]))
    .digest('hex')
}

export type ActivitySession = SessionSummary & Pick<SessionRecord, 'limitActivityOwner'>

/** Store only the strongest available identity. Learning an id later also keeps an email match. */
export function retryTargets(record: SessionRecord, status: AgentStatus): string[] {
  const account = status.account?.kind === 'account' ? status.account : null
  const email = account?.email?.trim().toLowerCase()
  const targets = ['slot']
  if (email) targets.unshift(`email:${email}`)
  if (account?.id) targets.unshift(`id:${account.id}`)
  const model = record.provider ? [record.provider.providerId, record.provider.model] : record.model
  return targets.map((key) =>
    createHash('sha256')
      .update(JSON.stringify([record.id, record.agentId, model, key]))
      .digest('hex'),
  )
}

export function markPause(
  record: SessionRecord,
  account: string | null | undefined,
  at: number,
): void {
  record.limitActivityOwner = limitActivityOwner(account, record.id, at)
}

/** Only the host's activity builder needs the marker. Keep it off public session summaries. */
export function activitySession(summary: SessionSummary, record: SessionRecord): ActivitySession {
  return summary.lastTurn?.reason === 'limit' && record.limitActivityOwner
    ? { ...summary, limitActivityOwner: record.limitActivityOwner }
    : summary
}

/** The window that stopped a turn, as its summary names it. */
export function lastTurnLimit(status: AgentStatus, limit: PlanLimit): LastTurnLimit {
  return {
    window: limit.window,
    label: limit.label,
    account: status.account?.label || status.name,
    resetsAt: limit.resetsAt,
  }
}

export function canUpgradeTurnLimit(last: LastTurn, limit: Pick<PlanLimit, 'resetsAt'>): boolean {
  return (
    last.reason === 'failed' ||
    (last.reason === 'limit' &&
      last.limit?.resetsAt == null &&
      last.continuesAt === undefined &&
      limit.resetsAt !== null)
  )
}

/** 同一限额重置周期允许的时间戳精度差（兼容 `/usage` 分钟级与事件秒级精度差异）。 */
const LIMIT_WINDOW_TOLERANCE_MS = 60_000

/** 判断两个带重置时间的限额窗口签名是否指向同一个限额重置周期。 */
export function sameLimitWindow(
  a: Pick<CancelledLimitWindow, 'window' | 'resetsAt'>,
  b: Pick<CancelledLimitWindow, 'window' | 'resetsAt'>,
): boolean {
  return a.window === b.window && Math.abs(a.resetsAt - b.resetsAt) < LIMIT_WINDOW_TOLERANCE_MS
}

/** 判断两个回合限额信息是否属于同一个限额窗口（两者均无重置时间时按窗口标识匹配）。 */
export function sameTurnLimitWindow(
  a: Pick<LastTurnLimit, 'window' | 'resetsAt'>,
  b: Pick<LastTurnLimit, 'window' | 'resetsAt'>,
): boolean {
  if (a.window !== b.window) return false
  if (a.resetsAt === null && b.resetsAt === null) return true
  if (a.resetsAt === null || b.resetsAt === null) return false
  return Math.abs(a.resetsAt - b.resetsAt) < LIMIT_WINDOW_TOLERANCE_MS
}

/** 从 `lastTurn` 提取可持久化的限额窗口签名（`window` + `resetsAt`）；缺少重置时间时返回 `null`。 */
export function limitWindowOf(turn: LastTurn | undefined): CancelledLimitWindow | null {
  if (turn?.reason !== 'limit' || !turn.limit) return null
  const resetsAt =
    typeof turn.limit.resetsAt === 'number'
      ? turn.limit.resetsAt
      : typeof turn.continuesAt === 'number'
        ? turn.continuesAt
        : null
  if (resetsAt === null) return null
  return { window: turn.limit.window, resetsAt }
}

/** Whether a patch can change the latest plan, which the session's summary carries. */
export function changesPlan(thread: ThreadState, patch: Patch): boolean {
  if (patch.op === 'entry.add') {
    return patch.entry.kind === 'plan' || (patch.entry.kind === 'user' && !patch.entry.steered)
  }
  if (patch.op === 'entry.update') {
    const kind = thread.byId[patch.id]?.kind
    return kind === 'plan' || kind === 'user'
  }
  return patch.op === 'thread.reset' || patch.op === 'thread.truncate'
}
