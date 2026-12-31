import { useRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { QuotaView } from '@renderer/features/usage/plan-limits'
import { analyzeCardModel, type PlanQuotaState } from '@renderer/features/usage/use-plan-quota'
import type { UsageCard } from '@renderer/features/usage/plan-cards'
import { useBoard } from '@renderer/features/usage/yuyu-board'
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
function quotaFor(accounts: UsageCard[]) {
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
  } as PlanQuotaState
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
