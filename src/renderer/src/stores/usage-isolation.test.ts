// One account's usage must never be shown or exported as another's, and an export's day counts must
// be days: the real store, merge, figures and export over made-up answers from two computers.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UsagePages } from './usage-pages'
import type { HostEvent, HostParams } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import { ONLINE_HOSTS_FILTER, resolveShownHostIds } from '@shared/host-workspaces'
import type { TrayPanelApi } from '@shared/tray'
import type { TokenParts, UsageSummary } from '@shared/usage'
import { setWindowBlurred } from '@renderer/lib/page-visibility'
import { followUserPresence, getViewAttention, setUserPresent } from '@renderer/lib/view-attention'

interface Used {
  at: number
  agentId: AgentId
  tokens: number
}

type Connection = {
  status: { remote: boolean; second?: boolean; stopped?: 'removed' | 'other_account' | 'absent' }
}
const { used, away, extraHosts, hostAt, listeners } = vi.hoisted(() => ({
  extraHosts: [] as string[],
  used: new Map<string | null, Used[]>(),
  away: { remote: false } as Connection['status'],
  listeners: new Set<(state: Connection, previous: Connection) => void>(),
  hostAt: vi.fn(),
}))

vi.mock('@renderer/lib/host', () => ({ errorMessage: String, host: vi.fn(), hostAt }))
vi.mock('@renderer/lib/i18n', () => ({ currentLocale: () => 'en', i18n: { t: String } }))
vi.mock('@renderer/lib/storage', () => ({ readJson: () => 'usage', writeJson: vi.fn() }))
vi.mock('@renderer/lib/plan-readings', () => ({
  limitWays: vi.fn(),
  newestReadings: () => new Map(),
}))
vi.mock('@renderer/lib/format', () => ({ basename: (path: string) => path }))
vi.mock('@renderer/features/artifacts/menu-entries', () => ({ exportWith: vi.fn() }))
vi.mock('./agents', () => ({ agentsOn: vi.fn(), listedAgents: vi.fn(), useAgentsStore: vi.fn() }))
vi.mock('./agent-providers', () => ({
  useAgentProvidersStore: vi.fn(),
  withOfficialDisabledAgents: vi.fn(),
}))
vi.mock('./settings', () => ({ useSettingsStore: { subscribe: () => () => {} } }))
const sidebar = vi.hoisted(() => ({ hostFilter: null as string | null }))
vi.mock('./view', () => ({
  THIS_COMPUTER: 'this',
  useViewStore: { getState: () => sidebar, subscribe: () => () => {} },
}))
vi.mock('./hosts', () => ({
  otherHosts: ({ status: { remote, second, stopped } }: Connection) => [
    ...(stopped === 'absent'
      ? []
      : [
          {
            id: 'remote',
            connection: stopped
              ? { state: 'stopped', reason: stopped }
              : { state: remote ? 'offline' : 'online' },
          },
        ]),
    ...extraHosts.map((id) => ({ id, connection: { state: 'online' } })),
    ...(second === undefined
      ? []
      : [{ id: 'second', connection: { state: second ? 'offline' : 'online' } }]),
  ],
  shownHosts: (hosts: { id: string; connection: { state: string } }[], filter: string | null) =>
    resolveShownHostIds({
      orderedAll: [null, ...hosts.map((h) => h.id)],
      onlineRemoteIds: new Set(
        hosts.filter((h) => h.connection.state === 'online').map((h) => h.id),
      ),
      filter: filter === 'this' ? 'this-computer' : filter,
      workspaces: [],
    }),
  useHostsStore: {
    getState: () => ({ status: away }),
    subscribe: (listener: (state: Connection, previous: Connection) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))

import { formatUsageCsv, formatUsageJson } from '@renderer/features/usage/export'
import { pageOfPlaces, type UsagePlace } from '@renderer/features/usage/merge'
import {
  dayOf,
  dayTotals,
  fromCache,
  figures,
  modelRows,
  type WindowChoice,
} from '@renderer/features/usage/model'
import {
  clearUsageRecord,
  followUsageHosts,
  loadToday,
  loadUsagePage,
  moveUsageAccount,
  openUsageAccount,
  readLimitsThrough,
  retryUsageTile,
  retryUsageBody,
  reimportUsage,
  setUsageFilters,
  syncUsage,
  usageChanged,
  usageDayTurned,
  usagePageShown,
  useUsageStore,
} from './usage'

const HOUR = 3_600_000
const MODEL = 'gpt-test'

const parts = (input: number): TokenParts => ({
  input,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  requests: 1,
  turns: 1,
  cost: null,
  unpricedTokens: input,
  cacheSaved: 0,
})

it('counts cache reads over input including writes, independent of generated tokens', () => {
  expect(
    fromCache({ ...parts(10), cacheRead: 75, cacheWrite: 15, output: 100, reasoning: 50 }).share,
  ).toBe(0.75)
  expect(fromCache({ ...parts(0), output: 40 }).share).toBeNull()
})

function answer(rows: readonly Used[], params: HostParams<'usage.summary'>): UsageSummary {
  const counted = rows.filter((row) => row.at >= params.from && row.at < params.to)
  return {
    days: rows
      .filter((row) => row.at >= params.dayStarts[0]! && row.at < params.dayStarts.at(-1)!)
      .map((row) => ({
        ...parts(row.tokens),
        day: params.dayStarts.findLastIndex((start) => start <= row.at),
        agentId: row.agentId,
      })),
    clock: counted.map((row) => ({
      ...parts(row.tokens),
      hour: new Date(row.at).getHours(),
      agentId: row.agentId,
    })),
    models: counted.map((row) => ({ ...parts(row.tokens), agentId: row.agentId, model: MODEL })),
    projects: counted.map((row) => ({
      ...parts(row.tokens),
      agentId: row.agentId,
      project: '/work',
      scratch: false,
    })),
    sources: {},
    first: rows[0]?.at ?? null,
    agents: [...new Set(counted.map((row) => row.agentId))],
    pricesAsOf: '2026-12-01',
  }
}

/** Opens the account's window from its card, and gives what the page shows and exports for it. */
async function open(places: readonly UsagePlace[], window: WindowChoice) {
  const chip = { card: window.card, name: 'A', tier: null, agentId: 'codex' as AgentId }
  openUsageAccount({ ...chip, hostId: null, places }, window)
  await vi.waitFor(() => {
    expect(useUsageStore.getState().loading).toBe(false)
    expect(useUsageStore.getState().page?.filters.range).toBe(window)
  })
  return shown()
}

function shown() {
  const { page, accountChip, filters } = useUsageStore.getState()
  const own = pageOfPlaces(page!, accountChip!.places)
  const { hours, summary, range } = own
  const input = {
    page: own,
    filters,
    hostLabel: 'Computers',
    labels: { unknownModel: '', noProject: '', agentName: String, hostName: String },
  }
  const json = JSON.parse(formatUsageJson(input)) as {
    missingComputers: string[]
    totals: { tokens: number; days: number; activeDays: number }
    breakdowns: { models: { tokens: number }[]; projects: { tokens: number }[] }
    series: { unit: string; points: { tokens: number }[] }
    timeOfDay: { tokens: number }[]
  }
  return {
    missing: own.missing,
    unread: own.unread,
    tokens: figures(dayTotals(hours!.summary, hours!.starts, filters.agent), range).tokens,
    models: modelRows(summary, filters.agent).map((row) => row.total),
    json,
    csv: formatUsageCsv(input),
  }
}

const windowFrom = (startsAt: number, length = 5 * HOUR): WindowChoice => ({
  kind: 'window',
  card: 'A',
  window: 'five_hour',
  startsAt,
  resetsAt: startsAt + length,
})

const zone = process.env.TZ

function clockAt(timeZone: string, now: string): void {
  process.env.TZ = timeZone
  vi.setSystemTime(new Date(now))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  sidebar.hostFilter = null
  extraHosts.length = 0
  used.clear()
  away.remote = false
  away.stopped = undefined
  away.second = undefined
  useUsageStore.setState(useUsageStore.getInitialState(), true)
  hostAt.mockImplementation(
    (hostId: string | null, _method: string, params: HostParams<'usage.summary'>) =>
      Promise.resolve(answer(used.get(hostId) ?? [], params)),
  )
})

// The page cache outlives the store state. End each host subscription along with its readings.
beforeEach(() => followUsageHosts())

afterEach(() => {
  vi.useRealTimers()
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

describe('usage changes across computers', () => {
  const visibility = (hidden: boolean) => {
    Object.assign(document, { hidden, visibilityState: hidden ? 'hidden' : 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const reads = (method: string) =>
    hostAt.mock.calls.filter((call) => call[1] === method).map((call) => call[0] as string | null)

  beforeEach(async () => {
    vi.useRealTimers()
    vi.useFakeTimers()
    clockAt('UTC', '2026-12-21T12:00:00Z')
    vi.stubGlobal('document', new EventTarget())
    visibility(false)
    hostAt.mockImplementation(
      (id: string | null, method: string, params: HostParams<'usage.summary'>) => {
        if (['usage.sync', 'usage.reimport', 'usage.clearRecord'].includes(method)) {
          return Promise.resolve()
        }
        if (method === 'usage.total') return Promise.resolve({ ...parts(1), total: 1, byAgent: {} })
        return Promise.resolve(answer(used.get(id) ?? [], params))
      },
    )
    useUsageStore.setState((s) => ({ filters: { ...s.filters, range: { kind: '7' } } }))
    usagePageShown(true)
    await loadToday()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.filters.range.kind).toBe('7')
    hostAt.mockClear()
  })

  afterEach(() => {
    usagePageShown(false)
    setWindowBlurred(false)
    setUserPresent(true)
    vi.unstubAllGlobals()
  })

  async function firstScan(): Promise<void> {
    await vi.advanceTimersByTimeAsync(2_000)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])
    hostAt.mockClear()
  }

  it('marks a tile unavailable only while none of its computers can read usage', async () => {
    let localReady = false
    hostAt.mockImplementation(
      (hostId: string | null, _method: string, params: HostParams<'usage.summary'>) => {
        const empty = answer([], params)
        return Promise.resolve(
          hostId === null && localReady ? empty : { ...empty, unavailable: true },
        )
      },
    )
    await loadUsagePage()
    expect(useUsageStore.getState().tile?.unavailable).toBe(true)
    localReady = true
    await loadUsagePage()
    const tile = useUsageStore.getState().tile
    expect(tile?.unavailable).toBeUndefined()
    expect(tile?.todayTokens).toBe(0)
  })

  it('combines today, its hours and yesterday on each legacy host with one summary', async () => {
    const today = dayOf(Date.now())
    used.set(null, [
      { at: today - 23 * HOUR, agentId: 'codex', tokens: 7 },
      { at: today - HOUR, agentId: 'codex', tokens: 9 },
      { at: today + HOUR, agentId: 'codex', tokens: 11 },
      { at: today + 3 * HOUR, agentId: 'codex', tokens: 13 },
    ])
    setUsageFilters({ range: { kind: '1' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
    const { summary, hours, sameTime } = useUsageStore.getState().page!
    expect(summary.days.map((row) => row.input)).toEqual([16, 24])
    expect(hours?.summary.days.map(({ day, input }) => [day, input])).toEqual([
      [1, 11],
      [3, 13],
    ])
    expect(sameTime?.days.map((row) => row.input)).toEqual([7])
  })

  it('coalesces pending range clicks and restores a matching page before checking it', async () => {
    const seven = useUsageStore.getState().page!
    setUsageFilters({ range: { kind: '1' } })
    setUsageFilters({ range: { kind: '90' } })
    setUsageFilters({ range: { kind: '30' } })
    expect(useUsageStore.getState().filters.range.kind).toBe('30')
    expect(useUsageStore.getState().page).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
    const range = { kind: '7' } as const
    setUsageFilters({ range })
    const restored = useUsageStore.getState().page!
    expect(restored.filters.range).toBe(range)
    expect(restored.summary).toBe(seven.summary)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page).toBe(restored)
    expect(reads('usage.summary')).toEqual([null, 'remote', null, 'remote'])
  })

  it('uses known days immediately without showing a different range’s breakdowns', async () => {
    used.set(null, [
      { at: Date.now() - 20 * 24 * HOUR, agentId: 'codex', tokens: 29 },
      { at: Date.now(), agentId: 'codex', tokens: 11 },
    ])
    await loadUsagePage()
    setUsageFilters({ range: { kind: '30' } })
    const { preview } = useUsageStore.getState()
    expect(preview?.range.from).toBe(dayOf(Date.now()) - 29 * 24 * HOUR)
    expect(preview?.summary.days.map((d) => d.input)).toEqual([29, 11])
    expect(preview?.summary).toMatchObject({ projects: [], models: [], clock: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().preview).toBeNull()
    expect(useUsageStore.getState().page?.summary.days).toEqual(preview?.summary.days)
    setUsageFilters({ range: { kind: '90' }, model: 'another' })
    expect(useUsageStore.getState()).toMatchObject({ preview: null, page: null })
    await vi.advanceTimersByTimeAsync(0)
  })

  it('prefers newer daily figures over a visited range after a host write', async () => {
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    hostAt.mockClear()
    await firstScan()
    setUsageFilters({ range: { kind: '7' } })
    expect(useUsageStore.getState().page).toBeNull()
    expect(useUsageStore.getState().preview?.summary.days[0]?.input).toBe(71)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(71)
  })

  it('does not put a partial tile back over a restored full range', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    await loadUsagePage()
    hostAt.mockResolvedValueOnce(answer([], { dayStarts: [], from: 0, to: 1, scope: 'computer' }))
    hostAt.mockRejectedValueOnce(new Error('remote busy'))
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.missing).toEqual(['remote'])
    setUsageFilters({ range: { kind: '7' } })
    expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
  })

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'retries missing tile answers after filtering (all failed: %s, cached: %s)',
    async (all, cached) => {
      used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
      used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
      const answerNow = hostAt.getMockImplementation()!
      let fail = true
      hostAt.mockImplementation((...args) => {
        if (
          args[1] === 'usage.summary' &&
          args[2].dayStarts.length === 31 &&
          !args[2].project &&
          !args[2].model &&
          fail &&
          (all || args[0] === 'remote')
        ) {
          return Promise.reject(new Error('summary busy'))
        }
        return answerNow(...args)
      })
      if (cached) {
        // A change on the other source makes this reading due for confirmation.
        setUsageFilters({ scope: 'kettu' })
        await vi.advanceTimersByTimeAsync(0)
        expect(useUsageStore.getState().tile?.todayTokens).toBe(81)
        setUsageFilters({ scope: 'computer' })
        await vi.advanceTimersByTimeAsync(0)
        usageChanged('remote')
        if (all) usageChanged(null)
        await vi.advanceTimersByTimeAsync(0)
      }
      setUsageFilters({ scope: 'kettu', project: '/work' })
      await vi.advanceTimersByTimeAsync(0)
      const state = useUsageStore.getState()
      expect(state.page?.missing).toEqual([])
      expect(state.tile?.todayTokens).toBe(cached ? 81 : all ? undefined : 10)
      expect(state.tileMissing).toEqual(all ? [null, 'remote'] : ['remote'])
      used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 83 }])
      hostAt.mockClear()
      fail = false
      if (all) await loadUsagePage()
      else setUsageFilters({ project: null, model: MODEL })
      await vi.advanceTimersByTimeAsync(0)
      const retries = hostAt.mock.calls.filter(
        ([, method, params]) =>
          method === 'usage.summary' &&
          params.dayStarts.length === 31 &&
          !params.project &&
          !params.model,
      )
      expect(retries.map(([id]) => id)).toEqual(all ? [null, 'remote'] : ['remote'])
      expect(useUsageStore.getState().tile?.todayTokens).toBe(93)
      expect(useUsageStore.getState().tileMissing).toEqual([])
    },
  )

  it('keeps the pending tile refresh under the new range', async () => {
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    const gate = Promise.withResolvers<void>()
    const answerNow = hostAt.getMockImplementation()!
    let blocked = false
    hostAt.mockImplementation((...args) => {
      if (args[1] === 'usage.summary' && !args[2].project && !blocked) {
        blocked = true
        return gate.promise.then(() => answerNow(...args))
      }
      return answerNow(...args)
    })
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(blocked).toBe(true)
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
  })

  it('loads the newly selected host after a hidden read is superseded', async () => {
    const gate = Promise.withResolvers<void>()
    const answerNow = hostAt.getMockImplementation()!
    hostAt.mockImplementationOnce((...args) => gate.promise.then(() => answerNow(...args)))
    usagePageShown(false)
    usageChanged(null)
    usagePageShown(true)
    usagePageShown(false)
    useUsageStore.setState({ hostFilter: 'remote' })
    usagePageShown(true)
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({ loading: false, page: { key: 'remote' } })
  })

  it('recomputes all time when the earliest host drops out on the second read', async () => {
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 2 }])
    used.set('remote', [{ at: Date.now() - 500 * 24 * HOUR, agentId: 'codex', tokens: 3 }])
    const answerNow = hostAt.getMockImplementation()!
    let calls = 0
    hostAt.mockImplementation((...args) => {
      if (args[0] === 'remote' && ++calls === 2) return Promise.reject(new Error('busy'))
      return answerNow(...args)
    })
    setUsageFilters({ range: { kind: 'all' } })
    expect(useUsageStore.getState().preview).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    const page = useUsageStore.getState().page!
    expect(page.missing).toEqual(['remote'])
    expect(page.range.from).toBe(dayOf(Date.now()))
    expect(page.hours?.unit).toBe('hour')
  })

  it('dispatches only the last pending click after an outstanding read', async () => {
    const gate = Promise.withResolvers<void>()
    const answerNow = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) => gate.promise.then(() => answerNow(...args)))
    for (const kind of ['1', '30', '7', '90'] as const) {
      setUsageFilters({ range: { kind } })
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(reads('usage.summary')).toEqual([null, 'remote'])
    expect(useUsageStore.getState().filters.range.kind).toBe('90')
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote', null, 'remote'])
    expect(useUsageStore.getState().page?.filters.range.kind).toBe('90')
  })

  it('does not repeatedly prefetch ranges behind stale project pages', async () => {
    for (let i = 0; i < 7; i++) {
      setUsageFilters({ project: '/work/' + i })
      await vi.advanceTimersByTimeAsync(0)
    }
    usagePageShown(false)
    usageChanged(null)
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 0))
    vi.stubGlobal('cancelIdleCallback', clearTimeout)
    setUsageFilters({ project: null })
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(2_000)
    for (let visit = 0; visit < 2; visit++) {
      hostAt.mockClear()
      usagePageShown(false)
      usagePageShown(true)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(reads('usage.summary')).toEqual([])
    }
  })

  it('skips idle reads when visited ranges and offline answers fill the cache', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    await loadUsagePage()
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    useUsageStore.setState({ hostFilter: 'this' })
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 6; i++) {
      setUsageFilters({ project: '/work/' + i })
      await vi.advanceTimersByTimeAsync(0)
    }
    setUsageFilters({ project: null })
    await vi.advanceTimersByTimeAsync(0)
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 0))
    vi.stubGlobal('cancelIdleCallback', clearTimeout)
    hostAt.mockClear()
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(reads('usage.summary')).toEqual([])
    useUsageStore.setState({ hostFilter: 'remote' })
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(71)
  })

  it('primes a common range on idle without replacing the visible selection', async () => {
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 0))
    vi.stubGlobal('cancelIdleCallback', clearTimeout)
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(401)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
    expect(useUsageStore.getState().page?.filters.range.kind).toBe('7')
    setUsageFilters({ range: { kind: '1' } })
    expect(useUsageStore.getState().page?.filters.range.kind).toBe('1')
    await vi.advanceTimersByTimeAsync(0)
  })

  it('removes old snapshots when a record is replaced or its prices change', async () => {
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    await clearUsageRecord('remote')
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ range: { kind: '7' } })
    expect(useUsageStore.getState().page).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    const answerNow = hostAt.getMockImplementation()!
    hostAt.mockImplementation(async (...args) => ({
      ...(await answerNow(...args)),
      pricesAsOf: '2026-12-21',
    }))
    await loadUsagePage()
    setUsageFilters({ range: { kind: '30' } })
    expect(useUsageStore.getState().page).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
  })

  it('drops the previous day synchronously on returning to the page', async () => {
    usagePageShown(false)
    clockAt('UTC', '2026-12-22T00:01:00Z')
    usagePageShown(true)
    expect(useUsageStore.getState()).toMatchObject({ page: null, preview: null, tile: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.today).toBe(dayOf(Date.now()))
  })

  it('uses a stale full read only for individual hosts, even for an unchanged page', () => {
    const page = useUsageStore.getState().page!
    const { filters } = useUsageStore.getState()
    const cache = new UsagePages()
    cache.put('both', page)
    cache.put('both', page, 'stale')
    expect(cache.get('both', filters, page.generation)).toBeNull()
    expect(cache.lastFor('remote', filters, page.today, page.firstDay, null)).toBe(page)
  })

  it('bounds retained pages by count and size, preferring visited ranges over idle reads', () => {
    const { page, filters } = useUsageStore.getState()
    const cache = new UsagePages()
    for (let i = 0; i < 8; i++) cache.put(String(i), page!)
    cache.put('idle', page!, 'idle')
    expect(cache.has('idle')).toBe(false)
    cache.put('new', page!)
    expect(cache.has('0')).toBe(false)
    expect(cache.get('1', filters, 10)?.generation).toBe(10)
    cache.put('oversize', {
      ...page!,
      summary: {
        ...page!.summary,
        projects: [
          { ...parts(1), agentId: 'codex', project: 'x'.repeat(3_000_000), scratch: false },
        ],
      },
    })
    expect(cache.has('oversize')).toBe(false)
  })

  it('retains a complete snapshot when only an unselected computer clears its record', async () => {
    useUsageStore.setState({ hostFilter: 'remote' })
    await loadUsagePage()
    const { page } = useUsageStore.getState()
    await clearUsageRecord(null)
    setUsageFilters({ range: { kind: '30' } })
    setUsageFilters({ range: { kind: '7' } })
    expect(useUsageStore.getState().page?.summary).toBe(page?.summary)
    await vi.advanceTimersByTimeAsync(0)
  })

  it('never restores yesterday or a different project under the newly selected days', async () => {
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ range: { kind: '7' }, project: '/work' })
    expect(useUsageStore.getState().page).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    clockAt('UTC', '2026-12-22T00:01:00Z')
    setUsageFilters({ range: { kind: '7' }, project: null })
    expect(useUsageStore.getState().page).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.today).toBe(dayOf(Date.now()))
  })

  it('keeps the missing computer visible in a daily preview until it reconnects', async () => {
    away.remote = true
    await loadUsagePage()
    setUsageFilters({ range: { kind: '30' } })
    expect(useUsageStore.getState().preview?.missing).toEqual(['remote'])
    await vi.advanceTimersByTimeAsync(0)
    away.remote = false
    away.stopped = undefined
    setUsageFilters({ range: { kind: '90' } })
    expect(useUsageStore.getState().preview).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.missing).toEqual([])
  })

  it('asks once for all time when the first known day is older than the heatmap', async () => {
    const first = dayOf(Date.now()) - 500 * 24 * HOUR
    used.set(null, [{ at: first, agentId: 'codex', tokens: 41 }])
    await loadUsagePage()
    hostAt.mockClear()
    setUsageFilters({ range: { kind: 'all' } })
    expect(useUsageStore.getState().preview).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
    expect(useUsageStore.getState().page?.range.from).toBe(first)
  })

  it('does not apply a late reply from a computer that went away during the read', async () => {
    const gate = Promise.withResolvers<void>()
    const answerNow = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) => gate.promise.then(() => answerNow(...args)))
    setUsageFilters({ range: { kind: '90' } })
    await vi.advanceTimersByTimeAsync(0)
    away.remote = true
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    const page = useUsageStore.getState().page!
    expect(page.missing).toEqual(['remote'])
    expect([...page.byHost.summaries.keys()]).toEqual([null])
  })

  it('shows the first scan immediately and spaces later changes from each automatic read', async () => {
    await firstScan()
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(9_999)
    usageChanged('remote')
    expect(hostAt).not.toHaveBeenCalled()
    const gate = Promise.withResolvers<void>()
    const answerNow = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) => gate.promise.then(() => answerNow(...args)))
    await vi.advanceTimersByTimeAsync(1)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(20_000)
    gate.resolve()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(hostAt).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads('usage.summary')).toEqual(['remote', 'remote'])
    expect(reads('usage.total')).toEqual(['remote', 'remote'])
  })

  it('keeps pending changes while hidden and catches up once on return', async () => {
    visibility(true)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(30_000)
    usageChanged('remote')
    usageChanged('remote')
    expect(hostAt).not.toHaveBeenCalled()
    visibility(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])
  })

  it('reads new filters and manual refreshes immediately, consuming earlier changes', async () => {
    await firstScan()
    usageChanged('remote')
    setUsageFilters({ range: { kind: '30' } })
    await loadToday()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
    expect(useUsageStore.getState().page?.filters.range.kind).toBe('30')
    expect(reads('usage.total')).toEqual([null, 'remote'])
    hostAt.mockClear()
    await firstScan()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(hostAt).not.toHaveBeenCalled()
  })

  it('shows a manual sync without waiting out the automatic interval', async () => {
    await firstScan()
    usageChanged('remote')
    await syncUsage('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])
    hostAt.mockClear()
    await firstScan()
    await syncUsage('remote')
    await firstScan()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(hostAt).not.toHaveBeenCalled()
  })

  it.each(['usage.reimport', 'usage.clearRecord'])(
    'shows the remote figures immediately after %s from settings',
    async (method) => {
      await firstScan()
      usageChanged('remote')
      if (method === 'usage.reimport') await reimportUsage('codex', 'remote')
      else await clearUsageRecord('remote')
      await vi.advanceTimersByTimeAsync(0)
      expect(reads('usage.total')).toEqual(['remote'])
      expect(reads('usage.summary')).toEqual(['remote'])
      expect(reads(method)).toEqual(['remote'])
      hostAt.mockClear()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(hostAt).not.toHaveBeenCalled()
    },
  )

  function setOffline(
    status: boolean,
    second = away.second,
    stopped?: Connection['status']['stopped'],
  ): void {
    const previous = { status: { ...away } }
    away.stopped = stopped
    away.remote = status
    away.second = second
    for (const listener of listeners) listener({ status: { ...away } }, previous)
  }

  function record(host: string | null, tokens: number) {
    used.set(host, tokens ? [{ at: Date.now(), agentId: 'codex', tokens }] : [])
  }

  const isTile = (params: HostParams<'usage.summary'>) =>
    params.dayStarts.length === 31 && !params.project && !params.model

  function summaries() {
    return hostAt.mock.calls.filter(([, method]) => method === 'usage.summary')
  }

  it.each([
    [true, null],
    [false, null],
    [true, '/work'],
    [false, '/work'],
  ] as const)('keeps routine changes quiet (single: %s, project: %s)', async (single, project) => {
    record(null, 10)
    record('remote', 70)
    if (single) useUsageStore.setState({ hostFilter: 'remote' })
    await loadUsagePage()
    if (project) setUsageFilters({ project })
    await vi.advanceTimersByTimeAsync(0)
    const warnings: (string | null)[] = []
    const off = useUsageStore.subscribe((s) => warnings.push(...s.tileMissing))
    const total = (tokens: number) => {
      expect(useUsageStore.getState().tile?.todayTokens).toBe(tokens + (single ? 0 : 10))
    }
    hostAt.mockClear()
    try {
      total(70)
      for (let i = 1; i <= 5; i++) {
        record('remote', 70 + i)
        usageChanged('remote')
        await vi.advanceTimersByTimeAsync(1800)
        total(71)
      }
      await vi.advanceTimersByTimeAsync(1000)
      total(75)
      expect(reads('usage.summary')).toEqual(Array(project ? 4 : 2).fill('remote'))
      expect(warnings).toEqual([])
    } finally {
      off()
    }
  })

  it('names a changed computer only after failure and until its own success', async () => {
    record('remote', 71)
    await loadUsagePage()
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    const gate = Promise.withResolvers<void>()
    const normal = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) =>
      args[1] === 'usage.summary' && isTile(args[2]) ? gate.promise : normal(...args),
    )
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tileMissing).toEqual([])
    gate.reject(new Error('busy'))
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tileMissing).toEqual(['remote'])
    hostAt.mockImplementation(normal)
    record('remote', 89)
    usageChanged('remote')
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(9999)
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 71 },
      tileMissing: ['remote'],
    })
    await vi.advanceTimersByTimeAsync(1)
    expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 89 }, tileMissing: [] })
  })

  it('waits quietly for the first answer on opening and switching sources', async () => {
    usagePageShown(false)
    const stop = followUsageHosts()
    useUsageStore.setState({ ...useUsageStore.getInitialState(), hostFilter: 'remote' }, true)
    record('remote', 71)
    for (const scope of ['computer', 'kettu'] as const) {
      if (scope === 'computer') usagePageShown(true)
      else setUsageFilters({ scope })
      expect(useUsageStore.getState()).toMatchObject({ loading: true, tile: null, tileMissing: [] })
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
    }
    stop()
  })

  function firstSourceRead(remote: number | 'offline' | 'failure', project: string | null) {
    record(null, 10)
    record('remote', 71)
    const normal = hostAt.getMockImplementation()!
    hostAt.mockImplementation(async (...args) => {
      if (args[1] === 'usage.summary' && (!project || isTile(args[2]))) {
        const delay = args[0] ? remote : remote === 'failure' ? 600 : 200
        await new Promise((resolve) => setTimeout(resolve, typeof delay === 'number' ? delay : 300))
        if (delay === 'failure') throw new Error('busy')
      }
      return normal(...args)
    })
    setUsageFilters({ scope: 'kettu', project })
  }

  const waitingForTile = () =>
    expect(useUsageStore.getState()).toMatchObject({ tile: null, tileMissing: [] })
  const partialTile = () =>
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 10 },
      tileMissing: ['remote'],
    })

  it.each([null, '/work'])('shows both first answers together (project: %s)', async (project) => {
    firstSourceRead(600, project)
    const changes: unknown[] = []
    const off = useUsageStore.subscribe(({ tile, tileMissing }, previous) => {
      if (tile?.todayTokens !== previous.tile?.todayTokens || tileMissing.length)
        changes.push([tile?.todayTokens, tileMissing])
    })
    try {
      await vi.advanceTimersByTimeAsync(599)
      waitingForTile()
      expect(changes).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 81 }, tileMissing: [] })
      expect(changes).toEqual([[81, []]])
    } finally {
      off()
    }
  })

  it.each([null, '/work'])(
    'names a slow first reader at two seconds (project: %s)',
    async (project) => {
      firstSourceRead(5000, project)
      await vi.advanceTimersByTimeAsync(1999)
      waitingForTile()
      await vi.advanceTimersByTimeAsync(1)
      partialTile()
      await vi.advanceTimersByTimeAsync(2999)
      partialTile()
      await vi.advanceTimersByTimeAsync(1)
      expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 81 }, tileMissing: [] })
    },
  )

  it('ends the first wait even if no computer has replied', async () => {
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    firstSourceRead(5000, null)
    await vi.advanceTimersByTimeAsync(1999)
    waitingForTile()
    await vi.advanceTimersByTimeAsync(1)
    expect(useUsageStore.getState()).toMatchObject({ tile: null, tileMissing: ['remote'] })
    await vi.advanceTimersByTimeAsync(3000)
    expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 71 }, tileMissing: [] })
  })

  it.each(['reconnect', 'pair'])(
    'keeps the displayed tile during a first reply (%s)',
    async (mode) => {
      setOffline(true, undefined, mode === 'pair' ? 'absent' : undefined)
      firstSourceRead(600, null)
      await vi.advanceTimersByTimeAsync(200)
      const { tile, tileMissing } = useUsageStore.getState()
      expect(tile?.todayTokens).toBe(10)
      expect(tileMissing).toEqual(mode === 'pair' ? [] : ['remote'])
      const readings: (number | undefined)[] = []
      const off = useUsageStore.subscribe((s) => readings.push(s.tile?.todayTokens))
      try {
        setOffline(false)
        await vi.advanceTimersByTimeAsync(599)
        expect(useUsageStore.getState().tile).toBe(tile)
        expect(useUsageStore.getState().tileMissing).toBe(tileMissing)
        await vi.advanceTimersByTimeAsync(1)
        expect(useUsageStore.getState()).toMatchObject({
          tile: { todayTokens: 81 },
          tileMissing: [],
        })
        expect([...new Set(readings)]).toEqual([10, 81])
      } finally {
        off()
      }
    },
  )

  it('waits for the first source answer before naming an offline peer', async () => {
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    firstSourceRead('offline', null)
    await vi.advanceTimersByTimeAsync(199)
    waitingForTile()
    await vi.advanceTimersByTimeAsync(1)
    partialTile()
  })

  it('stops waiting as soon as the other computer answers after a first failure', async () => {
    firstSourceRead('failure', null)
    await vi.advanceTimersByTimeAsync(599)
    waitingForTile()
    await vi.advanceTimersByTimeAsync(1)
    partialTile()
  })

  it('flushes a queued project tile immediately on manual sync', async () => {
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    record('remote', 71)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
    hostAt.mockClear()
    record('remote', 89)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(100)
    expect(summaries()).toHaveLength(0)
    await syncUsage('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(89)
    await vi.advanceTimersByTimeAsync(10000)
    expect(
      summaries()
        .filter(([, , params]) => isTile(params))
        .map(([id]) => id),
    ).toEqual(['remote'])
  })

  it('paces filtered tile changes from each completion without losing a follow-up', async () => {
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    const normal = hostAt.getMockImplementation()!
    const times: number[] = []
    const start = Date.now()
    hostAt.mockImplementation((...args) => {
      if (args[0] !== 'remote' || args[1] !== 'usage.summary' || !isTile(args[2]))
        return normal(...args)
      times.push(Date.now() - start)
      return new Promise((resolve, reject) =>
        setTimeout(() => {
          if (times.length >= 3) reject(new Error('busy'))
          else resolve(normal(...args))
        }, 3000),
      )
    })
    usageChanged('remote')
    for (let i = 1; i <= 3; i++) {
      await vi.advanceTimersByTimeAsync(1000)
      usageChanged('remote')
      await vi.advanceTimersByTimeAsync(11999)
      expect(times).toHaveLength(i)
      await vi.advanceTimersByTimeAsync(1)
      expect(times).toHaveLength(i + 1)
    }
    await vi.advanceTimersByTimeAsync(30000)
    expect(times).toEqual([0, 13000, 26000, 39000])
    expect(useUsageStore.getState().tileMissing).toEqual(['remote'])
  })

  it.each(['before', 'after', 'failed'])(
    'keeps the other tile through replacement (%s)',
    async (order) => {
      record(null, 10)
      record('remote', 71)
      await loadUsagePage()
      setUsageFilters({ project: '/work' })
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState().tile?.todayTokens).toBe(81)
      const normal = hostAt.getMockImplementation()!
      const change = Promise.withResolvers<void>()
      hostAt.mockImplementation((...args) =>
        args[1] === 'usage.clearRecord' || args[1] === 'usage.reimport'
          ? change.promise
          : normal(...args),
      )
      const totals: (number | undefined)[] = []
      const off = useUsageStore.subscribe((s) => totals.push(s.tile?.todayTokens))
      try {
        const clearing = order === 'before'
        const result = clearing ? clearUsageRecord('remote') : reimportUsage('codex', 'remote')
        expect.soft(useUsageStore.getState().tile?.todayTokens).toBe(10)
        if (clearing) {
          usageChanged('remote')
          await vi.advanceTimersByTimeAsync(0)
        }
        record('remote', clearing ? 0 : 89)
        if (order === 'failed') {
          change.reject(new Error('import failed'))
          await expect(result).rejects.toThrow('import failed')
        } else {
          change.resolve()
          await result
        }
        await vi.advanceTimersByTimeAsync(0)
        const expected = clearing ? 10 : 99
        expect(useUsageStore.getState()).toMatchObject({
          tile: { todayTokens: expected },
          tileMissing: [],
        })
        if (order === 'after') usageChanged('remote')
        await vi.advanceTimersByTimeAsync(10000)
        expect(totals.every((n) => n === 10 || n === expected)).toBe(true)
        expect(useUsageStore.getState().tile?.todayTokens).toBe(expected)
      } finally {
        off()
      }
    },
  )

  it.each(['online', 'offline', 'other_account'] as const)(
    'keeps readings until the computer leaves the list (%s)',
    async (initial) => {
      record(null, 10)
      record('remote', 71)
      await loadUsagePage()
      if (initial === 'offline') {
        setOffline(true)
        await vi.advanceTimersByTimeAsync(0)
        expect(useUsageStore.getState()).toMatchObject({
          tile: { todayTokens: 81 },
          tileMissing: ['remote'],
        })
      }
      if (initial === 'other_account') {
        useUsageStore.setState({ hostFilter: 'remote' })
        await vi.advanceTimersByTimeAsync(0)
        expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
      }
      setOffline(true, undefined, initial === 'other_account' ? initial : 'removed')
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState()).toMatchObject({
        hostFilter: initial === 'other_account' ? 'remote' : null,
        tile: { todayTokens: initial === 'other_account' ? 71 : 81 },
        tileMissing: ['remote'],
        page: { missing: ['remote'] },
      })
      if (initial === 'offline') {
        useUsageStore.setState({ hostFilter: 'remote' })
        await vi.advanceTimersByTimeAsync(0)
        expect(useUsageStore.getState()).toMatchObject({
          tile: { todayTokens: 71 },
          tileMissing: ['remote'],
          page: { missing: ['remote'] },
        })
      }
      useUsageStore.setState({ hostFilter: null })
      await vi.advanceTimersByTimeAsync(0)
      const normal = hostAt.getMockImplementation()!
      hostAt.mockImplementation((...args) =>
        args[0] === 'remote' && args[1] === 'usage.summary'
          ? Promise.reject(new Error('busy'))
          : normal(...args),
      )
      setOffline(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState()).toMatchObject({
        tile: { todayTokens: 81 },
        tileMissing: ['remote'],
      })
      hostAt.mockImplementation(normal)
      record('remote', 89)
      retryUsageBody(['remote'])
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 99 }, tileMissing: [] })
      setOffline(true, undefined, 'absent')
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 10 }, tileMissing: [] })
      expect(useUsageStore.getState().page?.byHost.summaries.has('remote')).toBe(false)
    },
  )

  it.each([true, false])(
    'drops a deleted computer during another first read (online first: %s)',
    async (onlineFirst) => {
      record(null, 10)
      record('remote', 71)
      record('second', 11)
      await loadUsagePage()
      expect(useUsageStore.getState().tile?.todayTokens).toBe(81)
      usagePageShown(false)
      const gate = Promise.withResolvers<void>()
      const normal = hostAt.getMockImplementation()!
      hostAt.mockImplementation((...args) =>
        args[0] === 'second' && args[1] === 'usage.summary'
          ? gate.promise.then(() => normal(...args))
          : normal(...args),
      )
      if (onlineFirst) setOffline(false, false)
      const readings: (number | undefined)[] = []
      const off = useUsageStore.subscribe((s) => readings.push(s.tile?.todayTokens))
      try {
        setOffline(true, onlineFirst ? false : undefined, 'absent')
        if (!onlineFirst) setOffline(true, false, 'absent')
        usagePageShown(true)
        await vi.advanceTimersByTimeAsync(1999)
        expect(useUsageStore.getState()).toMatchObject({
          tile: { todayTokens: 10 },
          tileMissing: [],
        })
        await vi.advanceTimersByTimeAsync(1)
        expect(useUsageStore.getState()).toMatchObject({
          tile: { todayTokens: 10 },
          tileMissing: ['second'],
        })
        gate.resolve()
        await vi.advanceTimersByTimeAsync(0)
        expect(useUsageStore.getState()).toMatchObject({
          tile: { todayTokens: 21 },
          tileMissing: [],
        })
        expect([...new Set(readings)]).toEqual([10, 21])
      } finally {
        off()
      }
    },
  )

  it('keeps offline details when a different computer leaves and rejoins', async () => {
    record(null, 10)
    record('remote', 71)
    used.set('second', [
      { at: Date.now() - 25 * HOUR, agentId: 'codex', tokens: 5 },
      { at: Date.now(), agentId: 'codex', tokens: 11 },
    ])
    setOffline(false, false)
    setUsageFilters({ range: { kind: '1' } })
    const check = async (remote: number | undefined, missing: string[]) => {
      await vi.advanceTimersByTimeAsync(0)
      const { tile, page } = useUsageStore.getState()
      const total = 21 + (remote ?? 0)
      expect(tile?.todayTokens).toBe(total)
      expect(page?.summary.models[0]?.input).toBe(total)
      expect(page?.byHost.summaries.get('remote')?.models[0]?.input).toBe(remote)
      expect(page?.byHost.summaries.get('second')?.models[0]?.input).toBe(11)
      expect(page?.hours?.summary.days[0]?.input).toBe(total)
      expect(page?.sameTime?.days[0]?.input).toBe(5)
      expect(page?.missing).toEqual(missing)
    }
    await check(71, [])
    setOffline(false, true)
    await check(71, ['second'])
    setOffline(true, true, 'absent')
    await check(undefined, ['second'])
    setOffline(true, true)
    await check(undefined, ['remote', 'second'])
    record('remote', 89)
    setOffline(false, true)
    await check(89, ['second'])
  })

  function useRecordedTotals() {
    const normal = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) => {
      if (args[1] !== 'usage.total') return normal(...args)
      const total = used.get(args[0])?.[0]?.tokens ?? 0
      return Promise.resolve({ ...parts(total), total, cost: total / 2, byAgent: {} })
    })
  }

  function checkSidebar(total: number) {
    expect(useUsageStore.getState()).toMatchObject({
      today: total,
      todayCosts: [{ currency: 'USD', amount: total / 2 }],
    })
  }

  it.each([0, 19])('keeps only the replacement offline in the sidebar (%i)', async (tokens) => {
    record(null, 10)
    record('remote', 71)
    useRecordedTotals()
    await loadToday()
    checkSidebar(81)
    sidebar.hostFilter = 'this'
    useUsageStore.setState({ hostFilter: 'this' })
    await loadToday()
    checkSidebar(10)
    record('remote', tokens)
    usageChanged('remote')
    if (tokens) await reimportUsage('codex', 'remote')
    else await clearUsageRecord('remote')
    await vi.advanceTimersByTimeAsync(0)
    checkSidebar(10)
    setOffline(true)
    sidebar.hostFilter = null
    await loadToday()
    checkSidebar(10 + tokens)
  })

  it.each(['before', 'during', 'failed'])(
    'discards the old sidebar total on replacement despite a late or failed read (%s)',
    async (order) => {
      record(null, 10)
      record('remote', 71)
      record('second', 11)
      useRecordedTotals()
      setOffline(false, false)
      await loadToday()
      setOffline(false, true)
      await vi.advanceTimersByTimeAsync(0)
      checkSidebar(92)
      hostAt.mockClear()
      const normal = hostAt.getMockImplementation()!
      const change = Promise.withResolvers<void>()
      const late = Promise.withResolvers<void>()
      let replaced = false
      hostAt.mockImplementation((...args) => {
        if (args[1] === 'usage.clearRecord') return change.promise
        if (args[0] !== 'remote' || args[1] !== 'usage.total') return normal(...args)
        if (replaced) return Promise.reject(new Error('read failed'))
        const old = normal(...args)
        return late.promise.then(() => old)
      })
      if (order === 'before') usageChanged('remote')
      const clearing = clearUsageRecord('remote')
      if (order === 'during') usageChanged('remote')
      expect(reads('usage.total')).toEqual(order === 'failed' ? [] : ['remote'])
      record('remote', 0)
      replaced = true
      change.resolve()
      await clearing
      checkSidebar(21)
      late.resolve()
      await vi.advanceTimersByTimeAsync(0)
      checkSidebar(21)
      expect(reads('usage.total')).toEqual(order === 'failed' ? ['remote'] : ['remote', 'remote'])
      setOffline(true)
      await vi.advanceTimersByTimeAsync(0)
      checkSidebar(21)
    },
  )

  it.each([false, true])(
    'keeps offline details after a change during the full read (remove peer: %s)',
    async (remove) => {
      record(null, 10)
      record('remote', remove ? 71 : 11)
      useRecordedTotals()
      if (remove) {
        record('second', 11)
        setOffline(false, false)
        await vi.advanceTimersByTimeAsync(0)
      }
      await loadToday()
      const normal = hostAt.getMockImplementation()!
      let fullReads = 0
      hostAt.mockImplementation((...args) => {
        if (args[0] === 'remote' && args[1] === 'usage.summary' && args[2].dayStarts.length > 31) {
          if (++fullReads === 1) {
            record('remote', remove ? 79 : 17)
            usageChanged('remote')
          }
        }
        return normal(...args)
      })
      const check = (total: number) => {
        const { tile, page } = useUsageStore.getState()
        checkSidebar(total)
        expect(tile?.todayTokens).toBe(total)
        expect(page?.summary.models[0]?.input).toBe(total)
        expect(page?.summary.projects[0]?.input).toBe(total)
        expect(page?.hours?.summary.days[0]?.input).toBe(total)
      }
      setUsageFilters({ range: { kind: '1' } })
      await vi.advanceTimersByTimeAsync(11_000)
      expect(fullReads).toBe(2)
      check(remove ? 100 : 27)
      usagePageShown(false)
      if (remove) {
        setOffline(false, true)
        setOffline(true, true, 'absent')
      } else setOffline(true)
      usagePageShown(true)
      await vi.advanceTimersByTimeAsync(0)
      check(remove ? 21 : 27)
    },
  )

  it('keeps offline details when a scan changes both the full read and its follow-up', async () => {
    record(null, 10)
    record('remote', 11)
    useRecordedTotals()
    await loadToday()
    const normal = hostAt.getMockImplementation()!
    const full = Promise.withResolvers<void>()
    const followUp = Promise.withResolvers<void>()
    let detailReads = 0
    hostAt.mockImplementation((...args) => {
      if (args[0] === 'remote' && args[1] === 'usage.summary' && args[2].dayStarts.length > 31) {
        if (++detailReads === 1) {
          const old = normal(...args)
          return full.promise.then(() => old)
        }
        if (detailReads === 2) return followUp.promise.then(() => normal(...args))
      }
      return normal(...args)
    })
    setUsageFilters({ range: { kind: '1' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(detailReads).toBe(1)
    // The first batch arrives after the full read took its snapshot.
    record('remote', 17)
    usageChanged('remote')
    full.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(detailReads).toBe(2)
    // The scan finishes before the follow-up takes its snapshot. The next read is identical.
    record('remote', 2300)
    usageChanged('remote')
    followUp.resolve()
    await vi.advanceTimersByTimeAsync(11_000)
    expect(detailReads).toBe(3)
    const check = () => {
      const { tile, page } = useUsageStore.getState()
      checkSidebar(2310)
      expect(tile?.todayTokens).toBe(2310)
      expect(page?.summary.models[0]?.input).toBe(2310)
      expect(page?.summary.projects[0]?.input).toBe(2310)
      expect(page?.hours?.summary.days[0]?.input).toBe(2310)
    }
    check()
    usagePageShown(false)
    setOffline(true)
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(0)
    check()
  })

  it.each(['remove', 'online', 'midnight'])(
    'counts offline tokens and costs in the sidebar until excluded (%s)',
    async (change) => {
      const normal = hostAt.getMockImplementation()!
      hostAt.mockImplementation((...args) => {
        if (args[1] !== 'usage.total') return normal(...args)
        const total = args[0] === null ? 10 : 11
        return Promise.resolve({ ...parts(total), total, cost: total / 2, byAgent: {} })
      })
      const check = (total: number) => {
        expect(useUsageStore.getState()).toMatchObject({
          today: total,
          todayCosts: [{ currency: 'USD', amount: total / 2 }],
        })
      }
      await loadToday()
      check(21)
      const readAt = Date.now()
      hostAt.mockClear()
      await vi.advanceTimersByTimeAsync(1000)
      setOffline(true)
      await vi.advanceTimersByTimeAsync(0)
      check(21)
      expect(useUsageStore.getState().todayCached).toEqual([{ hostId: 'remote', readAt }])
      if (change === 'remove') setOffline(true, undefined, 'absent')
      if (change === 'online') sidebar.hostFilter = ONLINE_HOSTS_FILTER
      if (change === 'midnight') vi.setSystemTime(Date.now() + 24 * HOUR)
      await loadToday()
      check(10)
      expect(useUsageStore.getState().todayCached).toEqual([])
      if (change === 'online') sidebar.hostFilter = null
      if (change === 'remove') setOffline(true)
      await loadToday()
      check(change === 'online' ? 21 : 10)
      expect(reads('usage.total')).not.toContain('remote')
    },
  )

  it('keeps the selected sidebar and the other offline breakdown when a peer stops', async () => {
    sidebar.hostFilter = 'remote'
    record(null, 10)
    record('remote', 71)
    record('second', 11)
    const normal = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) =>
      args[1] === 'usage.total'
        ? Promise.resolve({ ...parts(1), total: args[0] === 'remote' ? 71 : 10, byAgent: {} })
        : normal(...args),
    )
    setOffline(false, false)
    await vi.advanceTimersByTimeAsync(0)
    setOffline(false, true)
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true, true, 'removed')
    await vi.advanceTimersByTimeAsync(0)
    const { today, page } = useUsageStore.getState()
    expect.soft(today).toBe(71)
    expect(page?.byHost.summaries.get('second')?.models[0]?.input).toBe(11)
    expect(page?.missing).toEqual(['remote', 'second'])
  })

  it.each([true, false])(
    'orders replies with the same change number (newer succeeds: %s)',
    async (success) => {
      record(null, 10)
      record('remote', 50)
      await loadUsagePage()
      record('remote', 71)
      const gate = Promise.withResolvers<void>()
      const normal = hostAt.getMockImplementation()!
      hostAt.mockImplementation((...args) => {
        const answer = normal(...args)
        return args[0] === 'remote' && args[1] === 'usage.summary'
          ? gate.promise.then(() => answer)
          : answer
      })
      const older = loadUsagePage()
      hostAt.mockImplementation((...args) =>
        !success && args[0] === 'remote' && args[1] === 'usage.summary'
          ? Promise.reject(new Error('busy'))
          : normal(...args),
      )
      record('remote', 89)
      await loadUsagePage()
      if (success) expect(useUsageStore.getState().tile?.todayTokens).toBe(99)
      gate.resolve()
      await older
      expect(useUsageStore.getState()).toMatchObject({
        tile: { todayTokens: success ? 99 : 81 },
        tileMissing: [],
      })
      hostAt.mockImplementation(normal)
      hostAt.mockClear()
      setUsageFilters({ project: '/work' })
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState()).toMatchObject({
        tile: { todayTokens: success ? 99 : 81 },
        tileMissing: [],
      })
      expect(summaries().filter(([, , p]) => isTile(p))).toHaveLength(0)
    },
  )

  it('does not restore yesterday when every read fails across midnight', async () => {
    record(null, 10)
    await loadUsagePage()
    const gate = Promise.withResolvers<void>()
    hostAt.mockImplementation(() => gate.promise)
    const pending = loadUsagePage()
    clockAt('UTC', '2026-12-22T00:01:00Z')
    gate.reject(new Error('busy'))
    await pending
    expect(useUsageStore.getState()).toMatchObject({ page: null, preview: null, tile: null })
  })

  async function missRemote() {
    record(null, 10)
    record('remote', 71)
    await loadUsagePage()
    const normal = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) =>
      args[0] === 'remote' && args[1] === 'usage.summary'
        ? Promise.reject(new Error('busy'))
        : normal(...args),
    )
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.missing).toEqual(['remote'])
    hostAt.mockImplementation(normal)
    hostAt.mockClear()
    return normal
  }

  it.each([10, 0])(
    'names the pending computer after a day or source change (local %i)',
    async (local) => {
      record(null, 10)
      record('remote', 71)
      await loadUsagePage()
      setUsageFilters({ project: '/work' })
      await vi.advanceTimersByTimeAsync(0)
      if (local) clockAt('UTC', '2026-12-22T00:01:00Z')
      else {
        setOffline(true)
        await vi.advanceTimersByTimeAsync(0)
      }
      record(null, local)
      record('remote', 89)
      if (!local) {
        setUsageFilters({ scope: 'kettu' })
        await vi.advanceTimersByTimeAsync(0)
      }
      const gate = Promise.withResolvers<void>()
      const normal = hostAt.getMockImplementation()!
      hostAt.mockImplementation((...args) =>
        args[0] === 'remote' && args[1] === 'usage.summary' && isTile(args[2])
          ? gate.promise
          : normal(...args),
      )
      if (local) usageDayTurned(dayOf(Date.now()))
      else setOffline(false)
      await vi.advanceTimersByTimeAsync(1999)
      waitingForTile()
      await vi.advanceTimersByTimeAsync(1)
      const pending = () => {
        const { tile, tileMissing, page } = useUsageStore.getState()
        expect(page?.missing).toEqual([])
        expect(page?.summary.models.reduce((sum, m) => sum + m.input, 0)).toBe(local + 89)
        expect(tile?.todayTokens).toBe(local || undefined)
        expect(tileMissing).toEqual(['remote'])
      }
      pending()
      gate.reject(new Error('busy'))
      await vi.advanceTimersByTimeAsync(15000)
      pending()
      hostAt.mockImplementation(normal)
      await loadUsagePage()
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState()).toMatchObject({
        tile: { todayTokens: local + 89 },
        tileMissing: [],
      })
    },
  )

  it.each([false, true])(
    'keeps local changes across a remote tile read (already sent: %s)',
    async (sent) => {
      const normal = await missRemote()
      const gate = Promise.withResolvers<void>()
      hostAt.mockImplementation((...args) =>
        args[1] === 'usage.summary' && args[0] === 'remote' && !!isTile(args[2]) === sent
          ? gate.promise.then(() => normal(...args))
          : normal(...args),
      )
      setUsageFilters({ project: '/work' })
      await vi.advanceTimersByTimeAsync(1000)
      record(null, 20)
      usageChanged(null)
      gate.resolve()
      await vi.advanceTimersByTimeAsync(15000)
      const { page, tile, tileMissing } = useUsageStore.getState()
      expect(page?.summary.models.reduce((sum, m) => sum + m.input, 0)).toBe(91)
      expect(tile?.todayTokens).toBe(91)
      expect(tileMissing).toEqual([])
      expect(
        summaries()
          .filter(([, , p]) => isTile(p))
          .map(([id]) => id)
          .sort(),
      ).toEqual([null, 'remote'])
      hostAt.mockClear()
      setUsageFilters({ model: MODEL })
      await vi.advanceTimersByTimeAsync(15000)
      expect(useUsageStore.getState().tile?.todayTokens).toBe(91)
      expect(summaries()).toHaveLength(2)
    },
  )

  it('uses an in-flight unfiltered page answer when opening a project', async () => {
    record('remote', 71)
    await loadUsagePage()
    const gate = Promise.withResolvers<void>()
    const normal = hostAt.getMockImplementation()!
    hostAt.mockClear()
    hostAt.mockImplementation((...args) =>
      args[1] === 'usage.summary' && !args[2].project
        ? gate.promise.then(() => normal(...args))
        : normal(...args),
    )
    record('remote', 89)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    expect(summaries().filter(([, , p]) => !p.project)).toHaveLength(1)
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 71 },
      tileMissing: [],
    })
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 89 }, tileMissing: [] })
  })

  it('shares one pending tile across filters on 21 computers', async () => {
    for (let i = 0; i < 19; i++) {
      extraHosts.push('extra-' + i)
      record('extra-' + i, 1)
    }
    const normal = await missRemote()
    const gate = Promise.withResolvers<void>()
    hostAt.mockImplementation((...args) =>
      args[1] === 'usage.summary' && args[0] === 'remote' && isTile(args[2])
        ? gate.promise.then(() => normal(...args))
        : normal(...args),
    )
    for (const patch of [
      { project: '/work' },
      { project: '/other' },
      { model: 'one' },
      { model: 'two' },
      { range: { kind: '7' as const } },
    ]) {
      hostAt.mockClear()
      setUsageFilters(patch)
      await vi.advanceTimersByTimeAsync(1000)
      expect(summaries()).toHaveLength(patch.project === '/work' ? 22 : 21)
      expect(
        summaries()
          .filter(([, , p]) => isTile(p))
          .map(([id]) => id),
      ).toEqual(patch.project === '/work' ? ['remote'] : [])
      expect(useUsageStore.getState()).toMatchObject({
        tile: { todayTokens: 100 },
        tileMissing: ['remote'],
      })
    }
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 100 }, tileMissing: [] })
  })

  it('records an unchanged foreground reply after a newer idle reading', async () => {
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 0))
    vi.stubGlobal('cancelIdleCallback', clearTimeout)
    record('remote', 71)
    const original = used.get('remote')!
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    record('remote', 98)
    await vi.advanceTimersByTimeAsync(2500)
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(71)
    used.set('remote', original)
    hostAt.mockClear()
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(15000)
    expect(reads('usage.summary')).toEqual(['remote'])
    setOffline(true)
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(71)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
  })

  it('keeps separate missing lists until the matching computer answers', async () => {
    record(null, 10)
    record('remote', 71)
    record('second', 11)
    setOffline(false, false)
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(92)
    record('remote', 89)
    record('second', 23)
    const normal = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) =>
      args[1] === 'usage.summary' && args[0] === (isTile(args[2]) ? 'remote' : 'second')
        ? Promise.reject(new Error('busy'))
        : normal(...args),
    )
    setOffline(false, false)
    await vi.advanceTimersByTimeAsync(0)
    const totals = () =>
      useUsageStore.getState().page?.summary.models.reduce((sum, m) => sum + m.input, 0)
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 104 },
      tileMissing: ['remote'],
      page: { missing: ['second'] },
    })
    expect(totals()).toBe(99)
    hostAt.mockImplementation(normal)
    hostAt.mockClear()
    retryUsageTile()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 122 },
      tileMissing: [],
      page: { missing: ['second'] },
    })
    expect(totals()).toBe(99)
    retryUsageBody(['second'])
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote', 'second'])
    expect(totals()).toBe(122)
    expect(useUsageStore.getState().page?.missing).toEqual([])
  })

  it.each([true, false])(
    'ignores a late tile after a newer confirmation (midnight: %s)',
    async (midnight) => {
      const normal = await missRemote()
      const gate = Promise.withResolvers<void>()
      hostAt.mockImplementation((...args) => {
        const result = normal(...args)
        return args[0] === 'remote' && args[1] === 'usage.summary' && isTile(args[2])
          ? gate.promise.then(() => result)
          : result
      })
      setUsageFilters({ project: '/work' })
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState().tileMissing).toEqual(['remote'])
      hostAt.mockImplementation(normal)
      if (midnight) clockAt('UTC', '2026-12-22T00:01:00Z')
      record(null, 10)
      record('remote', 38)
      if (midnight) usageDayTurned(dayOf(Date.now()))
      else {
        usageChanged('remote')
        setUsageFilters({ project: null })
      }
      await vi.advanceTimersByTimeAsync(0)
      const confirmed = () =>
        expect(useUsageStore.getState()).toMatchObject({
          tile: { todayTokens: 48 },
          tileMissing: [],
        })
      confirmed()
      gate.resolve()
      await vi.advanceTimersByTimeAsync(0)
      confirmed()
    },
  )

  it('marks the tile if all unfiltered range reads fail', async () => {
    record(null, 10)
    record('remote', 71)
    await loadUsagePage()
    hostAt.mockRejectedValueOnce(new Error('busy')).mockRejectedValueOnce(new Error('busy'))
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 81 },
      tileMissing: [null, 'remote'],
    })
  })

  it('counts a previous online reading through repeated failures until confirmed', async () => {
    const normal = await missRemote()
    record('remote', 89)
    hostAt.mockImplementation((...args) =>
      args[0] === 'remote' && args[1] === 'usage.summary' && isTile(args[2])
        ? Promise.reject(new Error('busy'))
        : normal(...args),
    )
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 81 },
      tileMissing: ['remote'],
      page: { missing: [] },
    })
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(15000)
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 71 },
      tileMissing: ['remote'],
      page: { missing: [] },
    })
    hostAt.mockClear()
    retryUsageTile()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 71 },
      tileMissing: ['remote'],
    })
    hostAt.mockImplementation(normal)
    retryUsageTile()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({ tile: { todayTokens: 89 }, tileMissing: [] })
  })

  it.each([true, false])(
    'keeps the prefetched tile when disconnecting before selection: %s',
    async (first) => {
      vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 0))
      vi.stubGlobal('cancelIdleCallback', clearTimeout)
      used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
      useUsageStore.setState({ hostFilter: 'remote' })
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
      used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 98 }])
      await vi.advanceTimersByTimeAsync(2500)
      const gate = Promise.withResolvers<void>()
      const answerNow = hostAt.getMockImplementation()!
      hostAt.mockImplementationOnce((...args) => gate.promise.then(() => answerNow(...args)))
      if (first) setOffline(true)
      setUsageFilters({ range: { kind: '30' } })
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(98)
      expect(useUsageStore.getState().tile?.todayTokens).toBe(98)
      if (!first) setOffline(true)
      expect(useUsageStore.getState().tile?.todayTokens).toBe(98)
      used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 83 }])
      gate.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState().tile?.todayTokens).toBe(98)
    },
  )

  it.each([true, false])(
    'keeps a reconnecting tile marked until its own reply (single: %s)',
    async (single) => {
      used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
      used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
      if (single) useUsageStore.setState({ hostFilter: 'remote' })
      await loadUsagePage()
      setUsageFilters({ project: '/work' })
      await vi.advanceTimersByTimeAsync(0)
      setOffline(true)
      await vi.advanceTimersByTimeAsync(0)
      const gate = Promise.withResolvers<void>()
      const answerNow = hostAt.getMockImplementation()!
      const tileHosts: (string | null)[] = []
      let fail = true
      hostAt.mockImplementation((...args) => {
        if (
          args[1] === 'usage.summary' &&
          args[2].dayStarts.length === 31 &&
          !args[2].project &&
          !args[2].model
        ) {
          tileHosts.push(args[0])
          if (args[0] === 'remote' && fail) return gate.promise
        }
        return answerNow(...args)
      })
      used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 89 }])
      setOffline(false)
      await vi.advanceTimersByTimeAsync(2500)
      const check = () => {
        const { page, tile, tileMissing } = useUsageStore.getState()
        expect(page?.missing).toEqual([])
        expect(page?.byHost.summaries.get('remote')?.models[0]?.input).toBe(89)
        expect(tile?.todayTokens).toBe(single ? 71 : 81)
        expect(tileMissing).toEqual(['remote'])
      }
      check()
      gate.reject(new Error('busy'))
      await vi.advanceTimersByTimeAsync(15000)
      check()
      tileHosts.length = 0
      setUsageFilters({ model: MODEL })
      await vi.advanceTimersByTimeAsync(0)
      check()
      expect(tileHosts).toEqual(['remote'])
      fail = false
      tileHosts.length = 0
      await loadUsagePage()
      await vi.advanceTimersByTimeAsync(0)
      expect(tileHosts).toEqual(['remote'])
      expect(useUsageStore.getState().tile?.todayTokens).toBe(single ? 89 : 99)
      expect(useUsageStore.getState().tileMissing).toEqual([])
    },
  )

  it('marks a disconnected tile through preview and a failed range read', async () => {
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    await loadUsagePage()
    const gate = Promise.withResolvers<void>()
    const answerNow = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) =>
      args[1] === 'usage.summary' ? gate.promise : answerNow(...args),
    )
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().preview?.missing).toEqual([])
    setOffline(true)
    await vi.advanceTimersByTimeAsync(2500)
    expect(useUsageStore.getState().preview?.missing).toEqual(['remote'])
    expect(useUsageStore.getState()).toMatchObject({
      tile: { todayTokens: 81 },
      tileMissing: ['remote'],
    })
    gate.reject(new Error('busy'))
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({
      preview: null,
      tile: { todayTokens: 81 },
      tileMissing: [null, 'remote'],
    })
    hostAt.mockImplementation(answerNow)
    setOffline(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tileMissing).toEqual([])
  })

  it('keeps tile warnings independent of account places', async () => {
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    await loadUsagePage()
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    hostAt.mockClear()
    for (const hostId of ['remote', null, 'remote']) {
      const places: UsagePlace[] = [{ hostId, agentId: 'codex' }]
      openUsageAccount({ card: 'A', name: 'A', tier: null, agentId: 'codex', hostId, places })
      const { page, tile, tileMissing } = useUsageStore.getState()
      const own = pageOfPlaces(page!, places)
      expect(own.summary.days[0]?.input).toBe(hostId ? 71 : 10)
      expect(own.missing).toEqual(hostId ? ['remote'] : [])
      expect(tile?.todayTokens).toBe(81)
      expect(tileMissing).toEqual(['remote'])
    }
    expect(reads('usage.summary')).toEqual([])
  })

  it.each([20, 21])(
    'keeps all %i computers in the tile across project and model changes',
    async (count) => {
      used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
      used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
      for (let i = 2; i < count; i++) {
        const host = 'extra-' + i
        extraHosts.push(host)
        used.set(host, [{ at: Date.now(), agentId: 'codex', tokens: 1 }])
      }
      await loadUsagePage()
      const total = 81 + count - 2
      expect(useUsageStore.getState().tile?.todayTokens).toBe(total)
      for (const patch of [{ project: '/work' }, { project: '/other' }, { model: MODEL }]) {
        hostAt.mockClear()
        setUsageFilters(patch)
        expect(useUsageStore.getState().tile?.todayTokens).toBe(total)
        await vi.advanceTimersByTimeAsync(0)
        expect(useUsageStore.getState().tile?.todayTokens).toBe(total)
        expect(reads('usage.summary')).toHaveLength(count)
      }
    },
  )

  it('advances online comparisons without polling every host twice', async () => {
    const today = dayOf(Date.now())
    clockAt('UTC', '2026-12-21T09:05:00Z')
    setOffline(false, false)
    used.set(null, [
      { at: today - 15 * HOUR, agentId: 'codex', tokens: 10 },
      { at: today - 13 * HOUR, agentId: 'codex', tokens: 90 },
    ])
    setUsageFilters({ range: { kind: '1' } })
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.sameTime?.days[0]?.input).toBe(10)
    clockAt('UTC', '2026-12-21T12:05:00Z')
    used.get(null)!.push({ at: Date.now(), agentId: 'codex', tokens: 100 })
    hostAt.mockClear()
    usageChanged(null)
    await vi.advanceTimersByTimeAsync(0)
    const page = useUsageStore.getState().page!
    expect(page.compare).toMatchObject({ kind: 'sameTime', range: { to: today - 11.75 * HOUR } })
    expect(page.byHost.sameTime.get(null)?.days[0]?.input).toBe(100)
    expect(page.sameTime).toBeNull()
    expect(pageOfPlaces(page, [{ hostId: null, agentId: 'codex' }]).sameTime?.days[0]?.input).toBe(
      100,
    )
    expect(reads('usage.summary')).toEqual([null, 'second'])
    hostAt.mockClear()
    await vi.advanceTimersByTimeAsync(10_000)
    usageChanged(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null])
    expect(useUsageStore.getState().page?.sameTime).toBeNull()
  })

  it('counts today across different offline comparison cutoffs', async () => {
    setOffline(false, false)
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    used.set('second', [{ at: Date.now(), agentId: 'codex', tokens: 11 }])
    useUsageStore.setState({ hostFilter: 'remote' })
    setUsageFilters({ range: { kind: '1' } })
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true)
    await vi.advanceTimersByTimeAsync(HOUR)
    useUsageStore.setState({ hostFilter: 'second' })
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true, true)
    useUsageStore.setState({ hostFilter: null })
    await vi.advanceTimersByTimeAsync(0)
    const { page, tile } = useUsageStore.getState()
    expect(tile?.todayTokens).toBe(92)
    expect(page?.summary.models[0]?.input).toBe(92)
    expect(page?.hours?.summary.days[0]?.input).toBe(92)
    expect(page?.sameTime).toBeNull()
  })

  it('marks missing hosts before pending and failed reads and clears them per reply', async () => {
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    await loadUsagePage()
    const gate = Promise.withResolvers<void>()
    const answerNow = hostAt.getMockImplementation()!
    hostAt.mockImplementation((...args) =>
      args[1] === 'usage.summary'
        ? gate.promise.then(() => answerNow(...args))
        : answerNow(...args),
    )
    setOffline(true)
    const check = (tokens: number, missing: string[], loading: boolean) => {
      const state = useUsageStore.getState()
      expect(state.tile?.todayTokens).toBe(tokens)
      expect(state.page?.missing).toEqual(missing)
      expect(state.loading).toBe(loading)
    }
    check(81, ['remote'], true)
    await vi.advanceTimersByTimeAsync(2500)
    check(81, ['remote'], true)
    gate.reject(new Error('busy'))
    await vi.advanceTimersByTimeAsync(0)
    check(81, ['remote'], false)
    expect(useUsageStore.getState().error).toContain('busy')
    hostAt.mockImplementation(answerNow)
    used.set('second', [{ at: Date.now(), agentId: 'codex', tokens: 11 }])
    setOffline(false, false)
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true, true)
    await vi.advanceTimersByTimeAsync(0)
    check(92, ['remote', 'second'], false)
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 89 }])
    setOffline(false, true)
    check(92, ['remote', 'second'], true)
    await vi.advanceTimersByTimeAsync(0)
    check(110, ['second'], false)
    used.set('second', [{ at: Date.now(), agentId: 'codex', tokens: 23 }])
    setOffline(false, false)
    check(110, ['second'], true)
    await vi.advanceTimersByTimeAsync(0)
    check(122, [], false)
  })

  it('keeps the last remote reading until reconnect', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    const { page, tile } = useUsageStore.getState()
    expect(tile?.todayTokens).toBe(71)
    hostAt.mockClear()
    setOffline(true)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
    expect(useUsageStore.getState().page?.summary).toEqual(page?.summary)
    expect(useUsageStore.getState().loading).toBe(false)
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page).toBeNull()
    expect(useUsageStore.getState().tile).toEqual(tile)
    expect(reads('usage.summary')).toEqual([])
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 89 }])
    setOffline(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.filters.range.kind).toBe('30')
    expect(useUsageStore.getState().tile?.todayTokens).toBe(89)
  })

  it('keeps the selected custom dates without substituting offline seven-day details', async () => {
    const today = dayOf(Date.now())
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true)
    useUsageStore.setState({ hostFilter: 'this' })
    const range = {
      kind: 'custom',
      from: today - 30 * 24 * HOUR,
      to: today - 28 * 24 * HOUR,
    } as const
    setUsageFilters({ range })
    await vi.advanceTimersByTimeAsync(0)
    hostAt.mockClear()
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    const state = useUsageStore.getState()
    expect(state.filters.range).toEqual(range)
    expect(state.page?.filters.range).toBeUndefined()
    expect(state.preview).toBeNull()
    expect(state.loading).toBe(false)
    expect(state.tile?.todayTokens).toBe(71)
    setOffline(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(useUsageStore.getState().page?.range).toEqual({
      from: range.from,
      to: range.to + 24 * HOUR,
    })
    expect(useUsageStore.getState().page?.summary.models).toEqual([])
  })

  function detailTotal() {
    return useUsageStore.getState().page!.summary.days.reduce((sum, row) => sum + row.input, 0)
  }

  it.each([
    [1, 71],
    [1, 98],
    [500, 98],
  ] as const)(
    'keeps the latest solo all-time reading offline (%i days back, %i remote)',
    async (back, remote) => {
      used.set(null, [
        { at: Date.now() - back * 24 * HOUR, agentId: 'codex', tokens: 10 },
        { at: Date.now(), agentId: 'codex', tokens: 10 },
      ])
      record('remote', 71)
      setUsageFilters({ range: { kind: 'all' } })
      await vi.advanceTimersByTimeAsync(0)
      expect(detailTotal()).toBe(91)
      record('remote', remote)
      useUsageStore.setState({ hostFilter: 'remote' })
      await vi.advanceTimersByTimeAsync(0)
      expect(detailTotal()).toBe(remote)
      setOffline(true)
      useUsageStore.setState({ hostFilter: null })
      await vi.advanceTimersByTimeAsync(0)
      const check = () => {
        const { page, tile } = useUsageStore.getState()
        expect(tile?.todayTokens).toBe(10 + remote)
        expect(page?.missing).toEqual(['remote'])
        expect(detailTotal()).toBe(20 + remote)
        const row = page!.byHost.summaries.get('remote')!.days[0]!
        expect(page!.starts[row.day]).toBe(dayOf(Date.now()))
        expect(page!.byHost.hours.has('remote')).toBe(false)
      }
      check()
      setUsageFilters({ range: { kind: '7' } })
      await vi.advanceTimersByTimeAsync(0)
      setUsageFilters({ range: { kind: 'all' } })
      await vi.advanceTimersByTimeAsync(0)
      check()
    },
  )

  it('rejects a truncated all-time reading using the host first record', async () => {
    record('remote', 71)
    setUsageFilters({ range: { kind: 'all' } })
    await vi.advanceTimersByTimeAsync(0)
    const page = useUsageStore.getState().page!
    const cache = new UsagePages()
    const remote = page.byHost.summaries.get('remote')!
    const earlier = page.range.from - 24 * HOUR
    const range = { ...page.range, from: earlier }
    const truncated = {
      ...page,
      byHost: { ...page.byHost, summaries: new Map([['remote', { ...remote, first: earlier }]]) },
    }
    expect(cache.offlineSummary('remote', truncated, range, page.starts)).toBeNull()
    expect(
      cache.offlineSummary(
        'remote',
        { ...page, summary: { ...page.summary, first: earlier } },
        range,
        page.starts,
      ),
    ).toBe(remote)
  })

  it.each(['page', 'part', 'all', 'clear', 'remove', 'recover'])(
    'restores only valid offline details after a failed read (%s)',
    async (path) => {
      record(null, 10)
      const first = Date.now() - (path === 'all' ? 10 : 0) * 24 * HOUR
      used.set('remote', [{ at: first, agentId: 'codex', tokens: 71 }])
      if (path === 'all') setUsageFilters({ range: { kind: 'all' } })
      else await loadUsagePage()
      await vi.advanceTimersByTimeAsync(0)
      if (path !== 'part') {
        setOffline(true)
        await vi.advanceTimersByTimeAsync(0)
        expect(useUsageStore.getState().page?.missing).toEqual(['remote'])
      }
      expect(detailTotal()).toBe(81)
      const normal = hostAt.getMockImplementation()!
      hostAt.mockImplementation((...args) =>
        args[0] === 'remote' && args[1] === 'usage.summary'
          ? Promise.reject(new Error('busy'))
          : normal(...args),
      )
      if (path === 'part') retryUsageBody(['remote'])
      else setOffline(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(detailTotal()).toBe(10)
      expect(useUsageStore.getState().page?.missing).toEqual(['remote'])
      if (path === 'clear') await clearUsageRecord('remote')
      if (path === 'remove') setOffline(true, undefined, 'absent')
      if (path === 'recover') {
        hostAt.mockImplementation(normal)
        record('remote', 89)
        retryUsageBody(['remote'])
      }
      await vi.advanceTimersByTimeAsync(0)
      setOffline(true)
      await vi.advanceTimersByTimeAsync(0)
      const { page, tile } = useUsageStore.getState()
      expect(page?.missing).toEqual(['remote'])
      if (path === 'clear' || path === 'remove') {
        expect(detailTotal()).toBe(10)
        expect(page?.byHost.summaries.has('remote')).toBe(false)
      } else {
        expect(tile?.todayTokens).toBe(path === 'all' ? 10 : path === 'recover' ? 99 : 81)
        expect(detailTotal()).toBe(path === 'recover' ? 99 : 81)
        if (path === 'all') expect(page?.range.from).toBe(dayOf(first))
      }
    },
  )

  it('keeps both offline details after successive partial failures', async () => {
    record(null, 10)
    record('remote', 71)
    record('second', 11)
    setOffline(false, false)
    await vi.advanceTimersByTimeAsync(0)
    expect(detailTotal()).toBe(92)
    for (const host of ['remote', 'second']) {
      hostAt.mockRejectedValueOnce(new Error('busy'))
      retryUsageBody([host])
      await vi.advanceTimersByTimeAsync(0)
      expect(detailTotal()).toBe(host === 'remote' ? 21 : 10)
    }
    setOffline(true, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.missing).toEqual(['remote', 'second'])
    expect(detailTotal()).toBe(92)
  })

  it('keeps earlier answers when the only responder on a partial page is removed', () => {
    const { filters, page } = useUsageStore.getState()
    const cache = new UsagePages()
    const full = page!
    const remote = full.byHost.summaries.get('remote')!
    cache.noteAnswers(full, [null, 'remote'])
    cache.put('both', full)
    const summaries = new Map(full.byHost.summaries)
    summaries.delete('remote')
    cache.put('both', { ...full, byHost: { ...full.byHost, summaries }, missing: ['remote'] })
    cache.clear(null)
    expect(cache.get('both', filters, 1)).toBeNull()
    const last = cache.lastFor('remote', filters, full.today, full.firstDay, null)
    expect(last?.byHost.summaries.get('remote')).toBe(remote)
    expect(last?.byHost.summaries.has(null)).toBe(false)
    expect(cache.lastFor(null, filters, full.today, full.firstDay, null)).toBeNull()
    cache.clear('remote')
    expect(cache.lastFor('remote', filters, full.today, full.firstDay, null)).toBeNull()
  })

  it('keeps offline details through idle cleanup only within the cache budget', () => {
    const { filters, page: current } = useUsageStore.getState()
    const page = current!
    const cache = new UsagePages()
    const summaries = new Map(page.byHost.summaries)
    summaries.delete('remote')
    const partial = { ...page, byHost: { ...page.byHost, summaries }, missing: ['remote'] }
    const last = () => cache.lastFor('remote', filters, page.today, page.firstDay, null)
    cache.put('group', page)
    cache.put('group', partial)
    expect(cache.get('group', filters, 1)).toBeNull()
    cache.canWarm((host) => host === null)
    expect(last()).toBe(page)
    cache.clear('remote')
    expect(last()).toBeNull()

    // Each page fits on its own, but both together exceed the limit.
    const summary: UsageSummary = {
      ...page.summary,
      projects: [{ ...parts(1), agentId: 'codex', project: 'x'.repeat(1_500_000), scratch: false }],
    }
    cache.put('group', { ...page, summary })
    expect(cache.has('group')).toBe(true)
    cache.put('group', { ...partial, summary })
    expect(last()).toBeNull()
    expect(cache.lastFor(null, filters, page.today, page.firstDay, null)?.summary).toBe(summary)
  })

  it('adds the offline reading to fresh answers only for matching ranges', async () => {
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    await loadUsagePage()
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 14 }])
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    const { page, tile } = useUsageStore.getState()
    expect(tile?.todayTokens).toBe(85)
    expect(page?.summary.models[0]?.input).toBe(85)
    expect(page?.byHost.summaries.get('remote')?.days[0]?.input).toBe(71)
    expect(page?.missing).toEqual(['remote'])
    usageChanged(null)
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.missing).toEqual(['remote'])
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(14)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(85)
    setUsageFilters({ range: { kind: '7' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(85)
  })

  it('keeps the same hourly and daily readings when a computer goes offline', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    setUsageFilters({ range: { kind: '1' } })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(HOUR)
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    const { page } = useUsageStore.getState()
    expect(page?.hours?.summary.days[0]?.input).toBe(71)
    expect(page?.summary.days[0]?.input).toBe(71)
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
    usageChanged(null)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(81)
    setOffline(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(81)
    expect(useUsageStore.getState().page?.missing).toEqual([])
  })

  it('prefers the newest host answer over a revisited single-host page', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 98 }])
    useUsageStore.setState({ hostFilter: null })
    await vi.advanceTimersByTimeAsync(0)
    const gate = Promise.withResolvers<void>()
    const answerNow = hostAt.getMockImplementation()!
    hostAt.mockImplementationOnce((...args) => gate.promise.then(() => answerNow(...args)))
    useUsageStore.setState({ hostFilter: 'remote' })
    setOffline(true)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(98)
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(98)
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 83 }])
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(98)
  })

  it('keeps a newer tile when an offline computer has an older matching range', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
    await loadUsagePage()
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 17 }])
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ range: { kind: '7' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(17)
  })

  it('clears a tile without an offline project page at midnight', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    await loadUsagePage()
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ project: '/unread' })
    await vi.advanceTimersByTimeAsync(0)
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({
      page: null,
      preview: null,
      tile: { todayTokens: 71 },
    })
    clockAt('UTC', '2026-12-22T00:01:00Z')
    usageDayTurned(dayOf(Date.now()))
    expect(useUsageStore.getState().tile?.todayTokens).toBeUndefined()
    expect(useUsageStore.getState()).toMatchObject({
      page: null,
      preview: null,
      tile: null,
      loading: false,
    })
  })

  it('never labels yesterday’s offline reading as today', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    setOffline(true)
    usagePageShown(false)
    clockAt('UTC', '2026-12-22T00:01:00Z')
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({ page: null, tile: null, loading: false })
  })

  it('does not report zero for an empty local reading with an unread offline computer', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    setOffline(true)
    setUsageFilters({ scope: 'kettu' })
    await vi.advanceTimersByTimeAsync(0)
    const state = useUsageStore.getState()
    expect(state.page?.missing).toEqual(['remote'])
    expect(state.page?.summary.first).toBeNull()
    expect(state.tile?.todayTokens).toBeUndefined()
    setOffline(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
  })

  it('refreshes the online tile once when switching sources with a model', async () => {
    used.set(null, [{ at: Date.now(), agentId: 'codex', tokens: 10 }])
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    await loadUsagePage()
    setOffline(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(81)
    setUsageFilters({ scope: 'kettu' })
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ model: MODEL })
    await vi.advanceTimersByTimeAsync(0)
    usageChanged(null)
    await vi.advanceTimersByTimeAsync(0)
    hostAt.mockClear()
    setUsageFilters({ scope: 'computer' })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(81)
    expect(reads('usage.summary')).toEqual([null, null])
    const queries = hostAt.mock.calls.filter(([, method]) => method === 'usage.summary')
    expect(queries.map(([, , params]) => params.model)).toEqual([MODEL, undefined])
    expect(queries[1]![2].dayStarts).toHaveLength(31)
  })

  it('keeps the offline tile per source under a project filter', async () => {
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 71 }])
    useUsageStore.setState({ hostFilter: 'remote' })
    await vi.advanceTimersByTimeAsync(0)
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    used.set('remote', [{ at: Date.now(), agentId: 'codex', tokens: 4 }])
    setUsageFilters({ scope: 'kettu' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(4)
    setOffline(true)
    hostAt.mockClear()
    setUsageFilters({ scope: 'computer' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.summary.models[0]?.input).toBe(71)
    expect(useUsageStore.getState().tile?.todayTokens).toBe(71)
    expect(reads('usage.summary')).toEqual([])
  })

  it('restores an offline page and tile only for the selected source', async () => {
    useUsageStore.setState({ hostFilter: 'remote' })
    await loadUsagePage()
    const { page, tile } = useUsageStore.getState()
    expect(page?.filters.scope).toBe('computer')
    expect(tile?.scope).toBe('computer')
    away.remote = true
    setUsageFilters({ scope: 'kettu' })
    expect(useUsageStore.getState()).toMatchObject({ page: null, tile: null })
    useUsageStore.setState({ hostFilter: null })
    useUsageStore.setState({ hostFilter: 'remote' })
    expect(useUsageStore.getState()).toMatchObject({ page: null, tile: null })
    setUsageFilters({ scope: 'computer' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.summary).toEqual(page?.summary)
    expect(useUsageStore.getState().tile).toEqual(tile)
  })

  it('does not leave another source on screen when the new read fails', async () => {
    hostAt.mockRejectedValue(new Error('offline'))
    setUsageFilters({ scope: 'kettu' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState()).toMatchObject({
      page: null,
      tile: null,
      error: expect.stringContaining('offline'),
    })
  })

  it('keeps the last tile of an offline computer when clearing the local record', async () => {
    useUsageStore.setState({ hostFilter: 'remote' })
    await loadUsagePage()
    const previous = useUsageStore.getState().tile
    expect(previous?.key).toBe('remote')
    away.remote = true
    await clearUsageRecord(null)
    await loadUsagePage()
    expect(useUsageStore.getState().tile).toEqual(previous)
    await clearUsageRecord('remote')
    await vi.advanceTimersByTimeAsync(0)
    await loadUsagePage()
    expect(useUsageStore.getState()).toMatchObject({ page: null, tile: null, loading: false })
  })

  it('does not mark another computer fresh when its change is still pending', async () => {
    await vi.advanceTimersByTimeAsync(10_000)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    hostAt.mockClear()
    usageChanged('remote')
    usageChanged(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null])
    usagePageShown(false)
    await vi.advanceTimersByTimeAsync(10_000)
    hostAt.mockClear()
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
  })

  it('allows the next scan on a fresh page reopened during the previous interval', async () => {
    await firstScan()
    usagePageShown(false)
    usagePageShown(true)
    expect(reads('usage.summary')).toEqual([])
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
  })

  it('keeps the automatic interval when the new day requires a whole page', async () => {
    await vi.advanceTimersByTimeAsync(12 * HOUR)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
    hostAt.mockClear()
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(9_999)
    expect(reads('usage.summary')).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(reads('usage.summary')).toEqual(['remote'])
  })

  it('refreshes each unfiltered tile once in change order', async () => {
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    hostAt.mockClear()
    usageChanged('remote')
    usageChanged(null)
    await vi.advanceTimersByTimeAsync(10_000)
    const tiles = hostAt.mock.calls.filter(
      ([, method, params]) => method === 'usage.summary' && !params.project,
    )
    expect(tiles.map(([hostId]) => hostId)).toEqual(['remote', null])
  })

  it('counts the tile from the answer behind the figures under Kettu only', async () => {
    const at = Date.now()
    const answerNow = hostAt.getMockImplementation()!
    // The logs hold more than Kettu ran, so another source would show in the tile.
    hostAt.mockImplementation((id, method, params) =>
      method === 'usage.summary'
        ? Promise.resolve(
            answer(
              [{ at, agentId: 'codex', tokens: params.scope === 'kettu' ? 115 : 143 }],
              params,
            ),
          )
        : answerNow(id, method, params),
    )
    const today = () => {
      const { page, tile, filters } = useUsageStore.getState()
      const days = dayTotals(page!.summary, page!.starts, filters.agent)
      return { page: figures(days, page!.range).tokens, tile: tile!.todayTokens }
    }
    usageChanged(null)
    usageChanged('remote')
    hostAt.mockClear()
    setUsageFilters({ range: { kind: '1' }, scope: 'kettu' })
    await vi.advanceTimersByTimeAsync(0)
    expect(today()).toEqual({ page: 230, tile: 230 })
    const scopes = hostAt.mock.calls.flatMap(([, method, params]) =>
      method === 'usage.summary' ? [params.scope] : [],
    )
    expect(new Set(scopes)).toEqual(new Set(['kettu']))

    // A drill-down narrows the figures and leaves the tile, which still counts the same source.
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    expect(today().tile).toBe(230)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(today().tile).toBe(230)

    setUsageFilters({ scope: 'computer' })
    await vi.advanceTimersByTimeAsync(0)
    expect(today().tile).toBe(286)
  })

  it.each([{ scope: 'kettu' as const }, { project: '/work' }])(
    'reads the tile of a new day beside a slow computer and a busy one (%o)',
    async (filter) => {
      const use = (tokens: number) => {
        for (const id of [null, 'remote']) {
          used.set(id, [...(used.get(id) ?? []), { at: Date.now(), agentId: 'codex', tokens }])
          usageChanged(id)
        }
      }
      use(100)
      setUsageFilters({ range: { kind: '1' } })
      await vi.advanceTimersByTimeAsync(0)
      setUsageFilters(filter)
      await vi.advanceTimersByTimeAsync(0)
      expect(useUsageStore.getState().tile?.todayTokens).toBe(200)
      usagePageShown(false)
      await vi.advanceTimersByTimeAsync(24 * HOUR)
      use(7)

      const answerNow = hostAt.getMockImplementation()!
      hostAt.mockImplementation((id, method, params) => {
        if (id === null) return answerNow(id, method, params) as Promise<unknown>
        const slow = Promise.withResolvers<unknown>()
        setTimeout(() => slow.resolve(answerNow(id, method, params)), 23_000)
        return slow.promise
      })
      usagePageShown(true)
      for (let i = 0; i < 60; i++) {
        usageChanged(null)
        await vi.advanceTimersByTimeAsync(2_000)
      }
      expect(useUsageStore.getState().tile).toMatchObject({
        today: dayOf(Date.now()),
        todayTokens: 14,
      })
    },
  )

  it('keeps changes during a full read and skips a page that has closed', async () => {
    const page = loadUsagePage()
    hostAt.mockClear()
    usageChanged('remote')
    expect(reads('usage.summary')).toEqual([])
    await page
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    usageChanged('remote')
    usagePageShown(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote', 'remote'])
    usagePageShown(true)
    expect(reads('usage.summary')).toEqual(['remote', null, 'remote'])
    await vi.advanceTimersByTimeAsync(0)
  })

  it('paces scan completions in the menu bar and drops pending reads on close', async () => {
    const { createTrayStore, trayController } = await import('@renderer/features/tray/store')
    let receive!: (event: HostEvent) => void
    const appearance = { trayWidgets: [{ kind: 'usage' }] }
    let setScope!: (settings: {
      appearance: typeof appearance
      usage: { fromComputer: boolean }
    }) => void
    const subscribe = () => () => {}
    const status = {
      scanning: null,
      unavailable: false,
      fromComputer: true,
      recordSince: null,
      logs: [],
    }
    const scans = () => {
      const scanning = { files: 1, doneFiles: 0, bytes: 1, doneBytes: 0 }
      receive({ type: 'usage.status', status: { ...status, scanning } })
      receive({ type: 'usage.status', status })
    }
    const summary = vi.fn(async () => ({}))
    const api = {
      settings: {
        get: async () => ({ appearance }),
        onChanged: (listener: typeof setScope) => {
          setScope = listener
          return () => {}
        },
      },
      themes: { get: async () => null, onChanged: subscribe },
      remote: { status: async () => null, onChanged: subscribe },
      island: { status: async () => null, onChanged: subscribe },
      tray: { hostAgents: async () => [], onHostAgentsChanged: subscribe },
      agents: {
        onConnection: subscribe,
        onSilent: subscribe,
        onEvent: (listener: typeof receive) => {
          receive = listener
          return () => {}
        },
        request: async (method: string) => {
          if (method === 'usage.summary') return summary()
          if (method === 'usage.status') return status
          if (method === 'routines.list') return { routines: [] }
          return []
        },
      },
    } as unknown as TrayPanelApi
    const panel = trayController(api, createTrayStore())
    panel.open()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(summary).toHaveBeenCalledTimes(2)
    scans()
    await vi.advanceTimersByTimeAsync(0)
    expect(summary).toHaveBeenCalledTimes(4)
    scans()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(summary).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(summary).toHaveBeenCalledTimes(6)
    panel.refreshUsage()
    await vi.advanceTimersByTimeAsync(0)
    expect(summary).toHaveBeenCalledTimes(8)
    scans()
    await vi.advanceTimersByTimeAsync(0)
    expect(summary).toHaveBeenCalledTimes(10)
    visibility(true)
    scans()
    await vi.advanceTimersByTimeAsync(15_000)
    scans()
    expect(summary).toHaveBeenCalledTimes(10)
    visibility(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(summary).toHaveBeenCalledTimes(12)
    scans()
    setScope({ appearance, usage: { fromComputer: false } })
    await vi.advanceTimersByTimeAsync(0)
    expect(summary).toHaveBeenCalledTimes(14)
    scans()
    await vi.advanceTimersByTimeAsync(0)
    expect(summary).toHaveBeenCalledTimes(16)
    scans()
    panel.close()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(summary).toHaveBeenCalledTimes(16)
  })

  it('slows automatic reads to 60s when unfocused and catches up on focus', async () => {
    setWindowBlurred(true)
    expect(getViewAttention()).toBe('unfocused')
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(59_999)
    expect(hostAt).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])

    // A pending change while unfocused catches up immediately on focus once 10s have passed.
    hostAt.mockClear()
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(hostAt).not.toHaveBeenCalled()
    setWindowBlurred(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])

    // Losing focus extends an active 10s wait out to 60s.
    hostAt.mockClear()
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(3_000)
    setWindowBlurred(true)
    await vi.advanceTimersByTimeAsync(56_999)
    expect(hostAt).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])
  })

  it('slows automatic reads to 10m when away and refreshes immediately on return if changed', async () => {
    // Also exercise the filtered 30-day tile UsageRefresh alongside page and sidebar reads.
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    hostAt.mockClear()

    setUserPresent(false)
    expect(getViewAttention()).toBe('away')
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
    expect(hostAt).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    // One filtered body read + one unfiltered 30-day tile read + one sidebar today read.
    expect(reads('usage.summary')).toEqual(['remote', 'remote'])
    expect(reads('usage.total')).toEqual(['remote'])

    // Data changes 2s later while away, then the user returns 1s later: catches up right away.
    hostAt.mockClear()
    await vi.advanceTimersByTimeAsync(2_000)
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(hostAt).not.toHaveBeenCalled()
    setUserPresent(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote', 'remote'])
    expect(reads('usage.total')).toEqual(['remote'])

    // Returning from away without any changes sends nothing.
    hostAt.mockClear()
    setUserPresent(false)
    await vi.advanceTimersByTimeAsync(30_000)
    setUserPresent(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(hostAt).not.toHaveBeenCalled()

    // Returning from away while hidden still waits until visible, then catches up immediately.
    setUserPresent(false)
    usageChanged('remote')
    visibility(true)
    expect(getViewAttention()).toBe('hidden')
    setUserPresent(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(hostAt).not.toHaveBeenCalled()
    visibility(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote', 'remote'])
    expect(reads('usage.total')).toEqual(['remote'])
  })

  it('keeps manual refreshes, filters, page open, and syncs immediate while unfocused or away', async () => {
    setUserPresent(false)
    usageChanged('remote')
    await syncUsage('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])

    // Sync finishing before usageChanged still flushes that change immediately.
    hostAt.mockClear()
    await syncUsage('remote')
    usageChanged('remote')
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual(['remote'])
    expect(reads('usage.total')).toEqual(['remote'])

    // Filter switch and reopening the page still read immediately while away.
    hostAt.mockClear()
    setUsageFilters({ range: { kind: '30' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
    hostAt.mockClear()
    usageChanged('remote')
    usagePageShown(false)
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads('usage.summary')).toEqual([null, 'remote'])
  })

  it('paces tray panel automatic refreshes when unfocused or away and catches up on return', async () => {
    const { createTrayStore, trayController } = await import('@renderer/features/tray/store')
    let receive!: (event: HostEvent) => void
    const appearance = { trayWidgets: [{ kind: 'usage' }] }
    const subscribe = () => () => {}
    const status = {
      scanning: null,
      unavailable: false,
      fromComputer: true,
      recordSince: null,
      logs: [],
    }
    const scans = () => {
      const scanning = { files: 1, doneFiles: 0, bytes: 1, doneBytes: 0 }
      receive({ type: 'usage.status', status: { ...status, scanning } })
      receive({ type: 'usage.status', status })
    }
    const summary = vi.fn(async () => ({}))
    const api = {
      settings: { get: async () => ({ appearance }), onChanged: subscribe },
      themes: { get: async () => null, onChanged: subscribe },
      remote: { status: async () => null, onChanged: subscribe },
      island: { status: async () => null, onChanged: subscribe },
      tray: { hostAgents: async () => [], onHostAgentsChanged: subscribe },
      agents: {
        onConnection: subscribe,
        onSilent: subscribe,
        onEvent: (listener: typeof receive) => {
          receive = listener
          return () => {}
        },
        request: async (method: string) => {
          if (method === 'usage.summary') return summary()
          if (method === 'usage.status') return status
          if (method === 'routines.list') return { routines: [] }
          return []
        },
      },
    } as unknown as TrayPanelApi
    const panel = trayController(api, createTrayStore())
    try {
      panel.open()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(summary).toHaveBeenCalledTimes(2)

      setWindowBlurred(true)
      scans()
      await vi.advanceTimersByTimeAsync(57_999)
      expect(summary).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(summary).toHaveBeenCalledTimes(4)

      setWindowBlurred(false)
      setUserPresent(false)
      scans()
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
      expect(summary).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(1)
      expect(summary).toHaveBeenCalledTimes(6)

      await vi.advanceTimersByTimeAsync(2_000)
      scans()
      expect(summary).toHaveBeenCalledTimes(6)
      setUserPresent(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(summary).toHaveBeenCalledTimes(8)
    } finally {
      panel.close()
    }
  })

  it('tracks desktop wake input while away and keeps web presence always active', () => {
    const handlers = new Map<string, Set<(event: Event) => void>>()
    const fakeWindow = {
      addEventListener: (type: string, fn: (event: Event) => void) => {
        const set = handlers.get(type) ?? new Set()
        set.add(fn)
        handlers.set(type, set)
      },
      removeEventListener: (type: string, fn: (event: Event) => void) => {
        handlers.get(type)?.delete(fn)
      },
    }
    const fire = (type: string, isTrusted: boolean) => {
      for (const fn of [...(handlers.get(type) ?? [])]) {
        fn({ type, isTrusted } as Event)
      }
    }
    vi.stubGlobal('window', fakeWindow)
    let notifyPresence!: (present: boolean) => void
    const check = vi.fn()
    const stopDesktop = followUserPresence((listener) => {
      notifyPresence = listener
      return () => {}
    }, check)
    try {
      notifyPresence(false)
      expect(getViewAttention()).toBe('away')
      // Untrusted synthetic events never wake away presence.
      fire('pointerdown', false)
      expect(check).not.toHaveBeenCalled()
      fire('pointerdown', true)
      expect(check).toHaveBeenCalledTimes(1)
      // Cooldown prevents flooding IPC on rapid mouse moves.
      fire('pointermove', true)
      expect(check).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(500)
      fire('keydown', true)
      expect(check).toHaveBeenCalledTimes(2)
      // Once present again, input listeners are detached.
      notifyPresence(true)
      expect(getViewAttention()).toBe('active')
      vi.advanceTimersByTime(1_000)
      fire('pointerdown', true)
      expect(check).toHaveBeenCalledTimes(2)
    } finally {
      stopDesktop()
    }

    // Web has no main-process presence subscription and uses only visibility and focus.
    const stopWeb = followUserPresence(undefined)
    try {
      expect(getViewAttention()).toBe('active')
      setWindowBlurred(true)
      expect(getViewAttention()).toBe('unfocused')
      visibility(true)
      expect(getViewAttention()).toBe('hidden')
      visibility(false)
      expect(getViewAttention()).toBe('unfocused')
    } finally {
      stopWeb()
    }
  })

  it('continues warming common ranges when the window loses focus', async () => {
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 0))
    vi.stubGlobal('cancelIdleCallback', clearTimeout)
    const warmedDays = () =>
      hostAt.mock.calls
        .filter(([, method, params]) => method === 'usage.summary' && params?.clock)
        .map(([host, , params]) => [host, Math.round((params.to - params.from) / (24 * HOUR))])

    hostAt.mockClear()
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(401)
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
    ])

    // Losing focus midway keeps warming the remaining common ranges without breaking the chain.
    setWindowBlurred(true)
    expect(getViewAttention()).toBe('unfocused')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
      [null, 30],
      ['remote', 30],
      [null, 90],
      ['remote', 90],
    ])

    // Starting already unfocused warms all non-selected common ranges too.
    setUsageFilters({ scope: 'kettu' })
    await vi.advanceTimersByTimeAsync(0)
    hostAt.mockClear()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
      [null, 30],
      ['remote', 30],
      [null, 90],
      ['remote', 90],
    ])
  })

  it('pauses range warming while away or hidden, resumes the rest once, and cleans up subscriptions', async () => {
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 0))
    vi.stubGlobal('cancelIdleCallback', clearTimeout)
    const warmedDays = () =>
      hostAt.mock.calls
        .filter(([, method, params]) => method === 'usage.summary' && params?.clock)
        .map(([host, , params]) => [host, Math.round((params.to - params.from) / (24 * HOUR))])

    hostAt.mockClear()
    usagePageShown(true)
    await vi.advanceTimersByTimeAsync(401)
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
    ])

    // Going away stops further warming without advancing past the remaining ranges.
    setUserPresent(false)
    expect(getViewAttention()).toBe('away')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
    ])

    // Returning resumes with 30d (after skipping the active 7d range) instead of restarting from 1d.
    setUserPresent(true)
    await vi.advanceTimersByTimeAsync(850)
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
      [null, 30],
      ['remote', 30],
    ])

    // Hiding pauses before 90d; showing again finishes 90d once and stops.
    visibility(true)
    expect(getViewAttention()).toBe('hidden')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
      [null, 30],
      ['remote', 30],
    ])
    visibility(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
      [null, 30],
      ['remote', 30],
      [null, 90],
      ['remote', 90],
    ])

    // Closing the page while waiting for return drops the attention subscription.
    usageChanged(null)
    setUserPresent(false)
    await loadUsagePage()
    hostAt.mockClear()
    usagePageShown(false)
    setUserPresent(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(warmedDays()).toEqual([])

    // Changing filters or reloading the page while away replaces any pending resume subscription.
    usagePageShown(true)
    setUserPresent(false)
    await loadUsagePage()
    setUsageFilters({ scope: 'kettu' })
    await vi.advanceTimersByTimeAsync(0)
    await loadUsagePage()
    hostAt.mockClear()
    setUserPresent(true)
    await vi.advanceTimersByTimeAsync(2_000)
    const scopes = hostAt.mock.calls
      .filter(([, method, params]) => method === 'usage.summary' && params?.clock)
      .map(([, , params]) => params.scope)
    expect(scopes).toEqual(['kettu', 'kettu', 'kettu', 'kettu', 'kettu', 'kettu'])
    expect(warmedDays()).toEqual([
      [null, 1],
      ['remote', 1],
      [null, 30],
      ['remote', 30],
      [null, 90],
      ['remote', 90],
    ])
  })
})

describe("an account's usage (#9585)", () => {
  const start = Date.parse('2026-12-21T09:00:00Z')
  const window = windowFrom(start)
  const here: UsagePlace = { hostId: null, agentId: 'codex' }
  const there: UsagePlace = { hostId: 'remote', agentId: 'codex' }

  it('tracks the answering computer and the last failed attempt on fallback', async () => {
    const attempts: UsagePlace[] = []
    const record = (way: UsagePlace) => attempts.push(way)
    hostAt.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
    await readLimitsThrough([there, here], { force: true }, record)
    expect(attempts).toEqual([there, here])

    attempts.length = 0
    hostAt.mockRejectedValueOnce(new Error('first')).mockRejectedValueOnce(new Error('proxy'))
    await expect(readLimitsThrough([here, there], undefined, record)).rejects.toThrow('proxy')
    expect(attempts).toEqual([here, there])
  })

  beforeEach(() => {
    clockAt('UTC', '2026-12-21T12:00:00Z')
    used.set(null, [{ at: start + HOUR, agentId: 'codex', tokens: 100 }])
    used.set('remote', [{ at: start + HOUR, agentId: 'codex', tokens: 900 }])
  })

  it('leaves out another account under the same agent id on another computer', async () => {
    const a = await open([here], window)
    expect([a.tokens, a.models]).toEqual([100, [100]])
    expect(a.json.totals.tokens).toBe(100)
    expect(a.json.breakdowns.models.map((row) => row.tokens)).toEqual([100])
    expect(a.json.breakdowns.projects.map((row) => row.tokens)).toEqual([100])
    expect(a.json.series.points.reduce((sum, point) => sum + point.tokens, 0)).toBe(100)
    expect(a.json.timeOfDay.reduce((sum, hour) => sum + hour.tokens, 0)).toBe(100)
    expect(a.csv).toContain('summary,Computers')
    expect(a.csv).not.toContain('900')
    expect(a.csv).not.toContain('1000')

    const b = await open([there], windowFrom(start))
    expect([b.tokens, b.models]).toEqual([900, [900]])
  })

  it('counts every computer and agent the account is signed in on, and no others', async () => {
    used.get('remote')!.push({ at: start + HOUR, agentId: 'codex~work' as AgentId, tokens: 7 })
    used.get(null)!.push({ at: start + HOUR, agentId: 'codex~work' as AgentId, tokens: 5000 })
    expect((await open([here, there], window)).tokens).toBe(1000)

    // Both ids are used on both computers; only the pairs tell the accounts apart.
    moveUsageAccount([here, { hostId: 'remote', agentId: 'codex~work' as AgentId }])
    expect([shown().tokens, shown().json.totals.tokens]).toEqual([107, 107])
  })
})

describe('a computer that answers in part (#9792)', () => {
  const start = Date.parse('2026-12-21T09:00:00Z')
  const here: UsagePlace = { hostId: null, agentId: 'codex' }
  const there: UsagePlace = { hostId: 'remote', agentId: 'codex' }

  /** Fails the remote computer's reads that `fails` picks, by the boundaries they ask for. */
  const failing = (fails: (params: HostParams<'usage.summary'>) => boolean) => {
    const answering = hostAt.getMockImplementation()!
    hostAt.mockImplementation(
      (hostId: string | null, method: string, params: HostParams<'usage.summary'>) =>
        hostId === 'remote' && fails(params)
          ? Promise.reject(new Error('timed out'))
          : (answering(hostId, method, params) as Promise<UsageSummary>),
    )
    return () => hostAt.mockImplementation(answering)
  }

  beforeEach(() => {
    clockAt('UTC', '2026-12-21T12:00:00Z')
    used.set(null, [{ at: start + HOUR, agentId: 'codex', tokens: 100 }])
    used.set('remote', [{ at: start + HOUR, agentId: 'codex', tokens: 900 }])
  })

  it('leaves it out of every figure when its combined window read fails', async () => {
    const recover = failing((params) => !!params.clock)
    const remote = await open([there], windowFrom(start))
    expect([remote.missing, remote.unread]).toEqual([['remote'], true])
    expect(remote.json).toMatchObject({
      missingComputers: ['remote'],
      totals: null,
      breakdowns: null,
      series: null,
      timeOfDay: null,
    })
    expect(remote.csv.trim().split('\r\n').slice(1)).toEqual([
      expect.stringMatching(/^missing_computer,remote,[^,]+,+$/),
    ])

    const both = await open([here, there], windowFrom(start))
    expect([both.missing, both.unread, both.tokens, both.models]).toEqual([
      ['remote'],
      false,
      100,
      [100],
    ])
    expect(both.json.missingComputers).toEqual(['remote'])
    expect(both.json.totals.tokens).toBe(100)
    expect(both.json.breakdowns.models.map((row) => row.tokens)).toEqual([100])
    expect(both.csv).toContain('missing_computer,remote')

    // An account that is not on it lacks nothing.
    const local = await open([here], windowFrom(start))
    expect([local.missing, local.unread, local.tokens]).toEqual([[], false, 100])

    recover()
    await open([there], windowFrom(start))
    await loadUsagePage()
    const again = shown()
    expect([again.missing, again.unread, again.tokens, again.models]).toEqual([
      [],
      false,
      900,
      [900],
    ])
    expect(again.json.missingComputers).toEqual([])
    expect(again.json.totals.tokens).toBe(900)
  })

  it('does not give nothing for an account whose computer is away', async () => {
    away.remote = true
    const remote = await open([there], windowFrom(start))
    expect([remote.missing, remote.unread, remote.json.totals]).toEqual([['remote'], true, null])
  })

  it('sets the time before against the same computers', async () => {
    const yesterday = start - 24 * HOUR
    used.get(null)!.push({ at: yesterday, agentId: 'codex', tokens: 10 })
    used.get('remote')!.push({ at: yesterday, agentId: 'codex', tokens: 90 })
    failing((params) => params.dayStarts.includes(Date.parse('2026-12-20T12:15:00Z')))
    setUsageFilters({ range: { kind: '1' }, scope: 'kettu' })
    await vi.waitFor(() => expect(useUsageStore.getState().page?.filters.scope).toBe('kettu'))
    const { missing, summary, sameTime } = useUsageStore.getState().page!
    expect(missing).toEqual(['remote'])
    expect(summary.models.map((row) => row.input)).toEqual([100])
    expect(sameTime!.days.map((row) => row.input)).toEqual([10])
  })
})

describe('the days of a plan window (#9586)', () => {
  const here: UsagePlace = { hostId: null, agentId: 'codex' }
  const days = async (startsAt: string, usedAt: readonly string[], length?: number) => {
    used.set(
      null,
      usedAt.map((at) => ({ at: Date.parse(at), agentId: 'codex', tokens: 100 })),
    )
    const { json } = await open([here], windowFrom(Date.parse(startsAt), length))
    const { days, activeDays } = json.totals
    return { days, activeDays, unit: json.series.unit, points: json.series.points.length }
  }

  it('counts the local dates it touches, not its hours', async () => {
    clockAt('Asia/Shanghai', '2026-12-21T13:00:00+08:00')
    expect(
      await days('2026-12-21T09:00:00+08:00', [
        '2026-12-21T09:30:00+08:00',
        '2026-12-21T11:30:00+08:00',
      ]),
    ).toEqual({ days: 1, activeDays: 1, unit: 'hour', points: 5 })
  })

  it('counts both dates of one over midnight, by the clocks of this computer', async () => {
    const start = '2026-12-20T22:00:00+08:00'
    const usedAt = ['2026-12-20T23:30:00+08:00', '2026-12-21T01:30:00+08:00']
    clockAt('Asia/Shanghai', '2026-12-21T02:00:00+08:00')
    expect(await days(start, usedAt)).toMatchObject({ days: 2, activeDays: 2 })
    expect(await days(start, usedAt.slice(1))).toMatchObject({ days: 2, activeDays: 1 })
    // The same moments fall on one date where it is still the afternoon.
    clockAt('Europe/London', '2026-12-20T18:00:00Z')
    expect(await days(start, usedAt)).toMatchObject({ days: 1, activeDays: 1 })
    // One that resets at midnight has nothing of the next date.
    clockAt('Asia/Shanghai', '2026-12-20T23:00:00+08:00')
    expect(await days('2026-12-20T19:00:00+08:00', usedAt.slice(0, 1))).toMatchObject({ days: 1 })
  })

  it('counts a date once when the clocks change on it', async () => {
    clockAt('America/New_York', '2026-11-01T03:00:00-05:00')
    expect(
      await days('2026-11-01T00:00:00-04:00', [
        '2026-11-01T01:30:00-04:00',
        '2026-11-01T01:30:00-05:00',
      ]),
    ).toEqual({ days: 1, activeDays: 1, unit: 'hour', points: 5 })
    clockAt('America/New_York', '2026-03-08T04:00:00-04:00')
    expect(
      await days('2026-03-07T23:00:00-05:00', [
        '2026-03-07T23:30:00-05:00',
        '2026-03-08T03:30:00-04:00',
      ]),
    ).toEqual({ days: 2, activeDays: 2, unit: 'hour', points: 5 })
  })

  it('counts the dates of a week that starts within a day', async () => {
    clockAt('America/New_York', '2026-11-03T12:00:00-05:00')
    expect(
      await days('2026-10-28T10:00:00-04:00', ['2026-10-28T11:00:00-04:00'], 7 * 24 * HOUR),
    ).toEqual({ days: 8, activeDays: 1, unit: 'day', points: 8 })
  })
})
