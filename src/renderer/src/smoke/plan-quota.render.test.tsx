import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatus, PlanLimit } from '@shared/agent-host'
import { usePlanQuota } from '@renderer/features/usage/use-plan-quota'
import { setHostAgents, useAgentsStore } from '@renderer/stores/agents'
import type { UsageViewMode } from '@renderer/stores/usage'
import { seedStores, settle } from './fixtures'

vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  SUBSCRIPTION_ACCOUNTS: true,
}))

const refresh = vi.hoisted(() => vi.fn())
vi.mock('@renderer/lib/host', async (original) => ({
  ...(await original<typeof import('@renderer/lib/host')>()),
  hostAt: (hostId: string | null, method: string, params: unknown) =>
    method === 'agents.refreshLimits' ? refresh(hostId, params) : new Promise(() => {}),
}))

afterEach(() => {
  cleanup()
  refresh.mockReset()
})

function windowAt(usedPercent: number, observedAt: number): PlanLimit {
  return {
    window: 'five_hour',
    label: '5-hour',
    usedPercent,
    observedAt,
    resetsAt: null,
    state: 'ok',
  }
}

it.each([
  { localRead: 'backs off', fresh: false, expected: 42 },
  { localRead: 'gets a new reading', fresh: true, expected: 61 },
])('returns to quota when the local host $localRead', async ({ fresh, expected }) => {
  seedStores()
  const now = Date.now()
  const agent: AgentStatus = {
    ...useAgentsStore.getState().byId.codex!,
    account: { kind: 'account', id: 'shared', email: 'team@example.com', label: 'Pro' },
    subscription: { renews: false },
  }
  const local = { ...agent, limits: [windowAt(20, now - 30_000)], limitsError: 'Proxy unavailable' }
  const remote = { ...agent, limits: [windowAt(42, now)] }
  useAgentsStore.getState().setAll([local])
  setHostAgents('studio', [
    { ...agent, subscription: { renews: false, stopped: { at: now - 90_000 } } },
  ])
  refresh.mockResolvedValueOnce(undefined)
  const { result, rerender } = renderHook((view: UsageViewMode) => usePlanQuota({}, view), {
    initialProps: 'quota' as UsageViewMode,
  })
  await settle()
  const card = () => result.current.cards[0]!.card
  const target = card().accountPlan!.target
  expect(target.hostId).toBe('studio')
  expect(card().limitsError).toBe('Proxy unavailable')

  refresh.mockImplementationOnce(async () => {
    setHostAgents('studio', [remote])
  })
  await act(async () => result.current.retryCard(card().key, target))
  expect(refresh).toHaveBeenLastCalledWith('studio', { agentId: agent.id, force: true })
  expect(card()).toMatchObject({ state: 'ready', rings: [{ percent: 42 }] })

  rerender('usage')
  refresh.mockImplementationOnce(async () => {
    if (fresh) useAgentsStore.getState().setOne({ ...agent, limits: [windowAt(61, now + 10_000)] })
  })
  rerender('quota')
  await settle()
  expect(refresh).toHaveBeenLastCalledWith(null, { agentId: agent.id })
  // A real local read also takes over error reporting from the remote computer.
  if (fresh) act(() => setHostAgents('studio', [{ ...remote, limitsError: 'Remote unavailable' }]))
  expect(card()).toMatchObject({ state: 'ready', rings: [{ percent: expected }] })
  expect(card().limitsError).toBeUndefined()
  expect(card().failureTarget).toBeUndefined()
})
