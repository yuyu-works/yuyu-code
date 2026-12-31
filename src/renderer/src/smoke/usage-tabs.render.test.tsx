import { NO_USAGE, type UsageSummary } from '@shared/usage'
import { dayOf, dayStarts, firstDayOfWeek, rangeOf } from '@renderer/features/usage/model'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import UsagePage from '@renderer/features/usage/usage-page'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { useHostsStore } from '@renderer/stores/hosts'
import {
  followUsageHosts,
  setUsageView,
  useUsageStore,
  type UsagePage as PageData,
} from '@renderer/stores/usage'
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

function reading() {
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
    firstDay: firstDayOfWeek(currentLocale()),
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
  return { filters, page }
}

it('enables export only when every selected computer has answered for the range', async () => {
  seedStores()
  const saved = useUsageStore.getState()
  const { filters, page } = reading()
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

function studio(state: 'online' | 'offline' | 'connecting') {
  const status = useHostsStore.getState().status!
  const host = status.hosts.find((h) => h.id === 'studio')!
  const connection: typeof host.connection =
    state === 'online' ? { state, peer: true as const } : { state }
  useHostsStore.setState({ status: { ...status, hosts: [{ ...host, connection }] } })
}

it.each([null, 'studio'])('blocks export until a fresh reply for %s', (hostFilter) => {
  seedStores()
  const saved = useUsageStore.getState()
  const hosts = useHostsStore.getState()
  const { filters, page } = reading()
  studio('online')
  page.key = hostFilter ?? '*'
  page.byHost.summaries = new Map([['studio', page.summary]])
  useUsageStore.setState({ view: 'usage', filters, hostFilter, page, preview: null })
  const stop = followUsageHosts()
  try {
    const { container } = render(<UsagePage />)
    const disabled = () => container.querySelector<HTMLButtonElement>('.k-u-export')!.disabled
    expect(disabled()).toBe(false)
    for (const state of ['offline', 'connecting', 'online'] as const) {
      act(() => studio(state))
      expect(disabled()).toBe(true)
      const notices = [...container.querySelectorAll('[role="status"]')]
      expect(notices.some((notice) => notice.textContent?.includes('Studio'))).toBe(true)
      expect(container.querySelector('.k-u__wait')).toBeNull()
      if (hostFilter && state !== 'online') expect(useUsageStore.getState().loading).toBe(false)
    }
    act(() => useUsageStore.setState({ page: { ...page, missing: [] }, loading: false }))
    expect(disabled()).toBe(false)
  } finally {
    cleanup()
    stop()
    useHostsStore.setState(hosts, true)
    useUsageStore.setState(saved, true)
  }
})

it.each([null, 0, 71])(
  'keeps the offline notice and source picker for a reading of %s',
  (tokens) => {
    seedStores()
    applyLanguage('zh-CN')
    const saved = useUsageStore.getState()
    const hosts = useHostsStore.getState()
    const { filters, page } = reading()
    studio('online')
    page.key = 'studio'
    page.starts = dayStarts(rangeOf({ kind: '30' }, page.today, null))
    page.summary.first = tokens ? page.today : null
    page.summary.days = tokens ? [{ ...NO_USAGE, day: 29, agentId: 'codex', input: tokens }] : []
    page.byHost.summaries = new Map([['studio', page.summary]])
    useUsageStore.setState({
      view: 'usage',
      filters,
      hostFilter: 'studio',
      page: tokens === null ? null : page,
      preview: null,
      tile: null,
    })
    const stop = followUsageHosts()
    try {
      const { container } = render(<UsagePage />)
      act(() => studio('offline'))
      expect(container.querySelector('.k-u-tile__num > span')?.textContent).toBe(
        String(tokens ?? '—'),
      )
      const notices = [...container.querySelectorAll('[role="status"]')]
      expect(notices.some((notice) => notice.textContent?.includes('Studio'))).toBe(true)
      const scope = i18n.t('usage:page.scope')
      expect(
        container.querySelector(`.k-u__top-end button[aria-label^="${scope}:"]`),
      ).not.toBeNull()
    } finally {
      cleanup()
      stop()
      useHostsStore.setState(hosts, true)
      useUsageStore.setState(saved, true)
    }
  },
)
