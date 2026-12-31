// One account's usage must never be shown or exported as another's, and an export's day counts must
// be days: the real store, merge, figures and export over made-up answers from two computers.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, HostParams } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import type { TrayPanelApi } from '@shared/tray'
import type { TokenParts, UsageSummary } from '@shared/usage'

interface Used {
  at: number
  agentId: AgentId
  tokens: number
}

const { used, away, hostAt } = vi.hoisted(() => ({
  used: new Map<string | null, Used[]>(),
  away: { remote: false },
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
vi.mock('./view', () => ({
  THIS_COMPUTER: 'this',
  useViewStore: { getState: () => ({ hostFilter: null }), subscribe: () => () => {} },
}))
vi.mock('./hosts', () => ({
  isAway: () => false,
  otherHosts: () => [{ id: 'remote', connection: { state: away.remote ? 'offline' : 'online' } }],
  shownHosts: (_: unknown, filter: string | null) =>
    filter === 'remote' ? ['remote'] : [null, 'remote'],
  useHostsStore: { getState: () => ({}), subscribe: () => () => {} },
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
  reimportUsage,
  setUsageFilters,
  syncUsage,
  usageChanged,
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
    days: counted.map((row) => ({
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
  await vi.waitFor(() => expect(useUsageStore.getState().page?.filters.range).toBe(window))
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
  used.clear()
  away.remote = false
  useUsageStore.setState(useUsageStore.getInitialState(), true)
  hostAt.mockImplementation(
    (hostId: string | null, _method: string, params: HostParams<'usage.summary'>) =>
      Promise.resolve(answer(used.get(hostId) ?? [], params)),
  )
})

afterEach(() => {
  vi.useRealTimers()
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

describe('usage changes across computers', () => {
  let stop: () => void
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
    stop = followUsageHosts()
    useUsageStore.setState((s) => ({ filters: { ...s.filters, range: { kind: '7' } } }))
    usagePageShown(true)
    await loadToday()
    await vi.advanceTimersByTimeAsync(0)
    expect(useUsageStore.getState().page?.filters.range.kind).toBe('7')
    hostAt.mockClear()
  })

  afterEach(() => {
    usagePageShown(false)
    stop()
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
    expect(useUsageStore.getState().page).toBe(page)
    expect(useUsageStore.getState().tile).toBe(tile)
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

  it('refreshes the shared unfiltered tile once when both computers change', async () => {
    setUsageFilters({ project: '/work' })
    await vi.advanceTimersByTimeAsync(0)
    hostAt.mockClear()
    usageChanged('remote')
    usageChanged(null)
    await vi.advanceTimersByTimeAsync(10_000)
    const tiles = hostAt.mock.calls.filter(
      ([, method, params]) => method === 'usage.summary' && !params.project,
    )
    expect(tiles.map(([hostId]) => hostId)).toEqual([null, 'remote'])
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

  // The hours are asked for without the hours of the day, which only the main read has.
  for (const [name, fails] of [
    ['hours', (params: HostParams<'usage.summary'>) => !params.clock],
    ['main summary', (params: HostParams<'usage.summary'>) => !!params.clock],
  ] as const) {
    it(`leaves it out of every figure when its ${name} fail`, async () => {
      const recover = failing(fails)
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
  }

  it('does not give nothing for an account whose computer is away', async () => {
    away.remote = true
    const remote = await open([there], windowFrom(start))
    expect([remote.missing, remote.unread, remote.json.totals]).toEqual([['remote'], true, null])
  })

  it('sets the time before against the same computers', async () => {
    const yesterday = start - 24 * HOUR
    used.get(null)!.push({ at: yesterday, agentId: 'codex', tokens: 10 })
    used.get('remote')!.push({ at: yesterday, agentId: 'codex', tokens: 90 })
    failing((params) => params.to <= Date.parse('2026-12-21T00:00:00Z'))
    setUsageFilters({ range: { kind: '1' }, scope: 'kettu' })
    await vi.waitFor(() => expect(useUsageStore.getState().page?.filters.scope).toBe('kettu'))
    const { missing, summary, sameTime } = useUsageStore.getState().page!
    expect(missing).toEqual(['remote'])
    expect(summary.models.map((row) => row.input)).toEqual([100])
    expect(sameTime!.models.map((row) => row.input)).toEqual([10])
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
