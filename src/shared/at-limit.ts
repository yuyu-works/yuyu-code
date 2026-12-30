import type { LastTurn } from './agent-host'
import type { AgentId } from './agents'

export const AT_LIMIT_MODES = ['wait', 'stop'] as const
export type AtLimitMode = (typeof AT_LIMIT_MODES)[number]

export interface AtLimitRule {
  mode: AtLimitMode
}

export type AtLimitSettings = Partial<Record<AgentId, AtLimitRule>>

export function isAtLimitMode(value: unknown): value is AtLimitMode {
  return value === 'wait' || value === 'stop'
}

export function isLimitRule(rule: unknown): rule is AtLimitRule {
  return (
    typeof rule === 'object' &&
    rule !== null &&
    Object.keys(rule).length === 1 &&
    'mode' in rule &&
    isAtLimitMode(rule.mode)
  )
}

export function resolveAtLimitRule(input: {
  agentId: AgentId
  atLimit?: AtLimitSettings
  continueAfterLimit?: boolean
}): AtLimitRule {
  return (
    input.atLimit?.[input.agentId] ?? { mode: input.continueAfterLimit === false ? 'stop' : 'wait' }
  )
}

/** Retry interval when a quota-exhausted agent reports neither a limit reset nor a future retryAt. */
export const AT_LIMIT_FALLBACK_WAIT_MS = 30 * 60 * 1000

/** The current session may already have a pending timer, even without a published reset. */
export function chooseAtLimitWait(input: {
  currentAgentId: AgentId
  rule: AtLimitRule
  current?: { disabled?: boolean }
  currentLimitResetsAt?: number | null
  currentRetryAt?: number | null
  plannedAt?: number | null
  forceWait?: boolean
  now: number
}): {
  agentId: AgentId
  resetsAt: number
  source: 'limit' | 'retry_at' | 'planned' | 'fallback_30m'
} | null {
  if (input.current?.disabled || (!input.forceWait && input.rule.mode === 'stop')) return null
  const {
    currentAgentId: agentId,
    currentLimitResetsAt: reset,
    currentRetryAt: retry,
    plannedAt,
    now,
  } = input
  if (reset && reset > now) return { agentId, resetsAt: reset, source: 'limit' }
  if (retry && retry > now) return { agentId, resetsAt: retry, source: 'retry_at' }
  if (plannedAt && plannedAt > now) return { agentId, resetsAt: plannedAt, source: 'planned' }
  return { agentId, resetsAt: now + AT_LIMIT_FALLBACK_WAIT_MS, source: 'fallback_30m' }
}

/** Whether `lastTurn` represents a quota-exhausted stop (never billing, auth, or other errors). */
export function isQuotaLimitLastTurn<T extends Pick<LastTurn, 'reason' | 'failureReason'>>(
  lastTurn: T | null | undefined,
): lastTurn is T {
  if (!lastTurn) return false
  if (lastTurn.reason === 'limit') return true
  return lastTurn.reason === 'failed' && lastTurn.failureReason === 'usage_limit'
}

/** Only the fallback timer has neither a reset nor an explicit retry time. */
export function isProvisionalLimitWait(turn: LastTurn | null | undefined): boolean {
  return (
    isQuotaLimitLastTurn(turn) &&
    typeof turn.continuesAt === 'number' &&
    Number.isFinite(turn.continuesAt) &&
    turn.limit?.resetsAt == null &&
    turn.retryAt == null
  )
}
