import { describe, expect, it } from 'vitest'
import {
  AT_LIMIT_FALLBACK_WAIT_MS,
  chooseAtLimitWait,
  isQuotaLimitLastTurn,
  resolveAtLimitRule,
} from './at-limit'

describe('resolveAtLimitRule', () => {
  it('uses an agent own rule directly when set', () => {
    const atLimit = { codex: { mode: 'stop' }, 'claude-code': { mode: 'wait' } } as const
    expect(resolveAtLimitRule({ agentId: 'codex', atLimit, continueAfterLimit: true })).toEqual({
      mode: 'stop',
    })
    expect(
      resolveAtLimitRule({ agentId: 'claude-code', atLimit, continueAfterLimit: false }),
    ).toEqual({
      mode: 'wait',
    })
  })

  it('falls back to stop when continueAfterLimit is false, else wait', () => {
    expect(resolveAtLimitRule({ agentId: 'codex', continueAfterLimit: false })).toEqual({
      mode: 'stop',
    })
    expect(resolveAtLimitRule({ agentId: 'codex', continueAfterLimit: true })).toEqual({
      mode: 'wait',
    })
    expect(resolveAtLimitRule({ agentId: 'codex' })).toEqual({ mode: 'wait' })
  })
})

describe('chooseAtLimitWait', () => {
  const NOW = Date.UTC(2026, 11, 27, 10, 0, 0)
  const MIN = 60_000
  const HOUR = 60 * MIN
  const base = { currentAgentId: 'codex', now: NOW, rule: { mode: 'wait' } } as const

  it('uses retryAt when limit reset is absent, else falls back to 30 minutes', () => {
    const fromRetryAt = chooseAtLimitWait({ ...base, currentRetryAt: NOW + 45 * MIN })
    expect(fromRetryAt).toMatchObject({
      agentId: 'codex',
      resetsAt: NOW + 45 * MIN,
      source: 'retry_at',
    })
    expect(chooseAtLimitWait(base)).toMatchObject({
      agentId: 'codex',
      resetsAt: NOW + AT_LIMIT_FALLBACK_WAIT_MS,
      source: 'fallback_30m',
    })
    expect(chooseAtLimitWait({ ...base, plannedAt: NOW + MIN })).toMatchObject({
      resetsAt: NOW + MIN,
      source: 'planned',
    })
  })

  it('waits for the current agent whatever its status and model list say meanwhile', () => {
    const wait = (current: { disabled?: boolean; config?: string[]; state?: string }) =>
      chooseAtLimitWait({ ...base, current, currentLimitResetsAt: NOW + HOUR })?.resetsAt ?? null
    expect(wait({ config: ['gpt-5.4'] })).toBe(NOW + HOUR)
    expect(wait({ state: 'starting' })).toBe(NOW + HOUR)
    expect(wait({ disabled: true })).toBeNull()
  })

  it('returns null for stop unless forceWait is set', () => {
    const stop = { ...base, rule: { mode: 'stop' }, currentLimitResetsAt: NOW + HOUR } as const
    expect(chooseAtLimitWait(stop)).toBeNull()
    expect(chooseAtLimitWait({ ...stop, forceWait: true })).toMatchObject({
      agentId: 'codex',
      resetsAt: NOW + HOUR,
      source: 'limit',
    })
  })
})

describe('isQuotaLimitLastTurn', () => {
  it('matches limit and failed usage_limit, never out_of_credit or auth failures', () => {
    expect(isQuotaLimitLastTurn({ reason: 'limit' })).toBe(true)
    expect(isQuotaLimitLastTurn({ reason: 'failed', failureReason: 'usage_limit' })).toBe(true)
    expect(isQuotaLimitLastTurn({ reason: 'failed', failureReason: 'out_of_credit' })).toBe(false)
    expect(isQuotaLimitLastTurn({ reason: 'failed', failureReason: 'auth_required' })).toBe(false)
    expect(isQuotaLimitLastTurn({ reason: 'end_turn' })).toBe(false)
  })
})
