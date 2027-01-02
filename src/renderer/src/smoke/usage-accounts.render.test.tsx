import { useRef } from 'react'
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { summarizeQuotaCards } from '@shared/plan-quota'
import { TrendCard } from '@renderer/features/usage/trend'
import { usageTrend } from '@renderer/features/usage/series'
import { NO_USAGE, type DayUsage } from '@shared/usage'
import type { ModelProvider } from '@shared/providers'
import { useAgentsStore } from '@renderer/stores/agents'
import { useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { usageList } from '@renderer/features/usage/yuyu-names'
import { Side } from '@renderer/features/usage/yuyu-summary'
import { Preview } from '@renderer/features/usage/yuyu-dials'
import {
  dayTotals,
  usageTileStats,
  hourBars,
  trend,
  usageCurrencies,
  shownBars,
} from '@renderer/features/usage/model'
import { QuotaToolbar, QuotaView } from '@renderer/features/usage/plan-limits'
import { analyzeCardModel, type PlanQuotaState } from '@renderer/features/usage/use-plan-quota'
import { cardRings, type UsageCard } from '@renderer/features/usage/plan-cards'
import { AccountList } from '@renderer/features/usage/yuyu-list'
import { accountOf, useBoard } from '@renderer/features/usage/yuyu-board'
import { UsageTopCards } from '@renderer/features/usage/yuyu-top-cards'
import { useUsageStore } from '@renderer/stores/usage'
import { i18n } from '@renderer/lib/i18n'
import { useWallets } from '@renderer/features/usage/yuyu-money'
import { Balances, WalletStrip } from '@renderer/features/usage/yuyu-balances'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { seedStores } from './fixtures'

afterEach(() => cleanup())

function account(index: number): UsageCard {
  return {
    key: 'item' + index,
    name: 'Sample ' + index,
    agentId: 'codex',
    harnessId: 'codex',
    hostId: null,
    places: [{ agentId: 'codex', agentName: 'Codex', hostId: null }],
    email: null,
    plan: 'Pro',
    tier: 'Pro',
    rings: [],
    state: 'ready',
    readAt: null,
    resets: null,
    showHostLabel: false,
  }
}
function quotaFor(accounts: UsageCard[]): PlanQuotaState {
  const now = Date.now()
  const cards = accounts.map((card) => analyzeCardModel(card, now))
  return {
    now,
    cards,
    summaryCards: cards,
    sort: 'custom',
    named: true,
    limitsOff: [],
    unreported: [],
    hiddenMergedSources: [],
    externalSections: [],
    summary: summarizeQuotaCards(cards, now),
    readAt: now,
    reading: false,
    refreshAll: vi.fn(),
    retryCard: vi.fn(),
    retryExternalSource: vi.fn(),
    toggleExternalInRing: vi.fn(),
    toggleExternalCollapsed: vi.fn(),
  }
}

function TopCards({ quota }: { quota: PlanQuotaState }) {
  const board = useBoard(quota)
  const wallets = useWallets(quota)
  return (
    <UsageTopCards
      today={quota.now}
      loading={false}
      board={board}
      quota={quota}
      wallets={wallets}
      view="usage"
      panelId="panel"
      usageTabId="stats"
      quotaTabId="quota"
      usageTabRef={useRef(null)}
      quotaTabRef={useRef(null)}
      onSwitch={vi.fn()}
    />
  )
}

it('shows the daily and monthly figures from the usage snapshot and the balance without a plan', () => {
  seedStores()
  const quota = quotaFor([])
  const { container, rerender } = render(<TopCards quota={quota} />)
  const heading = () => container.querySelector('#quota .k-u-tile__head')!.textContent
  expect(heading()).toBe(i18n.t('usage:quota.title'))
  const saved = useUsageStore.getState().tile
  const today = quota.now
  try {
    act(() =>
      useUsageStore.setState({
        tile: {
          ...usageTileStats([], today),
          today,
          key: '',
          scope: 'kettu',
          todayTokens: 27,
          last30Tokens: 39,
        },
      }),
    )
    expect(container.querySelector('#stats .k-u-tile__num')!.textContent).toContain('27')
    expect(container.querySelector('#stats .k-u-tile__foot b')!.textContent).toBe('39')
    expect(container.querySelectorAll('#stats .k-u-spark i')).toHaveLength(30)
    rerender(
      <TopCards
        quota={{
          ...quota,
          walletCards: [
            {
              ...account(1),
              walletName: 'API',
              balances: [{ amount: 8, currency: 'USD', label: 'Credit' }],
            },
          ],
        }}
      />,
    )
    expect(heading()).toBe(i18n.t('usage:limits.balance'))
    expect(container.querySelector('#quota .k-u-tile__num')!.textContent).toContain('8.00')
  } finally {
    act(() => useUsageStore.setState({ tile: saved }))
  }
})

function Money({ quota }: { quota: PlanQuotaState }) {
  const wallets = useWallets(quota)
  return (
    <>
      <TopCards quota={quota} />
      <WalletStrip data={wallets} />
      <Balances data={wallets} quota={quota} />
    </>
  )
}

it.each([
  ['two keys of one service beside another', [100, 80, 5], null, '¥5.00', 1, 0],
  ['a failed reading', [100, 5], 0, '¥5.00', 0, 1],
  ['two keys of one service only', [100, 80], null, '—', 1, 0],
] as const)(
  'says what the balance total leaves out: %s',
  (_, totals, broken, total, separate, failed) => {
    seedStores()
    const saved = useAgentProvidersStore.getState()
    const shared = totals.length === 3 || broken === null
    const providers = totals.map((value, i) => ({
      id: 'p' + i,
      name: 'Service ' + i,
      presetId: shared && i < 2 ? 'demo' : 'other' + i,
      endpoints: {},
      key: { set: true, last4: '000' + i },
      models: [],
      balanceSpec: { reader: 'auto' },
      balance: {
        total: value,
        currency: 'CNY',
        fetchedAt: 1,
        error: i === broken ? 'timeout' : null,
      },
    })) as unknown as ModelProvider[]
    const state = { providers, configs: {}, loaded: true, loading: false }
    useAgentProvidersStore.setState({ byHost: { __local__: state } })
    try {
      const { container } = render(<Money quota={{ ...quotaFor([]), providerHosts: [null] }} />)
      const text = (selector: string) => container.querySelector(selector)?.textContent ?? ''
      expect(text('#quota .k-u-tile__num')).toBe(total)
      // The stylesheet lets the note wrap on a tile marked as a balance.
      expect(container.querySelector('#quota[data-balance]')).not.toBeNull()
      const notes = [
        separate && i18n.t('yuyu:usagePage.separate'),
        failed && i18n.t('yuyu:usagePage.unreadCount', { n: failed }),
      ].filter(Boolean)
      const places = ['#quota .k-u-tile__foot', '.y-stats .y-meta']
      if (total !== '—') places.push('.y-spend small')
      for (const place of places) for (const note of notes) expect(text(place)).toContain(note)
      expect(text('.y-stats .y-meta')).toContain(total)
    } finally {
      cleanup()
      useAgentProvidersStore.setState(saved, true)
    }
  },
)

it('keeps four rings and the same element count as the account list grows', () => {
  seedStores()
  const accounts = Array.from({ length: 1000 }, (_, i): UsageCard => ({
    ...account(i),
    accountPlan: {
      target: { hostId: null, agent: useAgentsStore.getState().byId.codex! },
      attention: (['login', 'stopped', 'soon'] as const)[i % 3]!,
      subscription: { renews: true },
    },
  }))
  const { container, rerender } = render(<TopCards quota={quotaFor(accounts.slice(0, 5))} />)
  const size = () => container.querySelectorAll('#quota *').length
  const initial = size()
  expect(container.querySelector('[data-more]')?.textContent).toBe('+1')
  const quota = quotaFor(accounts)
  rerender(<TopCards quota={quota} />)
  const { result } = renderHook(() => useBoard(quota))
  expect(container.querySelector('#quota .k-u-tile__num span')?.textContent).toBe(
    String(result.current.counts.need),
  )
  expect(
    Array.from(container.querySelectorAll('#quota .k-u-tile__foot b'), (el) => el.textContent),
  ).toEqual(['333', '334', '333'])
  expect(container.querySelectorAll('#quota .k-u-ring__dial:not([data-more])')).toHaveLength(4)
  expect(container.querySelector('[data-more]')?.textContent).toBe('+996')
  expect(size()).toBe(initial)
})

it('counts an exhausted account once even when two windows have reached their limit', () => {
  seedStores()
  const now = Date.now()
  const card = account(0)
  card.rings = cardRings(
    ['seven_day', 'five_hour'].map((window) => ({
      window,
      label: window,
      usedPercent: 100,
      state: 'reached' as const,
      observedAt: now,
      resetsAt: now + 3600000,
    })),
    now,
  )
  const quota = quotaFor([card])
  expect(quota.summary).toMatchObject({ reachedCount: 2 })
  const { container } = render(<TopCards quota={quota} />)
  expect(container.querySelector('#quota .k-u-tile__num span')?.textContent).toBe('1')
})

function View({ quota, mode }: { quota: PlanQuotaState; mode: 'cards' | 'list' }) {
  const root = useRef<HTMLDivElement>(null)
  const board = useBoard(quota)
  return (
    <div ref={root} className="k-u">
      <QuotaView board={{ ...board, mode }} scrollRoot={root} quota={quota} away={false} />
    </div>
  )
}

it.each(['list', 'cards'] as const)('resizes the virtual %s viewport while scrolled', (mode) => {
  seedStores()
  const quota = quotaFor(Array.from({ length: 1000 }, (_, i) => account(i)))
  const { container } = render(<View quota={quota} mode={mode} />)
  const port = container.firstElementChild!
  const panel = container.querySelector<HTMLElement>(
    mode === 'list' ? '.y-table > div' : '.y-cards',
  )!
  const stride = mode === 'list' ? 32 : 190
  const settings = useSettingsStore.getState().settings
  try {
    Object.defineProperty(port, 'clientHeight', { value: 600 })
    panel.getBoundingClientRect = () => new DOMRect(0, -500 * stride, 420, 1000 * stride)
    for (const uiSize of [13, 16]) {
      act(() =>
        useSettingsStore.setState({
          settings: { ...settings, appearance: { ...settings.appearance, uiSize } },
        }),
      )
      if (uiSize === 13) fireEvent.scroll(port)
      const row = Math.floor((500 * 13) / uiSize)
      expect(panel.querySelector('[data-quota-card="item' + row + '"]')).toBeTruthy()
      const first = Number(panel.firstElementChild!.getAttribute('data-quota-card')!.slice(4))
      expect(parseFloat(panel.style.paddingTop)).toBeCloseTo((first * stride * uiSize) / 13)
    }
  } finally {
    act(() => useSettingsStore.setState({ settings }))
  }
})

it('keeps the last quota percentages and retry on failed rows with readings', async () => {
  seedStores()
  const now = Date.now()
  const stale: UsageCard = {
    ...account(0),
    state: 'failed',
    limitsError: 'getaddrinfo ENOTFOUND api.example.com',
    readAt: now,
    rings: cardRings(
      ['five_hour', 'seven_day'].map((window, i) => ({
        window,
        label: window,
        usedPercent: i ? 35 : 62,
        observedAt: now,
        resetsAt: now + 3600000,
        state: 'ok',
      })),
      now,
    ),
  }
  const quota = quotaFor([stale, { ...stale, key: 'empty', readAt: null, rings: [] }])
  const { container } = render(<View quota={quota} mode="list" />)
  const [row, empty] = container.querySelectorAll('.y-row')
  const numbers = row!.querySelectorAll('.y-bar[data-faded] .k-u-qrow__p')
  expect(numbers).toHaveLength(2)
  expect(numbers[0]!.textContent).toMatch(/^(35|65)%$/)
  expect(numbers[1]!.textContent).toMatch(/^(62|38)%$/)
  const reason = row!.querySelector('.y-when')!
  expect(reason.getAttribute('title')).toContain('api.example.com')
  expect(reason.textContent).toBe(reason.getAttribute('title'))
  await act(() => vi.dynamicImportSettled())
  fireEvent.click(row!.querySelector('.k-sub-actions .k-u-qbtn')!)
  expect(quota.retryCard).toHaveBeenCalledOnce()
  expect(empty!.querySelector('.y-bar')).toBeNull()
  expect(empty!.querySelector('.y-reason')?.textContent).toBe(reason.textContent)
})

it('numbers balance accounts by harness and computer before splitting currencies', () => {
  seedStores()
  const quota = quotaFor([])
  const wallet: UsageCard = {
    ...account(1),
    harnessId: 'amp',
    agentId: 'amp',
    walletName: 'Amp',
    name: 'private@example.com',
    email: 'private@example.com',
    balances: [{ amount: 8, currency: 'USD', label: 'Credit' }],
  }
  quota.walletCards = [
    { ...wallet, balances: [...wallet.balances!, { amount: 3, currency: 'CNY', label: 'Cash' }] },
    { ...wallet, key: 'second', agentId: 'amp~second' },
    { ...wallet, key: 'remote', hostId: 'other' },
    { ...account(4), walletName: 'Codex' },
  ]
  const { result } = renderHook(() => useWallets(quota))
  expect(result.current.all.map((w) => w.name)).toEqual(['Amp 1', 'Amp 1', 'Amp 2', 'Amp', 'Codex'])
})

it.each(['list', 'cards'] as const)(
  'retains the dragged %s node beyond the virtual window',
  (mode) => {
    seedStores()
    const quota = quotaFor(Array.from({ length: 1000 }, (_, i) => account(i)))
    function Sortable({ pinned }: { pinned?: number }) {
      const root = useRef<HTMLDivElement>(null)
      const board = useBoard(quota)
      return (
        <div ref={root} className="k-u">
          <AccountList
            board={{ ...board, mode }}
            root={root}
            flat
            items={board.rows}
            now={quota.now}
            pinned={pinned}
            render={(a, index) => <article key={a.id} data-index={index} />}
          />
        </div>
      )
    }
    const { container, rerender } = render(<Sortable />)
    const port = container.firstElementChild!
    const panel = port.querySelector<HTMLElement>(mode === 'list' ? '.y-table > div' : '.y-cards')!
    const source = panel.querySelector('[data-index="0"]')!
    expect(source).toBeTruthy()
    rerender(<Sortable pinned={0} />)
    const stride = mode === 'list' ? 32 : 190
    Object.defineProperty(port, 'clientHeight', { value: 600 })
    panel.getBoundingClientRect = () => new DOMRect(0, -500 * stride, 420, 1000 * stride)
    fireEvent.scroll(port)
    expect(panel.querySelector('[data-index="500"]')).toBeTruthy()
    expect(panel.querySelector('[data-index="0"]')).toBe(source)
    expect(panel.childElementCount).toBeLessThan(50)
    rerender(<Sortable />)
    expect(source.isConnected).toBe(false)
  },
)

it('groups every period by harness, including Google and a single grey remainder', () => {
  const bars = [
    {
      from: 0,
      to: 1,
      total: 36,
      byAgent: {
        codex: 1,
        'codex~work': 2,
        'claude-code': 3,
        gemini: 4,
        antigravity: 5,
        opencode: 6,
        kimi: 7,
        amp: 8,
      },
    },
    { from: 1, to: 2, total: 4, byAgent: { 'codex~work': 4 } },
  ]
  const chart = usageTrend(bars, ['opencode'], false)
  expect(chart.series).toHaveLength(5)
  expect(chart.bars[0]?.byAgent.codex).toBe(3)
  expect(chart.bars[1]?.byAgent.codex).toBe(4)
  expect(chart.color('codex~work')).toBe('var(--series-1)')
  expect(chart.color('claude-code')).toBe('var(--series-2)')
  expect(chart.color('antigravity')).toBe('var(--series-3)')
  expect(chart.color('opencode')).toBe('var(--series-4)')
  expect(chart.color('amp')).toBe('var(--share-rest)')
  const google = chart.series.find((id) => chart.labels?.get(id) === 'Google')!
  const other = chart.series.find((id) => chart.labels?.get(id) === null)!
  expect(chart.bars[0]?.byAgent[google]).toBe(9)
  expect(chart.bars[0]?.byAgent[other]).toBe(15)
  expect(
    shownBars(
      chart.bars,
      chart.series.filter((id) => id !== other),
    ).map((b) => b.total),
  ).toEqual([21, 4])
})

it('keeps an individual account as the legend target when selected', () => {
  const bars = [{ from: 0, to: 1, total: 3, byAgent: { 'codex~work': 3 } }]
  const chart = usageTrend(bars, [], true)
  expect(chart.bars).toBe(bars)
  expect(chart.series).toEqual(['codex~work'])
  expect(chart.labels).toBeNull()
})

it('clears a quota search when hiding account names', () => {
  seedStores()
  const quota = quotaFor(Array.from({ length: 25 }, (_, i) => account(i)))
  const toggleNames = vi.fn()
  function Toolbar() {
    const board = useBoard(quota)
    return (
      <QuotaToolbar
        quota={quota}
        away={false}
        hidden={false}
        board={board}
        toggleNames={toggleNames}
      />
    )
  }
  const { container, getByRole } = render(<Toolbar />)
  const input = getByRole('searchbox') as HTMLInputElement
  fireEvent.change(input, { target: { value: 'sample@example.org' } })
  expect(input.value).toBe('sample@example.org')
  fireEvent.click(container.querySelector('button.k-u-ibtn[aria-pressed]')!)
  expect(toggleNames).toHaveBeenCalledOnce()
  expect(input.value).toBe('')
})

it('clears both filters when switching to 24 cards and keeps them cleared at 25', () => {
  seedStores()
  const many = quotaFor(Array.from({ length: 25 }, (_, i) => account(i)))
  const few = quotaFor(many.cards.slice(1).map((c) => c.card))
  const { result, rerender } = renderHook(useBoard, { initialProps: many })
  act(() => result.current.setMode('cards'))
  expect(result.current.searchable).toBe(true)
  act(() => result.current.update({ query: 'wrong', agent: 'kimi' }))
  expect(result.current.rows).toHaveLength(0)
  rerender(few)
  expect(result.current.searchable).toBe(false)
  expect(result.current.rows).toHaveLength(24)
  act(() => result.current.setMode('list'))
  expect(result.current.searchable).toBe(true)
  act(() => result.current.update({ query: 'wrong', agent: 'kimi' }))
  act(() => result.current.setMode('cards'))
  rerender(many)
  expect(result.current).toMatchObject({ searchable: true, query: '', agent: '' })
  expect(result.current.rows).toHaveLength(25)
})

it('shows the computer name on cards only when accounts span computers', () => {
  seedStores()
  const local = account(1)
  const other = account(2)
  const { container, rerender } = render(<View quota={quotaFor([local, other])} mode="cards" />)
  const caption = () => container.querySelector('.y-plan > small')!.textContent
  expect(caption()).toBe('')
  rerender(
    <View
      quota={quotaFor([
        local,
        { ...other, hostId: 'remote', places: [{ ...other.places[0]!, hostId: 'remote' }] },
      ])}
      mode="cards"
    />,
  )
  expect(caption()).toBeTruthy()
})

it('keeps stale errors in the tooltip with help beside retry, and shows first failures inline', async () => {
  seedStores()
  const now = Date.now()
  const stale: UsageCard = {
    ...account(1),
    state: 'failed',
    limitsError: 'getaddrinfo ENOTFOUND api.example.com',
    readAt: now - 7 * 3600000,
    rings: cardRings(
      [
        {
          window: 'five_hour',
          label: '5h',
          usedPercent: 52,
          observedAt: now,
          resetsAt: now + 3600000,
          state: 'ok',
        },
      ],
      now,
    ),
  }
  const quota = quotaFor([stale, { ...stale, key: 'empty', readAt: null, rings: [] }])
  const { container } = render(<View quota={quota} mode="cards" />)
  await act(() => vi.dynamicImportSettled())
  const cards = container.querySelectorAll('.y-plan')
  expect(cards).toHaveLength(2)
  for (const card of cards) {
    expect(card.getAttribute('aria-label')).toContain('api.example.com')
    expect(card.querySelector('.y-failed')?.getAttribute('title')).toContain('api.example.com')
    fireEvent.click(card.querySelector('.k-sub-actions .k-u-qbtn')!)
  }
  expect(cards[0]!.textContent).not.toContain('api.example.com')
  expect(cards[0]!.querySelector('.y-end .k-u-qfoot__link')).toBeTruthy()
  expect(cards[1]!.textContent?.split('api.example.com')).toHaveLength(2)
  expect(quota.retryCard).toHaveBeenCalledTimes(2)
  expect(cards[0]!.querySelector('.y-dial[data-faded] .k-u-qrow__p')).toBeTruthy()
  expect(cards[1]!.querySelector('.k-u-qrow__p')).toBeNull()
})

it('reuses currency results only for the same daily readings and account selection', () => {
  const row = (agentId: DayUsage['agentId'], currency: string): DayUsage => ({
    ...NO_USAGE,
    day: 0,
    agentId,
    currencies: [{ ...NO_USAGE, currency, cost: 1, input: 2 }],
  })
  const local = [row('codex', 'USD'), row('kimi', 'CNY')]
  const all = usageCurrencies(local, 'all')
  expect(all).toEqual(['USD', 'CNY'])
  expect(usageCurrencies(local, 'all')).toBe(all)
  expect(usageCurrencies(local, 'kimi')).toEqual(['CNY'])
  expect(usageCurrencies(local, ['codex'])).toEqual(['USD'])
  const updated = [row('codex', 'EUR')]
  const remote = [row('codex', 'JPY')]
  expect(usageCurrencies(updated, 'codex')).toEqual(['EUR'])
  expect(usageCurrencies(remote, 'codex')).toEqual(['JPY'])
  expect(usageCurrencies(local, 'all')).toEqual(all)
})

it('keeps miniature totals in step with the chart across ranges, scopes and accounts', () => {
  const start = new Date(2026, 0, 1).getTime()
  const starts = [start, start + 86400000, start + 2 * 86400000]
  const days: DayUsage[] = [
    { ...NO_USAGE, day: 0, agentId: 'codex', input: 20, requests: 7, turns: 3, cost: 2 },
    { ...NO_USAGE, day: 1, agentId: 'codex', input: 6, requests: 2, turns: 1, cost: 1 },
    { ...NO_USAGE, day: 1, agentId: 'kimi', input: 13, requests: 5, turns: 4, cost: 4 },
  ]
  const totals = dayTotals({ days }, starts, 'all')
  const range = { from: start, to: starts[2]! }
  const second = { ...range, from: starts[1]! }
  expect(trend(totals, range, 1).bars.map((b) => b.total)).toEqual([20, 19])
  expect(trend(totals, second, 1).bars[0]?.byAgent).toEqual({ codex: 6, kimi: 13 })
  expect(trend(dayTotals({ days }, starts, 'codex'), second, 1).bars[0]?.total).toBe(6)
  for (const metric of ['tokens', 'requests', 'cost'] as const) {
    for (const scope of ['computer', 'kettu'] as const) {
      const bars = trend(totals, range, 1, metric, scope).bars
      const small = trend(totals, range, 1, metric, scope, 'total').bars
      expect(small).toEqual(bars.map((b) => ({ ...b, byAgent: {} })))
      expect(hourBars(totals, starts, metric, scope, 'total')).toEqual(
        hourBars(totals, starts, metric, scope).map((b) => ({ ...b, byAgent: {} })),
      )
    }
  }
})

it('spaces the Chinese conjunction only between Latin names', () => {
  expect(usageList('zh-CN', ['Codex', 'Kimi Code', 'OpenCode'])).toBe(
    'Codex、Kimi Code 和 OpenCode',
  )
  expect(usageList('zh-CN', ['小明', '小宇'])).toBe('小明和小宇')
  expect(usageList('en', ['Codex', 'Kimi Code'])).toBe('Codex and Kimi Code')
})

it.each(['login', 'stopped'] as const)(
  'gives %s precedence over a future renewal in the preview',
  (attention) => {
    seedStores()
    const now = new Date(2026, 11, 31, 12).getTime()
    const card: UsageCard = {
      ...account(0),
      readAt: now - 7 * 3600000,
      accountPlan: {
        target: { hostId: null, agent: useAgentsStore.getState().byId.codex! },
        attention,
        subscription: {
          renews: true,
          date: { day: '2027-01-09', source: 'user' },
          stopped: attention === 'stopped' ? { at: now - 2 * 86400000 } : undefined,
        },
      },
    }
    const { container } = render(
      <Preview a={accountOf(analyzeCardModel(card, now), now)} now={now} />,
    )
    const footer = container.querySelector('.y-end > span')!.textContent
    expect(footer).toContain(attention === 'login' ? '7' : '29')
    expect(footer).not.toMatch(/renew|续费/i)
  },
)

it('shows six individual resets, then groups exhausted accounts and subscription dates', () => {
  seedStores()
  const now = Date.now()
  const items = Array.from({ length: 25 }, (_, i) => {
    const card = account(i)
    card.rings = cardRings(
      [
        {
          window: 'five_hour',
          label: '5h',
          usedPercent: i ? 25 : 100,
          observedAt: now,
          resetsAt: now + 3600000 + i * 60000,
          state: i ? 'ok' : 'reached',
        },
      ],
      now,
    )
    return accountOf(analyzeCardModel(card, now), now)
  })
  const props = { now, onSlot: vi.fn() }
  const { container, rerender } = render(<Side {...props} stats items={items.slice(0, 16)} />)
  const resets = container.querySelectorAll('.y-times button')
  expect(resets).toHaveLength(6)
  expect(resets[0]!.querySelector('strong')?.textContent).not.toContain('%')
  expect(resets[1]!.querySelector('strong')?.textContent).toContain('%')
  rerender(<Side {...props} stats items={items.slice(0, 17)} />)
  expect(container.querySelector('.y-side header small')?.textContent).toContain('1')
  expect(container.querySelectorAll('.y-slot')).toHaveLength(6)
  rerender(<Side {...props} items={items} />)
  expect(container.querySelectorAll('.y-slot')).toHaveLength(12)
  expect(container.querySelector('.y-slot[data-level="bad"]')).toBeTruthy()
})

it('ranks reset counts identically on both tabs and sums the accounts outside the top three', () => {
  seedStores()
  const now = Date.now()
  const kinds = { kimi: 2, opencode: 1, antigravity: 2, codex: 10, 'claude-code': 13 }
  const items = Object.entries(kinds).flatMap(([key, n]) => {
    const agent = key as keyof typeof kinds
    return Array.from({ length: n }, (_, i) => {
      const card = account(i)
      card.key = agent + i
      card.agentId = agent
      card.harnessId = agent
      card.rings = cardRings(
        [
          {
            window: 'seven_day',
            label: '7d',
            usedPercent: 100,
            observedAt: now,
            resetsAt: now + 5 * 86400000,
            state: 'reached',
          },
        ],
        now,
      )
      return accountOf(analyzeCardModel(card, now), now)
    })
  })
  const { container, rerender } = render(<Side items={items} now={now} onSlot={vi.fn()} />)
  for (const stats of [false, true]) {
    if (stats) rerender(<Side items={[...items].reverse()} stats now={now} onSlot={vi.fn()} />)
    const row = container.querySelectorAll('.y-slot')[5]!
    const counts = row.querySelectorAll('.y-kinds > span')
    expect(Array.from(counts, (el) => el.textContent)).toEqual(['13', '10', '2', '+3'])
    expect(row.getAttribute('title')).toBe(
      'Claude Code 13 · Codex 10 · Google Antigravity 2 · Kimi Code 2 · OpenCode 1',
    )
  }
})

it('moves the daily average sample to the per-day value only above four legend items', () => {
  seedStores()
  const today = new Date(2026, 0, 2).getTime()
  const draw = (five: boolean) => {
    const byAgent = {
      codex: 4,
      'claude-code': 3,
      antigravity: 2,
      kimi: 1,
      ...(five ? { opencode: 1 } : {}),
    }
    const chart = usageTrend(
      [{ from: today - 86400000, to: today, total: five ? 11 : 10, byAgent }],
      [],
      false,
    )
    return (
      <TrendCard
        unit="day"
        chart={chart}
        begun={null}
        zoned={false}
        kind="tokens"
        currency={{ code: 'USD', name: null }}
        hourAverage={null}
        tokensUsed
        today={today}
        firstDay={1}
      />
    )
  }
  const { container, rerender } = render(draw(true))
  expect(container.querySelectorAll('.k-u-legend__item')).toHaveLength(5)
  expect(container.querySelector('.k-u-legend__avg')).toBeNull()
  expect(
    container.querySelector('.k-u-foot span > i.k-u-average-line:first-child + b'),
  ).toBeTruthy()
  rerender(draw(false))
  expect(container.querySelectorAll('.k-u-legend__item')).toHaveLength(4)
  expect(container.querySelector('.k-u-legend__avg i')).toBeTruthy()
  expect(container.querySelector('.k-u-foot .k-u-average-line')).toBeNull()
})
