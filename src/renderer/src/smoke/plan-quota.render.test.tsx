import { useLayoutEffect } from 'react'
import { useSubscriptionNotices } from '@renderer/stores/subscription-notices'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatus, PlanLimit } from '@shared/agent-host'
import { useSidebarNav } from '@renderer/features/sidebar/sidebar-nav'
import { useUsageTooltipText } from '@renderer/features/sidebar/usage-tooltip'
import { SubscriptionControls } from '@renderer/features/usage/subscription-controls'
import { usePlanQuota } from '@renderer/features/usage/use-plan-quota'
import { SubscriptionEdits } from '@renderer/features/usage/use-subscription-edit'
import { monthDay } from '@renderer/lib/format'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { useHostsStore } from '@renderer/stores/hosts'
import { setHostAgents, useAgentsStore } from '@renderer/stores/agents'
import { useSettingsStore } from '@renderer/stores/settings'
import { setPlanQuotaSort } from '@renderer/stores/plan-order'
import { setUsageHostFilter, type UsageViewMode } from '@renderer/stores/usage'
import { seedStores, settle } from './fixtures'

vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  SUBSCRIPTION_ACCOUNTS: true,
}))
vi.mock('@shared/subscription-expiry', async (original) => ({
  ...(await original<typeof import('@shared/subscription-expiry')>()),
  SUBSCRIPTION_NOTICES: false,
}))

const { refresh, list, save } = vi.hoisted(() => ({
  refresh: vi.fn(),
  list: vi.fn(),
  save: vi.fn(),
}))
vi.mock('@renderer/lib/host', async (original) => ({
  ...(await original<typeof import('@renderer/lib/host')>()),
  hostAt: (hostId: string | null, method: string, params: unknown) => {
    if (method === 'agents.refreshLimits') return refresh(hostId, params)
    if (method === 'agents.list') return list(hostId)
    if (method === 'agents.setSubscription') return save(hostId, params)
    if (method === 'usage.externalQuotas' || method === 'usage.refreshExternalQuotas') {
      return Promise.resolve({ sources: [], cards: [] })
    }
    return new Promise(() => {})
  },
}))

afterEach(() => {
  cleanup()
  refresh.mockReset()
  list.mockReset()
  save.mockReset()
  setUsageHostFilter(null)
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

it('keeps subscription details read-only outside an edit scope', async () => {
  seedStores()
  await applyLanguage('en')
  const agent: AgentStatus = {
    ...useAgentsStore.getState().byId.codex!,
    account: { kind: 'account', id: 'sample', label: 'Pro', email: 'plan@example.com' },
    subscription: { renews: false },
  }
  const settings = vi.fn()
  const { container } = render(
    <SubscriptionControls
      plan={{ target: { agent, hostId: null }, subscription: agent.subscription }}
      name="Sample"
      now={Date.now()}
      away={false}
      onSettings={settings}
    />,
  )
  expect(container.textContent).toContain(i18n.t('usage:subscription.missing'))
  expect(container.textContent).not.toContain(i18n.t('usage:subscription.fill'))
  await activate(container.querySelector<HTMLButtonElement>('.k-sub-more')!)
  await settle()
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByText(i18n.t('usage:subscription.fill'))).toBeNull()
  await activate(screen.getByRole('button', { name: i18n.t('usage:subscription.settings') }))
  expect(settings).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
})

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
  return { trigger, editButton, now, agent }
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
    const { trigger, now, editButton, agent } = await openCalendar(locale)
    const check = Promise.withResolvers<AgentStatus[]>()
    list.mockReturnValue(check.promise)
    expectDay('2028-03-10')
    const name = i18n.t('usage:subscription.save', { date: monthDay(now) })
    await activate(screen.getByRole('button', { name }))
    expect(editButton().hasAttribute('disabled')).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    await press('Escape')
    await settle()
    expect(document.activeElement).toBe(trigger)
    await act(async () => check.resolve([agent]))
  },
)

it.each(['after failure', 'during verification'] as const)(
  'keeps the remote retry when leaving Usage %s',
  async (when) => {
    seedStores()
    await applyLanguage('en')
    const agent: AgentStatus = {
      ...useAgentsStore.getState().byId.codex!,
      account: { kind: 'account', id: when, label: 'Pro', email: 'same@example.com' },
      subscription: { renews: false },
    }
    useAgentsStore.getState().setAll([agent])
    setHostAgents('studio', [agent])
    const check = Promise.withResolvers<AgentStatus[]>()
    list.mockImplementation((id) => (id === 'studio' ? check.promise : [agent]))
    let offline = true
    save.mockImplementation(async (id) => {
      if (id === 'studio' && offline) throw new Error('Offline')
    })

    async function open(owner = agent, hostId: string | null = null) {
      setUsageHostFilter(hostId)
      const page = render(
        <SubscriptionEdits>
          <SubscriptionControls
            plan={{ target: { agent: owner, hostId }, subscription: owner.subscription }}
            name="Sample"
            now={Date.now()}
            away={false}
            onSettings={vi.fn()}
          />
        </SubscriptionEdits>,
      )
      await activate(page.container.querySelector<HTMLButtonElement>('.k-sub-more')!)
      await settle()
      return page
    }

    const page = await open()
    await activate(screen.getByRole('switch'))
    await settle()
    expect(list).toHaveBeenCalledWith('studio')
    expect(save.mock.calls).toEqual([[null, { agentId: agent.id, renews: true }]])
    const row = () => document.querySelector('.k-sub-date')!.textContent
    expect(row()).toContain('Saving…')
    if (when === 'during verification') page.unmount()
    await act(async () => check.resolve([agent]))
    if (when === 'after failure') {
      expect(screen.getByRole('alert').textContent).toContain('Studio')
      page.unmount()
    }

    const back = await open()
    expect(screen.getByRole('alert').textContent).toContain('Studio')
    expect(screen.getByRole('alert').textContent).toContain('Not saved on: Studio.')
    await activate(back.container.querySelector<HTMLButtonElement>('.k-sub-more')!)
    expect(row()).toContain('Not saved on: Studio')
    await activate(back.container.querySelector<HTMLButtonElement>('.k-sub-more')!)
    const retry = () => screen.getByRole('button', { name: i18n.t('usage:error.retry') })
    expect(retry().hasAttribute('disabled')).toBe(false)
    expect(save.mock.calls.map(([id]) => id)).toEqual([null, 'studio'])
    back.unmount()

    const other = { ...agent, account: { ...agent.account!, id: 'other' } }
    useAgentsStore.getState().setAll([other])
    const switched = await open(other)
    expect(screen.queryByRole('alert')).toBeNull()
    switched.unmount()
    useAgentsStore.getState().setAll([agent])
    const remote = await open(agent, 'studio')
    expect(screen.queryByRole('alert')).toBeNull()
    remote.unmount()

    const original = await open()
    if (when === 'after failure') {
      offline = false
      await activate(retry())
      await settle()
      expect(save.mock.calls.map(([id]) => id)).toEqual([null, 'studio', 'studio'])
    } else {
      await activate(screen.getByRole('button', { name: i18n.t('usage:banner.dismiss') }))
      expect(save).toHaveBeenCalledTimes(2)
    }
    expect(screen.queryByRole('alert')).toBeNull()
    expect(row()).not.toContain('Not saved')
    original.unmount()
    await open()
    expect(screen.queryByRole('alert')).toBeNull()
  },
)

it('names a disconnected computer without sending it a request', async () => {
  seedStores()
  await applyLanguage('zh-CN')
  const agent: AgentStatus = {
    ...useAgentsStore.getState().byId.codex!,
    account: { kind: 'account', id: 'pending', label: 'Pro', email: null },
    subscription: { renews: false },
  }
  useAgentsStore.getState().setAll([agent])
  const status = useHostsStore.getState().status!
  const connect = (online: boolean) =>
    useHostsStore.setState({
      status: {
        ...status,
        hosts: status.hosts!.map((host) =>
          host.id === 'build'
            ? {
                ...host,
                name: 'MacBook Air',
                deviceName: 'MacBook Air',
                connection: online ? { state: 'online', peer: true } : { state: 'offline' },
              }
            : host,
        ),
      },
    })
  connect(false)
  setHostAgents('build', [agent])
  list.mockResolvedValue([agent])
  const page = render(
    <SubscriptionEdits>
      <SubscriptionControls
        plan={{ target: { agent, hostId: null }, subscription: agent.subscription }}
        name="Sample"
        now={Date.now()}
        away={false}
        onSettings={vi.fn()}
      />
    </SubscriptionEdits>,
  )
  const toggle = () => activate(page.container.querySelector<HTMLButtonElement>('.k-sub-more')!)
  await toggle()
  await activate(screen.getByRole('switch'))
  await settle()
  expect(list).not.toHaveBeenCalledWith('build')
  expect(screen.getByRole('alert').textContent).toContain(
    '没连上，没存到：MacBook Air。连上以后再重试。',
  )
  expect(
    screen.getByRole('button', { name: i18n.t('usage:error.retry') }).hasAttribute('disabled'),
  ).toBe(true)
  await toggle()
  const row = () => page.container.querySelector('.k-sub-date')!.textContent
  expect(row()).toContain('没存到：MacBook Air')
  act(() => connect(true))
  await toggle()
  const retry = screen.getByRole('button', { name: i18n.t('usage:error.retry') })
  expect(retry.hasAttribute('disabled')).toBe(false)
  expect(save).toHaveBeenCalledTimes(1)
  await activate(retry)
  await settle()
  expect(save.mock.calls.map(([id]) => id)).toEqual([null, 'build'])
  expect(row()).not.toContain('没存到')
})

it('shows the tightest quota only when enabled in the sidebar and Activity bar', async () => {
  seedStores()
  await applyLanguage('en')
  useAgentsStore.getState().setAll([
    {
      ...useAgentsStore.getState().byId.codex!,
      account: { kind: 'account', id: 'quota', label: 'Pro', email: null },
      limits: [windowAt(93, Date.now())],
    },
  ])
  const { settings } = useSettingsStore.getState()
  const setMode = (sidebar: 'limit' | 'off') =>
    useSettingsStore.setState({
      settings: { ...settings, usage: { ...settings.usage, sidebar, limits: 'used' } },
    })
  function UsageSignal() {
    const { nav } = useSidebarNav()
    const tooltip = useUsageTooltipText()
    return <div data-hint={tooltip}>{nav?.find((entry) => entry.id === 'usage')?.end}</div>
  }
  setMode('limit')
  const view = render(<UsageSignal />)
  try {
    await settle()
    const row = view.container.firstElementChild!
    expect(row.textContent).toContain('93%')
    expect(row.getAttribute('data-hint')).toContain('93%')
    act(() => setMode('off'))
    expect(row.textContent).toBe('')
    expect(row.hasAttribute('data-hint')).toBe(false)
  } finally {
    view.unmount()
    useSettingsStore.setState({ settings })
  }
})

it('keeps the sidebar clear when subscription notices are off', async () => {
  seedStores()
  await applyLanguage('en')
  useAgentsStore.getState().setAll([
    {
      ...useAgentsStore.getState().byId.codex!,
      name: 'Codex',
      account: { kind: 'account', id: 'off', label: 'Pro', email: null },
      subscription: { renews: false, stopped: { at: Date.now() } },
    },
  ])
  expect(renderHook(() => useSubscriptionNotices()).result.current).toEqual([])
})

it('formats English days remaining and separates simultaneous save errors', async () => {
  seedStores()
  await applyLanguage('en')
  const agent: AgentStatus = {
    ...useAgentsStore.getState().byId.codex!,
    account: { kind: 'account', id: 'mixed', label: 'Pro', email: null },
    subscription: { renews: false, date: { day: '2028-04-05', source: 'estimated' } },
  }
  useAgentsStore.getState().setAll([agent])
  setHostAgents('studio', [agent])
  setHostAgents('build', [agent])
  list.mockResolvedValue([agent])
  save.mockImplementation(async (id) => {
    if (id === 'studio') throw new Error('Unavailable')
  })
  const page = render(
    <SubscriptionEdits>
      <SubscriptionControls
        plan={{ target: { agent, hostId: null }, subscription: agent.subscription }}
        name="Sample"
        now={new Date(2028, 2, 10, 12).getTime()}
        away={false}
        onSettings={vi.fn()}
      />
    </SubscriptionEdits>,
  )
  expect(page.container.querySelector('.k-sub-date small')?.textContent).toBe('26 days left')
  await activate(page.container.querySelector<HTMLButtonElement>('.k-sub-more')!)
  await activate(screen.getByRole('switch'))
  await settle()
  expect(screen.getByRole('alert').textContent).toContain(
    'Not saved on: Studio. Not connected, so not saved on: Build box.',
  )
})

it('batches quota reads to 8 in flight, skips fresh hidden cards, cancels on unmount, and coalesces updates every 240 ms', async () => {
  vi.useFakeTimers()
  try {
    seedStores()
    useAgentsStore.setState({ hosts: {} })
    setPlanQuotaSort('name')
    const baseNow = Date.now()
    vi.setSystemTime(baseNow)
    const template = useAgentsStore.getState().byId.codex!

    // Create 15 Codex accounts:
    // 0..7: visible (first 8 in quota view), read 2 min ago -> still asked (host cooldown decides).
    // 8..11: hidden and read 2 min ago cleanly -> skipped on mount.
    // 12: hidden with expired window -> queued ahead of unread/stale.
    // 13: hidden with read error -> queued ahead of stale.
    // 14: hidden and stale (10 min ago) -> queued last.
    const accounts: AgentStatus[] = Array.from({ length: 15 }, (_, i) => {
      const id = (i === 0 ? 'codex' : `codex~acct${i}`) as AgentStatus['id']
      const label = `Account ${String(i).padStart(2, '0')}`
      const base: AgentStatus = {
        ...template,
        id,
        name: label,
        account: { kind: 'account', id: `id-${i}`, email: `a${i}@example.com`, label: 'Pro' },
        subscription: { renews: false },
        limitsError: undefined,
        limits: [
          {
            window: 'five_hour',
            label: '5-hour',
            usedPercent: 10 + i,
            observedAt: baseNow - 2 * 60_000,
            resetsAt: baseNow + 3 * 60 * 60_000,
            state: 'ok',
          },
        ],
      }
      if (i === 12) {
        base.limits = [
          {
            window: 'five_hour',
            label: '5-hour',
            usedPercent: 80,
            observedAt: baseNow - 2 * 60_000,
            resetsAt: baseNow - 10_000,
            state: 'ok',
          },
        ]
      } else if (i === 13) {
        base.limitsError = 'Temporary failure'
      } else if (i === 14) {
        base.limits = [
          {
            window: 'five_hour',
            label: '5-hour',
            usedPercent: 25,
            observedAt: baseNow - 10 * 60_000,
            resetsAt: baseNow + 3 * 60 * 60_000,
            state: 'ok',
          },
        ]
      }
      return base
    })
    useAgentsStore.getState().setAll(accounts)

    const inFlight = new Map<string, { resolve: () => void }>()
    const started: string[] = []
    let currentInFlight = 0
    let maxInFlight = 0
    refresh.mockImplementation((_hostId, params: { agentId: string }) => {
      started.push(params.agentId)
      currentInFlight++
      maxInFlight = Math.max(maxInFlight, currentInFlight)
      return new Promise<void>((resolve) => {
        let done = false
        inFlight.set(params.agentId, {
          resolve: () => {
            if (done) return
            done = true
            inFlight.delete(params.agentId)
            currentInFlight--
            resolve()
          },
        })
      })
    })

    let renders = 0
    const { result, unmount } = renderHook(() => {
      renders++
      return usePlanQuota({}, 'quota')
    })

    // First 8 visible cards start immediately; hidden fresh (8..11) are skipped; 12..14 wait in queue.
    expect(started).toHaveLength(8)
    expect(maxInFlight).toBe(8)
    for (const skippedIdx of [8, 9, 10, 11]) {
      expect(started).not.toContain(`codex~acct${skippedIdx}`)
    }

    // First reading arrives via agent.status -> draws immediately!
    const rendersBeforeFirst = renders
    const firstId = started[0]!
    const firstAcct = accounts.find((a) => a.id === firstId)!
    act(() => {
      useAgentsStore.getState().setOne({
        ...firstAcct,
        limits: [windowAt(91, baseNow + 1_000)],
      })
    })
    expect(renders).toBeGreaterThan(rendersBeforeFirst)
    expect(
      result.current.cards.find((c) => c.card.agentId === firstId)?.card.rings[0]?.percent,
    ).toBe(91)

    // Subsequent agent.status + readCard completions within 240 ms coalesce into one render at 240 ms.
    const rendersAfterFirst = renders
    await act(async () => {
      inFlight.get(firstId)!.resolve()
      await Promise.resolve()
    })
    const burstIds = started.slice(1, 4)
    await act(async () => {
      vi.advanceTimersByTime(50)
      for (const [idx, id] of burstIds.entries()) {
        const acct = accounts.find((a) => a.id === id)!
        useAgentsStore.getState().setOne({
          ...acct,
          limits: [windowAt(70 + idx, baseNow + 2_000)],
        })
        inFlight.get(id)!.resolve()
      }
      await Promise.resolve()
    })
    // Still within 240 ms window: burst readings are held back until the window elapses.
    expect(renders).toBe(rendersAfterFirst)

    await act(async () => {
      vi.advanceTimersByTime(190)
      await Promise.resolve()
    })
    expect(renders).toBe(rendersAfterFirst + 1)
    for (const [idx, id] of burstIds.entries()) {
      expect(result.current.cards.find((c) => c.card.agentId === id)?.card.rings[0]?.percent).toBe(
        70 + idx,
      )
    }

    // Draining those slots started the 3 queued hidden cards (12 expired, 13 failed, 14 stale),
    // still skipping the 4 fresh hidden cards (8..11).
    expect(started).toContain('codex~acct12')
    expect(started).toContain('codex~acct13')
    expect(started).toContain('codex~acct14')
    for (const skippedIdx of [8, 9, 10, 11]) {
      expect(started).not.toContain(`codex~acct${skippedIdx}`)
    }
    expect(maxInFlight).toBe(8)

    // Drain remaining initial reads cleanly.
    await act(async () => {
      for (const handle of [...inFlight.values()]) handle.resolve()
      inFlight.clear()
      await Promise.resolve()
      vi.advanceTimersByTime(240)
    })

    // Refresh All queues all 15 accounts with force=true, capped at 8 in flight.
    started.length = 0
    maxInFlight = 0
    act(() => result.current.refreshAll())
    expect(started).toHaveLength(8)
    expect(maxInFlight).toBe(8)

    // Leaving the page stops dispatching the remaining 7 queued cards without failing them.
    unmount()
    await act(async () => {
      for (const handle of [...inFlight.values()]) handle.resolve()
      inFlight.clear()
      await Promise.resolve()
    })
    expect(started).toHaveLength(8)
  } finally {
    setPlanQuotaSort('risk')
    vi.useRealTimers()
  }
})

function makeFreshAccounts(
  template: AgentStatus,
  count: number,
  baseNow: number,
  prefix = 'Account',
): AgentStatus[] {
  return Array.from({ length: count }, (_, i) => {
    const id = (i === 0 ? 'codex' : `codex~acct${i}`) as AgentStatus['id']
    return {
      ...template,
      id,
      name: `${prefix} ${String(i).padStart(2, '0')}`,
      account: {
        kind: 'account',
        id: `${prefix.toLowerCase()}-id-${i}`,
        email: `${prefix.toLowerCase()}-${i}@example.com`,
        label: 'Pro',
      },
      subscription: { renews: false },
      limitsError: undefined,
      limits: [
        {
          window: 'five_hour',
          label: '5-hour',
          usedPercent: 10 + (i % 50),
          observedAt: baseNow - 2 * 60_000,
          resetsAt: baseNow + 3 * 60 * 60_000,
          state: 'ok',
        },
      ],
    }
  })
}

it('never marks skipped fresh cards as reading when a paired host connects above a scrolled viewport', async () => {
  vi.useFakeTimers()
  try {
    seedStores()
    setPlanQuotaSort('name')
    const baseNow = Date.now()
    vi.setSystemTime(baseNow)
    const template = useAgentsStore.getState().byId.codex!

    // Start with studio offline and 15 fresh local accounts.
    useHostsStore.setState((prev) => ({
      status: prev.status
        ? {
            ...prev.status,
            hosts: (prev.status.hosts ?? []).map((h) =>
              h.id === 'studio' ? { ...h, connection: { state: 'offline' as const } } : h,
            ),
          }
        : prev.status,
    }))
    setUsageHostFilter('all')
    useAgentsStore.getState().setAll(makeFreshAccounts(template, 15, baseNow, 'Local'))
    useAgentsStore.setState({ hosts: {} })
    refresh.mockResolvedValue(undefined)

    const { result } = renderHook(() => usePlanQuota({}, 'quota'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(result.current.reading).toBe(false)

    // User scrolls down so only cards 8..14 are visible.
    const bottomKeys = new Set(result.current.cards.slice(8, 15).map((c) => c.key))
    await act(async () => {
      result.current.setVisibleKeys?.(bottomKeys)
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(result.current.reading).toBe(false)

    // Paired host studio connects with a fresh account sorting into the top 8 (above the viewport).
    refresh.mockClear()
    const pairedFresh: AgentStatus = {
      ...template,
      id: 'codex',
      name: 'AAA Paired Fresh',
      account: { kind: 'account', id: 'paired-fresh', email: 'aaa@example.com', label: 'Pro' },
      subscription: { renews: false },
      limitsError: undefined,
      limits: [
        {
          window: 'five_hour',
          label: '5-hour',
          usedPercent: 33,
          observedAt: baseNow - 2 * 60_000,
          resetsAt: baseNow + 3 * 60 * 60_000,
          state: 'ok',
        },
      ],
    }
    await act(async () => {
      setHostAgents('studio', [pairedFresh])
      useHostsStore.setState((prev) => ({
        status: prev.status
          ? {
              ...prev.status,
              hosts: (prev.status.hosts ?? []).map((h) =>
                h.id === 'studio'
                  ? { ...h, connection: { state: 'online' as const, peer: true as const } }
                  : h,
              ),
            }
          : prev.status,
      }))
      await vi.advanceTimersByTimeAsync(300)
    })

    const pairedCard = result.current.cards.find((c) => c.name === 'AAA Paired Fresh')!
    expect(pairedCard).toBeDefined()
    expect(refresh).not.toHaveBeenCalledWith('studio', { agentId: 'codex' })
    expect(pairedCard.state).not.toBe('reading')
    expect(result.current.reading).toBe(false)
  } finally {
    setPlanQuotaSort('risk')
    vi.useRealTimers()
  }
})

it('clears observed visible keys when switching computers so skipped cards never stay stuck reading', async () => {
  vi.useFakeTimers()
  try {
    seedStores()
    setPlanQuotaSort('name')
    const baseNow = Date.now()
    vi.setSystemTime(baseNow)
    const template = useAgentsStore.getState().byId.codex!

    useAgentsStore.getState().setAll(makeFreshAccounts(template, 15, baseNow, 'Local'))
    setHostAgents('studio', makeFreshAccounts(template, 15, baseNow, 'Studio'))
    setUsageHostFilter(null)
    refresh.mockResolvedValue(undefined)

    const { result } = renderHook(() => usePlanQuota({}, 'quota'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    // Scroll down on local host so visibleKeysRef holds local host card keys.
    const localBottom = new Set(result.current.cards.slice(10, 15).map((c) => c.key))
    await act(async () => {
      result.current.setVisibleKeys?.(localBottom)
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(result.current.reading).toBe(false)

    // Switch to studio: stale local visibleKeys must not cause top 8 studio cards to stick in reading.
    refresh.mockClear()
    await act(async () => {
      setUsageHostFilter('studio')
      await vi.advanceTimersByTimeAsync(300)
    })

    expect(refresh).toHaveBeenCalledTimes(8)
    for (const card of result.current.cards) {
      expect(card.state).not.toBe('reading')
    }
    expect(result.current.reading).toBe(false)
  } finally {
    setPlanQuotaSort('risk')
    vi.useRealTimers()
  }
})

it('flushes pending 240 ms buffered updates when refreshAll is triggered instead of dropping them', async () => {
  vi.useFakeTimers()
  try {
    seedStores()
    useAgentsStore.setState({ hosts: {} })
    setPlanQuotaSort('name')
    const baseNow = Date.now()
    vi.setSystemTime(baseNow)
    const template = useAgentsStore.getState().byId.codex!
    const accounts = makeFreshAccounts(template, 6, baseNow, 'Acct')
    useAgentsStore.getState().setAll(accounts)

    const pending = new Map<string, () => void>()
    refresh.mockImplementation(
      (_hostId, params: { agentId: string }) =>
        new Promise<void>((resolve) => {
          pending.set(params.agentId, resolve)
        }),
    )

    const { result } = renderHook(() => usePlanQuota({}, 'quota'))
    expect(pending.size).toBe(6)

    // First reading commits immediately (starts the 240 ms coalescing window).
    await act(async () => {
      useAgentsStore.getState().setOne({
        ...accounts[0]!,
        limits: [windowAt(81, baseNow + 1_000)],
      })
      pending.get(accounts[0]!.id)!()
      await Promise.resolve()
    })
    expect(
      result.current.cards.find((c) => c.card.agentId === accounts[0]!.id)?.card.rings[0]?.percent,
    ).toBe(81)

    // Second reading finishes 50 ms later (buffered inside the 240 ms coalescer).
    await act(async () => {
      vi.advanceTimersByTime(50)
      useAgentsStore.getState().setOne({
        ...accounts[1]!,
        limits: [windowAt(92, baseNow + 2_000)],
      })
      pending.get(accounts[1]!.id)!()
      await Promise.resolve()
    })
    // Still buffered before 240 ms elapses.
    expect(
      result.current.cards.find((c) => c.card.agentId === accounts[1]!.id)?.card.rings[0]?.percent,
    ).not.toBe(92)

    // Clicking Refresh All before the 240 ms window ends must flush acct1 (92%) instead of dropping it.
    await act(async () => {
      result.current.refreshAll()
      await Promise.resolve()
    })
    expect(
      result.current.cards.find((c) => c.card.agentId === accounts[1]!.id)?.card.rings[0]?.percent,
    ).toBe(92)
  } finally {
    setPlanQuotaSort('risk')
    vi.useRealTimers()
  }
})

it('catches agent store updates made between initial render snapshot and subscription mount', async () => {
  seedStores()
  useAgentsStore.setState({ hosts: {} })
  const baseNow = Date.now()
  const template = useAgentsStore.getState().byId.codex!
  const initial: AgentStatus = {
    ...template,
    account: { kind: 'account', id: 'race', email: 'race@example.com', label: 'Pro' },
    subscription: { renews: false },
    limits: [windowAt(20, baseNow - 10_000)],
  }
  useAgentsStore.getState().setAll([initial])
  refresh.mockReturnValue(new Promise(() => {}))

  let mutated = false
  function Probe() {
    const quota = usePlanQuota({}, 'quota')
    useLayoutEffect(() => {
      if (mutated) return
      mutated = true
      useAgentsStore.getState().setOne({
        ...initial,
        limits: [windowAt(88, baseNow)],
      })
    }, [])
    return <div data-pct={quota.cards[0]?.card.rings[0]?.percent ?? -1} />
  }

  const view = render(<Probe />)
  try {
    await settle()
    expect(view.container.firstElementChild?.getAttribute('data-pct')).toBe('88')
  } finally {
    view.unmount()
  }
})

it('reads cards skipped during switch to quota view once they scroll into view', async () => {
  vi.useFakeTimers()
  try {
    seedStores()
    useAgentsStore.setState({ hosts: {} })
    setPlanQuotaSort('name')
    const baseNow = Date.now()
    vi.setSystemTime(baseNow)
    const template = useAgentsStore.getState().byId.codex!
    useAgentsStore.getState().setAll(makeFreshAccounts(template, 15, baseNow, 'Tab'))
    refresh.mockResolvedValue(undefined)

    // Mount on usage summary view (top 5 read, rest skipped initially).
    const { result, rerender } = renderHook((view: UsageViewMode) => usePlanQuota({}, view), {
      initialProps: 'usage' as UsageViewMode,
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    // Reveal cards 5..14 once so skippedInitialRef is emptied, then switch to quota view.
    await act(async () => {
      result.current.setVisibleKeys?.(new Set(result.current.cards.slice(5, 15).map((c) => c.key)))
      await vi.advanceTimersByTimeAsync(300)
    })
    // Now reset observed visible keys to top 8 and switch to quota view: cards 8..14 are skipped on switch!
    await act(async () => {
      result.current.setVisibleKeys?.(new Set(result.current.cards.slice(0, 8).map((c) => c.key)))
    })
    refresh.mockClear()
    rerender('quota')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    const card10 = result.current.cards[10]!
    expect(refresh).not.toHaveBeenCalledWith(null, { agentId: card10.card.agentId })

    // Scrolling card 10 into view must trigger reading it now.
    refresh.mockClear()
    await act(async () => {
      result.current.setVisibleKeys?.(new Set([card10.key]))
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(refresh).toHaveBeenCalledWith(null, { agentId: card10.card.agentId })
  } finally {
    setPlanQuotaSort('risk')
    vi.useRealTimers()
  }
})
