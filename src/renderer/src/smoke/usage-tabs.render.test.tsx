import { NO_USAGE, type UsageSummary } from '@shared/usage'
import { dayOf, dayStarts, rangeOf } from '@renderer/features/usage/model'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import UsagePage from '@renderer/features/usage/usage-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { setUsageView, useUsageStore, type UsagePage as PageData } from '@renderer/stores/usage'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

it.each(['en', 'zh-CN'] as const)('switches the usage summary cards in %s', async (locale) => {
  seedStores()
  applyLanguage(locale)
  setUsageView('usage')
  const guard = mountGuard()
  try {
    const { container } = render(<UsagePage />, guard.rootOptions)
    const [stats, quota] = container.querySelectorAll<HTMLButtonElement>('.k-u-tiles [role="tab"]')
    const panel = container.querySelector('[role="tabpanel"]')!
    expect(stats!.getAttribute('aria-controls')).toBe(panel.id)
    expect(quota!.getAttribute('aria-controls')).toBe(panel.id)
    stats!.focus()
    for (const [target, key] of [
      [quota!, 'ArrowRight'],
      [stats!, 'ArrowLeft'],
    ] as const) {
      fireEvent.keyDown(document.activeElement!, { key })
      await settle()
      expect(document.activeElement).toBe(target)
      expect(panel.getAttribute('aria-labelledby')).toBe(target.id)
      expect(target.getAttribute('aria-selected')).toBe('true')
    }
    guard.expectNoCrash('Usage')
  } finally {
    guard.restore()
  }
})

it('enables export only when every selected computer has answered for the range', async () => {
  seedStores()
  const saved = useUsageStore.getState()
  const today = dayOf(Date.now())
  const filters = { ...saved.filters, range: { kind: '7' } as const }
  const range = rangeOf(filters.range, today, today)
  const summary: UsageSummary = {
    agents: ['codex'],
    sources: { codex: 'kettu' },
    first: today,
    pricesAsOf: '2026-01-01',
    days: [{ ...NO_USAGE, day: 6, agentId: 'codex', input: 3, requests: 1 }],
    projects: [],
    models: [],
    clock: [],
  }
  const page: PageData = {
    key: '*',
    filters,
    generation: saved.generations.figures,
    today,
    firstDay: 0,
    starts: dayStarts(range),
    range,
    summary,
    used: { '': ['codex'] },
    hours: null,
    clock: range,
    compare: { kind: 'none' },
    sameTime: null,
    byHost: { summaries: new Map([[null, summary]]), hours: new Map(), sameTime: new Map() },
    missing: [],
    unread: false,
  }
  try {
    useUsageStore.setState({ view: 'usage', filters, page: null, preview: page })
    const { container, unmount } = render(<UsagePage />)
    const disabled = () => container.querySelector<HTMLButtonElement>('.k-u-export')!.disabled
    expect(disabled()).toBe(true)
    act(() => useUsageStore.setState({ preview: null, page: { ...page, missing: ['studio'] } }))
    expect(disabled()).toBe(true)
    act(() => useUsageStore.setState({ page }))
    expect(disabled()).toBe(false)
    unmount()
  } finally {
    cleanup()
    useUsageStore.setState(saved, true)
  }
})
