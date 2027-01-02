import { NO_USAGE, type UsageSummary } from '@shared/usage'
import {
  dayOf,
  dayStarts,
  firstDayOfWeek,
  rangeOf,
  usageTileStats,
} from '@renderer/features/usage/model'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { HostParams } from '@shared/agent-host'
import * as host from '@renderer/lib/host'
import UsagePage from '@renderer/features/usage/usage-page'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { useHostsStore } from '@renderer/stores/hosts'
import {
  followUsageHosts,
  loadUsagePage,
  setUsageView,
  usageChanged,
  useUsageStore,
  type UsagePage as PageData,
} from '@renderer/stores/usage'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

it.each(['en', 'zh-CN'] as const)('switches the usage summary cards in %s', async (locale) => {
  seedStores()
  applyLanguage(locale)
  setUsageView('usage')
  const stop = followUsageHosts()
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
    stop()
    guard.restore()
  }
})

it('shows a dash for unavailable usage and zero for an empty day', () => {
  seedStores()
  const saved = useUsageStore.getState()
  const today = dayOf(Date.now())
  const tile = { key: '*', scope: saved.filters.scope, today, ...usageTileStats([], today) }
  try {
    const { container } = render(<UsagePage />)
    const number = () => container.querySelector('.k-u-tiles .k-u-tile__num span')?.textContent
    act(() => useUsageStore.setState({ tile: { ...tile, unavailable: true } }))
    expect(number()).toBe('—')
    expect(container.querySelector('.k-u-tiles .k-u-tile__foot')?.textContent).toBe('')
    act(() => useUsageStore.setState({ tile }))
    expect(number()).toBe('0')
  } finally {
    cleanup()
    useUsageStore.setState(saved, true)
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
  const stop = followUsageHosts()
  try {
    useUsageStore.setState({ view: 'usage', filters, page: null, preview: page })
    const { container, unmount } = render(<UsagePage />)
    const disabled = () => container.querySelector<HTMLButtonElement>('.k-u-export')!.disabled
    expect(disabled()).toBe(true)
    act(() => useUsageStore.setState({ preview: null, page: { ...page, missing: ['studio'] } }))
    expect(disabled()).toBe(true)
    act(() => useUsageStore.setState({ page }))
    expect(disabled()).toBe(false)
    const account = (hostId: string | null) =>
      act(() =>
        useUsageStore.setState({
          accountChip: {
            card: 'A',
            name: 'A',
            tier: null,
            hostId,
            agentId: 'codex',
            places: [{ hostId, agentId: 'codex' }],
          },
        }),
      )
    account('gone')
    expect(disabled()).toBe(true)
    account(null)
    expect(disabled()).toBe(false)
    unmount()
  } finally {
    cleanup()
    stop()
    useUsageStore.setState(saved, true)
  }
})

function studio(state: 'online' | 'offline' | 'connecting' | 'removed') {
  const status = useHostsStore.getState().status!
  const host = status.hosts!.find((h) => h.id === 'studio')!
  const connection: typeof host.connection =
    state === 'online'
      ? { state, peer: true as const }
      : state === 'removed'
        ? { state: 'stopped', reason: state }
        : { state }
  useHostsStore.setState({ status: { ...status, hosts: [{ ...host, connection }] } })
}

it.each(['offline', 'mixed', 'tile', 'both', 'body'])(
  'keeps one warning beside the cards and retries only missing reads (%s)',
  async (scenario) => {
    seedStores()
    applyLanguage('zh-CN')
    const saved = useUsageStore.getState()
    const hosts = useHostsStore.getState()
    studio('online')
    const { filters, page } = reading()
    filters.project = '/work'
    const calls: string[] = []
    const body = Promise.withResolvers<void>()
    let slow = false
    let localBusy = false
    let failTile = scenario === 'tile' || scenario === 'both'
    let failBody = scenario === 'body' || scenario === 'both'
    const original = host.hostAt
    const spy = vi.spyOn(host, 'hostAt').mockImplementation(((id, method, params) => {
      if (method !== 'usage.summary') return original(id, method, params)
      const { project, dayStarts: starts } = params as HostParams<'usage.summary'>
      const tile = !project && starts.length === 31
      calls.push((id ?? 'local') + (tile ? '/tile' : '/body'))
      if ((!id && localBusy && tile) || (id && (tile ? failTile : failBody)))
        return Promise.reject(new Error('busy'))
      const wait = id && !tile && slow
      const input = id ? (scenario === 'offline' || scenario === 'mixed' || wait ? 71 : 89) : 10
      return (wait ? body.promise : Promise.resolve()).then(() => ({
        ...page.summary,
        days: [{ ...page.summary.days[0]!, day: starts.indexOf(page.today), input }],
      }))
    }) as typeof host.hostAt)
    useUsageStore.setState({ ...useUsageStore.getInitialState(), view: 'usage', filters }, true)
    const stop = followUsageHosts()
    try {
      await loadUsagePage()
      const { container } = render(<UsagePage />)
      await settle()
      const number = () => container.querySelector('.k-u-tile__num > span')?.textContent
      const missing = () => container.querySelectorAll('.k-u-missing')
      const warning = () => {
        expect(missing()).toHaveLength(1)
        expect(missing()[0]?.textContent).toContain('Studio')
        return missing()[0]!.querySelector('button')
      }
      if (scenario === 'offline' || scenario === 'mixed') {
        expect(number()).toBe('81')
        act(() => studio('offline'))
        await settle()
        if (scenario === 'mixed') {
          localBusy = true
          await act(async () => {
            usageChanged(null)
            await loadUsagePage()
          })
          await settle()
          expect(useUsageStore.getState().tileMissing).toEqual([null, 'studio'])
          calls.length = 0
          localBusy = false
          fireEvent.click(missing()[0]!.querySelector('button')!)
          await settle()
          expect(calls).toEqual(['local/tile'])
          expect(warning()).toBeNull()
          return
        }
        const tabs = container.querySelectorAll('.k-u-tiles [role="tab"]')
        for (const i of [1, 0, 1]) {
          expect(number()).toBe('81')
          expect(warning()).toBeNull()
          fireEvent.click(tabs[i]!)
          await settle()
        }
        act(() => studio('online'))
        await settle()
        expect(missing()).toHaveLength(0)
        fireEvent.click(tabs[0]!)
        expect(missing()).toHaveLength(0)
        const computer = () =>
          container.querySelector(`button[aria-label^="${i18n.t('usage:page.computer')}"]`)
        expect(computer()).not.toBeNull()
        act(() => studio('removed'))
        await settle()
        expect(number()).toBe('81')
        expect(computer()).not.toBeNull()
        expect(warning()).toBeNull()
        act(() =>
          useUsageStore.setState({
            accountChip: {
              card: 'A',
              name: 'A',
              tier: null,
              hostId: 'studio',
              agentId: 'codex',
              places: [{ hostId: 'studio', agentId: 'codex' }],
            },
          }),
        )
        expect(container.querySelector<HTMLButtonElement>('.k-u-export')!.disabled).toBe(true)
        return
      }
      expect(number()).toBe(failTile ? '10' : '99')
      calls.length = 0
      failTile = false
      failBody = scenario !== 'body'
      const retry = warning()!
      if (scenario === 'body') {
        slow = true
        fireEvent.click(retry)
        fireEvent.click(retry)
        expect(calls).toEqual(['studio/body'])
        act(() => usageChanged('studio'))
        slow = false
        body.resolve()
        await settle()
        expect(calls.filter((c) => c === 'studio/body')).toHaveLength(2)
        expect(number()).toBe('99')
        expect(useUsageStore.getState().page?.byHost.summaries.get('studio')?.days[0]?.input).toBe(
          89,
        )
        expect(missing()).toHaveLength(0)
        return
      }
      expect(retry.disabled).toBe(false)
      act(() => useUsageStore.setState({ loading: true }))
      expect(retry.disabled).toBe(scenario === 'both')
      expect(retry.textContent).toBe(
        i18n.t(scenario === 'both' ? 'usage:limits.readingShort' : 'usage:error.retry'),
      )
      act(() => useUsageStore.setState({ loading: false }))
      fireEvent.click(retry)
      expect(retry.disabled).toBe(true)
      expect(retry.textContent).toBe(i18n.t('usage:limits.readingShort'))
      if (scenario === 'tile') fireEvent.click(retry)
      await settle()
      expect(calls.sort()).toEqual(
        scenario === 'both' ? ['studio/body', 'studio/tile'] : ['studio/' + scenario],
      )
      expect(number()).toBe('99')
      if (scenario === 'both') {
        failBody = false
        calls.length = 0
        fireEvent.click(warning()!)
        await settle()
        expect(calls).toEqual(['studio/body'])
      }
      expect(missing()).toHaveLength(0)
    } finally {
      cleanup()
      stop()
      spy.mockRestore()
      useHostsStore.setState(hosts, true)
      useUsageStore.setState(saved, true)
    }
  },
)

it('shows a dash and offers retry when the filtered page has no tile replies', () => {
  seedStores()
  applyLanguage('zh-CN')
  const saved = useUsageStore.getState()
  const { filters, page } = reading()
  filters.project = '/work'
  try {
    useUsageStore.setState({
      view: 'usage',
      filters,
      page,
      preview: null,
      tile: null,
      tileMissing: [null, 'studio'],
    })
    const { container } = render(<UsagePage />)
    expect(container.querySelector('.k-u-tile__num > span')?.textContent).toBe('—')
    const notice = container.querySelector('.k-u-missing')
    expect(notice?.textContent).toContain('Studio')
    // Opening the page reads the total by itself; the button offers a retry once that is over.
    const label = () => notice?.querySelector('button')?.textContent
    expect(label()).toBe(i18n.t('usage:limits.readingShort'))
    act(() => useUsageStore.setState({ tileReading: [] }))
    expect(label()).toBe(i18n.t('usage:error.retry'))
  } finally {
    cleanup()
    useUsageStore.setState(saved, true)
  }
})

it.each(['missing', 'failed', 'complete'])(
  'shows first use only after a complete empty read of all computers (%s)',
  (result) => {
    seedStores()
    applyLanguage('zh-CN')
    const saved = useUsageStore.getState()
    const hosts = useHostsStore.getState()
    const { filters, page } = reading()
    studio(result === 'missing' ? 'offline' : 'online')
    page.summary.first = null
    page.summary.days = []
    page.summary.agents = []
    if (result === 'missing') page.missing = ['studio']
    else
      page.byHost.summaries = new Map([
        [null, page.summary],
        ['studio', page.summary],
      ])
    try {
      useUsageStore.setState({
        view: 'usage',
        filters,
        hostFilter: null,
        page,
        preview: null,
        tile: null,
        tileMissing: [],
        error: result === 'failed' ? 'read failed' : null,
      })
      const { container } = render(<UsagePage />)
      expect(container.textContent?.includes(i18n.t('usage:empty.title'))).toBe(
        result === 'complete',
      )
      if (result === 'complete') return
      expect(container.textContent?.includes(i18n.t('usage:error.retry'))).toBe(result === 'failed')
      if (result === 'failed') expect(container.textContent).toContain(i18n.t('usage:error.title'))
      else expect(container.querySelector('.k-u-missing')?.textContent).toContain('Studio')
      expect(container.querySelector('.k-u-tile__num > span')?.textContent).toBe('—')
    } finally {
      cleanup()
      useHostsStore.setState(hosts, true)
      useUsageStore.setState(saved, true)
    }
  },
)

it('shows a missing tile computer above a complete local account without blocking export', () => {
  seedStores()
  applyLanguage('zh-CN')
  const saved = useUsageStore.getState()
  const { filters, page } = reading()
  page.missing = ['studio']
  try {
    useUsageStore.setState({
      view: 'usage',
      filters,
      page,
      preview: null,
      tileMissing: ['studio'],
      accountChip: {
        card: 'A',
        name: 'A',
        tier: null,
        hostId: null,
        agentId: 'codex',
        places: [{ hostId: null, agentId: 'codex' }],
      },
    })
    const { container } = render(<UsagePage />)
    expect(container.querySelector<HTMLButtonElement>('.k-u-export')!.disabled).toBe(false)
    expect(container.querySelector('.k-u-missing')?.textContent).toContain('Studio')
    act(() => useUsageStore.setState({ tileMissing: [] }))
    expect(container.querySelector('.k-u-missing')).toBeNull()
  } finally {
    cleanup()
    useUsageStore.setState(saved, true)
  }
})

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
      if (tokens === 71) {
        act(() => useUsageStore.setState({ page: null, preview: null }))
        expect(container.textContent).toContain(i18n.t('shell:windowHost.lastRead'))
        expect(container.textContent).not.toContain(i18n.t('shell:windowHost.nothingRead'))
        expect(container.textContent).toContain(i18n.t('usage:missing.unknown'))
      }
      if (tokens === 0) {
        act(() => studio('connecting'))
        act(() => studio('online'))
        const empty = i18n.t('usage:empty.title')
        expect(container.textContent).not.toContain(empty)
        expect(container.querySelector('.k-u-missing')?.textContent).toContain('Studio')
        act(() => useUsageStore.setState({ loading: false, error: 'busy' }))
        expect(container.textContent).not.toContain(empty)
        expect(container.textContent).toContain(i18n.t('usage:error.title'))
        expect(container.textContent).toContain(i18n.t('usage:error.retry'))
        expect(container.querySelector('.k-u-missing')?.textContent).toContain('Studio')
        expect(
          container.querySelector(`.k-u__top-end button[aria-label^="${scope}:"]`),
        ).not.toBeNull()
        act(() => useUsageStore.setState({ page, tileMissing: [], error: null }))
        expect(container.textContent).toContain(empty)
      }
    } finally {
      cleanup()
      stop()
      useHostsStore.setState(hosts, true)
      useUsageStore.setState(saved, true)
    }
  },
)
