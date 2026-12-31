import { describe, expect, it } from 'vitest'
import type { LimitBackupAccountCandidate } from './limit-account-fallback'
import type { LastTurn } from './agent-host'
import {
  evaluateSwitchAgentAvailability,
  offersRetryWithAgent,
  resolveRetryOptions,
  showsStoppedSubscription,
} from './limit-reached-notice'

const lastTurn: LastTurn = { reason: 'failed', failureReason: 'subscription_stopped', endedAt: 50 }
const summary = { origin: 'user', agentId: 'claude-code', lastTurn } as const
const agent = { id: summary.agentId, subscription: { renews: false, stopped: { at: 42 } } }
const session = { agentId: agent.id }
const provider = { providerId: 'custom', model: 'sonnet' }
const active = { summary, session, agent, noticeState: 'active' } as const

describe('a stopped subscription on a failed turn', () => {
  it('offers the current user failure a switch without a host switch marker', () => {
    expect(offersRetryWithAgent(summary, 'now', 'now', true)).toBe(true)
    expect(offersRetryWithAgent(summary, 'old', 'now', true)).toBe(false)
    expect(offersRetryWithAgent(summary, 'now', 'now', false)).toBe(false)
    expect(offersRetryWithAgent({ ...summary, origin: 'bot_main' }, 'now', 'now', true)).toBe(false)
    const work = { ...summary, origin: 'bot_work' } as const
    expect(offersRetryWithAgent(work, 'now', 'now', true)).toBe(false)
    const supported = { ...work, canRetryBotWorkWithAgent: true }
    expect(offersRetryWithAgent(supported, 'now', 'now', true)).toBe(true)
    expect(offersRetryWithAgent(supported, 'old', 'now', true)).toBe(false)
  })

  it('only replaces the active failure while its account is still stopped', () => {
    expect(showsStoppedSubscription(active)).toBe(true)
    for (const noticeState of ['recovered', 'dismissed', null] as const) {
      expect(showsStoppedSubscription({ ...active, noticeState })).toBe(false)
    }
    expect(showsStoppedSubscription({ ...active, agent: { id: agent.id } })).toBe(false)
    expect(showsStoppedSubscription({ ...active, agent: undefined })).toBe(false)
    expect(showsStoppedSubscription({ ...active, agent: { ...agent, id: 'codex' } })).toBe(false)
    expect(showsStoppedSubscription({ ...active, summary: { ...summary, lastTurn: null } })).toBe(
      false,
    )
    expect(showsStoppedSubscription({ ...active, session: { agentId: 'codex' } })).toBe(false)
    expect(showsStoppedSubscription({ ...active, pendingSwitch: true })).toBe(false)
    expect(showsStoppedSubscription({ ...active, summary: { ...summary, provider } })).toBe(false)
    expect(showsStoppedSubscription({ ...active, session: { ...session, provider } })).toBe(false)
    expect(
      showsStoppedSubscription({
        ...active,
        session: {
          ...session,
          pendingProvider: { provider, sameProtocol: true },
        },
      }),
    ).toBe(false)
  })

  it('leaves legacy failures, quota stops and other errors alone', () => {
    const other: LastTurn[] = [
      { reason: 'failed', endedAt: 50 },
      { ...lastTurn, reason: 'limit' },
      { ...lastTurn, failureReason: 'rate_limit' },
    ]
    for (const turn of other) {
      expect(showsStoppedSubscription({ ...active, summary: { ...summary, lastTurn: turn } })).toBe(
        false,
      )
    }
  })

  it('suggests a verified same-model backup but only advises renewal when switching is unavailable', () => {
    const backup = {
      id: 'claude-code~other',
      name: 'Other',
      state: 'ready',
      startable: true,
      config: [{ id: 'model', name: 'Model', type: 'select', category: 'model', value: 'sonnet' }],
    } as const
    const resolve = (
      candidates: (LimitBackupAccountCandidate & { startable: boolean })[],
      archived = false,
    ) => {
      const currentAgentId = agent.id
      const availability = evaluateSwitchAgentAvailability({
        origin: 'user',
        status: 'ready',
        currentAgentId,
        candidates,
        archived,
      })
      return resolveRetryOptions(availability, {
        currentAgentId,
        summaryModel: 'sonnet',
        candidates,
        now: 60,
      })
    }
    expect(resolve([backup])).toMatchObject({ canSwitch: true, backup: { agentId: backup.id } })
    expect(resolve([{ ...backup, id: 'codex' }])).toEqual({ canSwitch: true, backup: null })
    expect(resolve([])).toEqual({ canSwitch: false, backup: null })
    expect(resolve([backup], true)).toEqual({ canSwitch: false, backup: null })
  })
})
