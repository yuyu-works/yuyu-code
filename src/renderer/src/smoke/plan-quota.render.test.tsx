import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatus, PlanLimit } from '@shared/agent-host'
import { SubscriptionControls } from '@renderer/features/usage/subscription-controls'
import { usePlanQuota } from '@renderer/features/usage/use-plan-quota'
import { SubscriptionEdits } from '@renderer/features/usage/use-subscription-edit'
import { monthDay } from '@renderer/lib/format'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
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

async function activate(button: HTMLElement) {
  // Let the popover process focus before activation replaces the focused button.
  await act(async () => button.focus())
  fireEvent.click(button)
}

async function press(key: string) {
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key })
  })
}

async function openCalendar(locale: 'en' | 'zh-CN', initial?: string) {
  seedStores()
  await applyLanguage(locale)
  const agent: AgentStatus = {
    ...useAgentsStore.getState().byId.codex!,
    account: { kind: 'account', id: 'sample', label: 'Pro', email: 'plan@example.com' },
    subscription: {
      renews: false,
      date: initial ? { day: initial, source: 'user' } : undefined,
    },
  }
  useAgentsStore.getState().setAll([agent])
  const now = new Date(2028, 2, 10, 12).getTime()
  const { container } = render(
    <SubscriptionEdits>
      <SubscriptionControls
        plan={{ target: { agent, hostId: null }, subscription: agent.subscription }}
        name="Sample"
        now={now}
        away={false}
        onSettings={vi.fn()}
      />
    </SubscriptionEdits>,
  )
  const trigger = container.querySelector<HTMLButtonElement>(
    initial ? '.k-sub-date' : '.k-sub-more',
  )!
  const editButton = () =>
    screen.getByRole('button', {
      name: i18n.t(initial ? 'usage:subscription.edit' : 'usage:subscription.fill'),
    })
  await activate(trigger)
  await settle()
  await activate(editButton())
  await settle()
  return { trigger, editButton, now }
}

function expectDay(day: string) {
  const button = document.activeElement
  expect(button?.tagName).toBe('BUTTON')
  expect(button?.hasAttribute('disabled')).toBe(false)
  const cell = button?.closest('[role="gridcell"]')
  expect(cell?.getAttribute('data-day')).toBe(day)
  expect(cell?.hasAttribute('data-outside')).toBe(false)
}

it.each(['en', 'zh-CN'] as const)('moves focus through the plan calendar in %s', async (locale) => {
  const { trigger, editButton } = await openCalendar(locale, '2028-03-01')
  expectDay('2028-03-01')
  await press('ArrowLeft')
  expectDay('2028-02-29')
  await press('ArrowUp')
  expectDay('2028-02-22')
  await press('ArrowDown')
  expectDay('2028-02-29')
  await press('ArrowRight')
  expectDay('2028-03-01')
  await press('ArrowRight')
  expectDay('2028-03-02')
  fireEvent.click(document.activeElement!)
  expectDay('2028-03-02')
  await activate(screen.getByRole('button', { name: i18n.t('usage:subscription.cancel') }))
  expect(document.activeElement).toBe(editButton())
  await activate(editButton())
  expectDay('2028-03-01')
  await press('Escape')
  await settle()
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger)
})

it.each(['en', 'zh-CN'] as const)(
  'focuses today and keeps focus while saving in %s',
  async (locale) => {
    const { trigger, now, editButton } = await openCalendar(locale)
    expectDay('2028-03-10')
    const name = i18n.t('usage:subscription.save', { date: monthDay(now) })
    await activate(screen.getByRole('button', { name }))
    expect(editButton().hasAttribute('disabled')).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    await press('Escape')
    await settle()
    expect(document.activeElement).toBe(trigger)
  },
)
