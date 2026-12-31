import { useRef } from 'react'
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { summarizeQuotaCards } from '@shared/plan-quota'
import { QuotaView } from '@renderer/features/usage/plan-limits'
import { analyzeCardModel, type PlanQuotaState } from '@renderer/features/usage/use-plan-quota'
import { cardRings, type UsageCard } from '@renderer/features/usage/plan-cards'
import { AccountList } from '@renderer/features/usage/yuyu-list'
import { useBoard } from '@renderer/features/usage/yuyu-board'
import { useWallets } from '@renderer/features/usage/yuyu-money'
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
