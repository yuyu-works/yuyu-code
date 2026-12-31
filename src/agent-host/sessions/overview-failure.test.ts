import { describe, expect, it, vi } from 'vitest'
import { isUnattendedInboxSession } from '../inbox/auto-report'
import { DecisionCards, type DecisionCardsHost } from './decision-cards'
import type { Live, Turn } from './live'

function failure(record: Record<string, unknown>, notifications: boolean, posted = false) {
  const add = vi.fn()
  const live = {
    id: 'session',
    prepared: null,
    record: { id: 'session', agentId: 'codex', ...record },
  } as Live
  const cards = new DecisionCards({
    deps: {
      settings: () => ({ botWorkNotifications: notifications }),
      agents: { name: () => 'Codex' },
      agentInbox: { add, hasTurnItem: () => posted, isUnattendedInboxSession },
    },
    live: new Map([[live.id, live]]),
    showing: () => [],
    titleOf: () => 'Unattended run',
  } as unknown as DecisionCardsHost)
  cards.maybeEmitAutoTurnFailedInbox(live, { turnId: 'turn' } as Turn, {
    title: 'Run failed',
    error: 'failure',
    retryable: true,
  })
  return add
}

describe('unattended failures in Overview and Inbox', () => {
  const work = { origin: 'bot_work', bot: { role: 'work', botId: 'b', requestId: 'request' } }

  it('keeps the Overview notification preference for Bot work failures', () => {
    expect(failure(work, false)).not.toHaveBeenCalled()
    const add = failure(work, true)
    expect(add).toHaveBeenCalledTimes(1)
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ kind: 'failed', unread: true }))
    expect(failure(work, true, true)).not.toHaveBeenCalled()
    expect(failure({ ...work, startedBy: 'parent' }, true)).not.toHaveBeenCalled()
  })

  it('reports each failure once across both policies', () => {
    expect(failure({ origin: 'routine' }, false)).toHaveBeenCalledTimes(1)
    expect(
      failure({ origin: 'task', remoteStartedBy: { hostId: 'peer' } }, false),
    ).toHaveBeenCalledTimes(1)
    expect(failure({ origin: 'bot_main' }, false)).toHaveBeenCalledTimes(1)
    expect(failure({ origin: 'user' }, true)).not.toHaveBeenCalled()
    expect(failure({ origin: 'subagent' }, true)).not.toHaveBeenCalled()
  })
})
