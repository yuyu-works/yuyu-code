import { useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { UsagePages, pageKey, unchanged } from './usage-pages'
import { dailyPreview, readPeriods } from './usage-range'
import { CONTEXT_REFRESH_MS, contextKey, type ContextReport } from '@shared/context'
export type { ContextReport } from '@shared/context'
import type { ResetSpendCode } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import type { UsageScope, UsageStatus, UsageSummary, UsageTotal } from '@shared/usage'
import {
  addDays,
  clockZones,
  comparison,
  dayOf,
  dayStarts,
  dayTotals,
  firstDayOfWeek,
  heatmapRange,
  hourStarts,
  oneDay,
  rangeNearWindow,
  rangeOf,
  TILE_SPARK_DAYS,
  usageTileStats,
  windowUnit,
  type AgentFilter,
  type Comparison,
  type DayRange,
  type Generations,
  type Metric,
  type RangeChoice,
  type UsageTileStats,
  type WindowChoice,
} from '@renderer/features/usage/model'
import { costsOf, type Amount } from '@shared/usage-currency'
import { mergeSummaries } from '@shared/usage-merge'
import type { HostSummaries, UsagePlace } from '@renderer/features/usage/merge'
import { errorMessage, host, hostAt } from '@renderer/lib/host'
import { currentLocale } from '@renderer/lib/i18n'
import { limitWays, type HostAgentList, type LimitWay } from '@renderer/lib/plan-readings'
import { readJson, writeJson } from '@renderer/lib/storage'
import { UsageRefresh, type UsageReadKind } from '@renderer/lib/usage-refresh'
import { getViewAttention, subscribeViewAttention } from '@renderer/lib/view-attention'
import {
  isUsagePageFresh,
  shouldAutoSyncHost,
  USAGE_SYNC_FRESH_MS,
  USAGE_VISIT_FRESH_MS,
  type UsagePageFreshnessInput,
} from '@renderer/lib/usage-freshness'
import { agentsOn, listedAgents, useAgentsStore } from './agents'
import { useAgentProvidersStore, withOfficialDisabledAgents } from './agent-providers'

export {
  isUsagePageFresh,
  shouldAutoSyncHost,
  USAGE_SYNC_FRESH_MS,
  USAGE_VISIT_FRESH_MS,
  type UsagePageFreshnessInput,
}
import { otherHosts, shownHosts, useHostsStore, type OtherHost } from './hosts'
import { useSettingsStore } from './settings'
import { openUsage, THIS_COMPUTER, useViewStore } from './view'
import type { WindowHost } from './window-host'

/** What the usage page shows; kept while the app runs, back to the defaults on launch. */
export interface UsageFilters {
  /** What the figures count: tokens, requests (turns under Kettu only), or cost. */
  metric: Metric
  agent: AgentFilter
  range: RangeChoice
  scope: UsageScope
  /** Selected model id ('' for unknown model), or null for all models. */
  model: string | null
  /** Selected project path ('' for no project / scratch), or null for all projects. */
  project: string | null
}

/** The page's figures, with the days they were read for. */
export interface UsagePage {
  /** The hosts they were read for, as `usageKey` names them. */
  key: string
  /** The range, source and drill-down filters they were read for. */
  filters: Pick<UsageFilters, 'range' | 'scope' | 'model' | 'project'>
  /** The `figures` generation of the range and source they were read for. */
  generation: number
  today: number
  firstDay: number
  /** The day starts the summary's `day` indexes into, plus the end of the last day. */
  starts: number[]
  range: DayRange
  summary: UsageSummary
  /** Each host's agents with usage in the range, by host id, '' for this computer. */
  used: Record<string, AgentId[]>
  /**
   * The sums its trend is drawn from when they are not the days': a one-day range's per hour, a
   * plan window's per hour or per part of a day; null for a range of days.
   */
  hours: { unit: 'hour' | 'day'; starts: number[]; summary: UsageSummary } | null
  /** What the summary's hours of the day cover: the range, or the last 30 days for one by hour. */
  clock: DayRange
  /** What the figures are set against; the days before the range are among `starts`. */
  compare: Comparison
  /** Yesterday up to the time it was read, when today is set against it. */
  sameTime: UsageSummary | null
  /** The answers it adds up, for narrowing it to one account's computers. */
  byHost: HostSummaries
  /** Computers without a fresh answer. Mixed totals may include their last matching reading. */
  missing: (string | null)[]
  /** None of its computers answered, so its figures are unknown rather than nothing. */
  unread: boolean
}

/** Days the hours of the day cover when the range is one day, whose trend is by hour already. */
export const CLOCK_DAYS = 30

/** 分解卡片的分组维度。 */
export type UsageBreakdownGrouping = 'model' | 'project' | 'agent' | 'type'

/** 趋势图图例中被用户手动隐藏的 Agent 集合（按绘制序列标识对齐）。 */
export interface UsageTrendLegendState {
  drawn: string
  hidden: readonly AgentId[]
}

/** 用量页运行期 UI 状态（分解卡片分组/展开、趋势图图例与滚动位置，非持久化）。 */
export interface UsageUiState {
  breakdownGrouping: UsageBreakdownGrouping
  breakdownExpanded: boolean
  trendLegend: UsageTrendLegendState
  scrollTop: number
}

export const DEFAULT_USAGE_UI: UsageUiState = {
  breakdownGrouping: 'model',
  breakdownExpanded: false,
  trendLegend: { drawn: '', hidden: [] },
  scrollTop: 0,
}

export type UsageViewMode = 'usage' | 'quota'

/** Account chip shown in the Usage toolbar after jumping from a plan-quota card. */
export interface UsageAccountChip {
  /** The account's card on the plan-quota view. */
  card: string
  name: string
  tier: string | null
  agentId: AgentId
  hostId: string | null
  /** Every agent and computer the account is signed in on, which its figures are kept to. */
  places: readonly UsagePlace[]
}

/** A chosen plan window that is over, followed until the account's next one starts. */
export type AwaitedWindow = Pick<WindowChoice, 'card' | 'window' | 'resetsAt'>

/**
 * The Usage summary tile's figures, of the page's computers and source whatever its other filters,
 * so that both give one day the same total.
 */
export interface UsageTileSnapshot extends UsageTileStats {
  unavailable?: true
  key: string
  scope: UsageScope
  /** The day they were read on, no longer today once midnight has passed. */
  today: number
}

const USAGE_VIEW_STORAGE = 'usage-page-view'

function readUsageView(): UsageViewMode {
  return readJson<unknown>(USAGE_VIEW_STORAGE, 'usage') === 'quota' ? 'quota' : 'usage'
}

/** A report read on demand. */
export interface ReadContextReport extends ContextReport {
  /** The usage the last finished read was for, which the count it gave need not equal. */
  asked?: string
}

interface UsageStore {
  /** Each session's last context breakdown. */
  context: Record<string, ReadContextReport>
  status: UsageStatus | null
  /** Today's tokens on the window's hosts, for the sidebar; null until read. */
  today: number | null
  /** Today's estimated cost, an amount per currency; none until read, or without a price. */
  todayCosts: readonly Amount[]
  /** Computers contributing an earlier reading to the sidebar. */
  todayCached: { hostId: string | null; readAt: number }[]
  /** Active view on the Usage page, remembered across visits. */
  view: UsageViewMode
  /** Active account badge when filtering usage from a plan-quota card. */
  accountChip: UsageAccountChip | null
  /** The plan window the range goes back to once it starts; null when none was left behind. */
  awaitedWindow: AwaitedWindow | null
  /** What the Usage summary tile shows. */
  tile: UsageTileSnapshot | null
  /** Computers whose tile reading is still waiting for a fresh answer. */
  tileMissing: (string | null)[]
  /** Computers whose tile is being read now, once for each read. */
  tileReading: (string | null)[]
  filters: UsageFilters
  /** 用量页独立的本地设备筛选状态（null 表示全部电脑，THIS_COMPUTER 表示本机，或远程主机 ID）。 */
  hostFilter: string | null
  /** 用量页非持久化 UI 状态，切去其他会话再切回时保留。 */
  ui: UsageUiState
  /** How many times the filters have changed; the page carries `figures` once its figures arrive. */
  generations: Generations
  page: UsagePage | null
  preview: UsagePage | null
  loading: boolean
  error: string | null
  clearSession(sessionId: string): void
}

export const DEFAULT_FILTERS: UsageFilters = {
  metric: 'tokens',
  agent: 'all',
  range: { kind: '1' },
  scope: 'computer',
  model: null,
  project: null,
}

export const useUsageStore = create<UsageStore>()(() => ({
  context: {},
  status: null,
  today: null,
  todayCosts: [],
  todayCached: [],
  view: readUsageView(),
  accountChip: null,
  awaitedWindow: null,
  tile: null,
  tileMissing: [],
  tileReading: [],
  filters: DEFAULT_FILTERS,
  hostFilter: null,
  ui: DEFAULT_USAGE_UI,
  generations: { agent: 0, figures: 0 },
  page: null,
  preview: null,
  loading: false,
  error: null,
  clearSession(sessionId) {
    clearSessionContext(sessionId)
  },
}))

export function openPlanQuota(): void {
  setUsageView('quota')
  openUsage()
}

/** Switches between the usage statistics view and the plan-quota view, remembering the choice. */
export function setUsageView(view: UsageViewMode): void {
  writeJson(USAGE_VIEW_STORAGE, view)
  if (useUsageStore.getState().view === view) return
  useUsageStore.setState({ view })
}

/** The range once its account is no longer the one shown: a plan window belongs to its account. */
function withoutWindow(range: RangeChoice): RangeChoice {
  return range.kind === 'window' ? { kind: rangeNearWindow(range) } : range
}

/**
 * Jumps from a plan-quota card to the usage view filtered to that account's places, over one of its
 * plan windows when given.
 */
export function openUsageAccount(chip: UsageAccountChip, window?: WindowChoice): void {
  const agent = agentsOfPlaces(chip.places)
  writeJson(USAGE_VIEW_STORAGE, 'usage')
  const { filters, generations } = useUsageStore.getState()
  const before = filters.range
  const range = window ?? withoutWindow(before)
  const read = range !== before
  useUsageStore.setState((s) => ({
    view: 'usage',
    accountChip: chip.places.length > 0 ? chip : null,
    awaitedWindow: null,
    filters: { ...s.filters, agent, range },
    ...(read && selectedPage({ ...filters, agent, range }, generations.figures + 1)),
    generations: {
      agent: s.generations.agent + 1,
      figures: s.generations.figures + (read ? 1 : 0),
    },
  }))
  if (read) scheduleSelection()
}

function agentsOfPlaces(places: readonly UsagePlace[]): AgentFilter {
  const unique = [...new Set(places.map((place) => place.agentId))]
  return unique.length === 0 ? 'all' : unique.length === 1 ? unique[0]! : unique
}

/** The account shown is now signed in elsewhere, or other computers are shown: counts it there. */
export function moveUsageAccount(places: readonly UsagePlace[]): void {
  const { accountChip } = useUsageStore.getState()
  if (!accountChip || places.length === 0) return
  const key = (list: readonly UsagePlace[]) =>
    JSON.stringify(list.map(({ hostId, agentId }) => [hostId, agentId]))
  if (key(places) === key(accountChip.places)) return
  useUsageStore.setState((s) => ({
    accountChip: { ...accountChip, places },
    filters: { ...s.filters, agent: agentsOfPlaces(places) },
    generations: { ...s.generations, agent: s.generations.agent + 1 },
  }))
}

/** The chosen plan window is over: shows a range of days near its length until the next starts. */
export function awaitUsageWindow({ card, window, startsAt, resetsAt }: WindowChoice): void {
  setUsageFilters({ range: { kind: rangeNearWindow({ startsAt, resetsAt }) } })
  useUsageStore.setState({ awaitedWindow: { card, window, resetsAt } })
}

/** Stops following a plan window whose account is no longer the one shown. */
export function forgetAwaitedWindow(): void {
  useUsageStore.setState({ awaitedWindow: null })
}

/** 更新用量页运行期 UI 状态（分解卡片维度、展开态、趋势图例与滚动位置）。 */
export function setUsageUi(patch: Partial<UsageUiState>): void {
  useUsageStore.setState((s) => ({ ui: { ...s.ui, ...patch } }))
}

/** 更新用量页独立的本地设备筛选状态，不影响侧边栏与窗口全局主机范围。 */
export function setUsageHostFilter(hostFilter: string | null): void {
  if (useUsageStore.getState().hostFilter === hostFilter) return
  useUsageStore.setState({ hostFilter })
}

let nextContextRequest = 0
const contextInFlight = new Map<string, number>()
/** When each session's last read began, then ended. */
const contextReadAt = new Map<string, number>()

function setReport(sessionId: string, report: ReadContextReport): void {
  useUsageStore.setState((s) => ({ context: { ...s.context, [sessionId]: report } }))
}

/** Drops a session's cached context breakdown and invalidates any in-flight context read. */
export function clearSessionContext(sessionId: string): void {
  contextInFlight.delete(sessionId)
  contextReadAt.delete(sessionId)
  useUsageStore.setState((s) => {
    if (!(sessionId in s.context)) return s
    const context = { ...s.context }
    delete context[sessionId]
    return { context }
  })
}

/** Whether a finished read was for `key`, whatever count it gave. */
export const answersContext = (report: ReadContextReport | undefined, key: string): boolean =>
  report !== undefined && (report.key === key || report.asked === key)

/** How long until a session's context may be read again without someone asking for it. */
export function contextReadWait(sessionId: string): number {
  const at = contextReadAt.get(sessionId)
  return at === undefined ? 0 : Math.max(0, at + CONTEXT_REFRESH_MS - Date.now())
}

/** Reads a report on demand for hosts without a pushed snapshot, or retries a stale snapshot. */
export function loadContext(sessionId: string, key: string, force = false): void {
  const current = useUsageStore.getState().context[sessionId]
  const fresh = contextReadWait(sessionId) > 0
  if (
    current &&
    (current.loading || (!force && fresh && answersContext(current, key) && !current.error))
  )
    return
  contextReadAt.set(sessionId, Date.now())
  const requestId = ++nextContextRequest
  contextInFlight.set(sessionId, requestId)
  // What the last read gave stays as it was until this one ends, its failure included.
  setReport(sessionId, {
    ...(current ?? { key: '', breakdown: null, error: null }),
    loading: true,
  })
  host('sessions.context', { sessionId })
    .then((breakdown) => {
      if (contextInFlight.get(sessionId) !== requestId) return
      contextInFlight.delete(sessionId)
      contextReadAt.set(sessionId, Date.now())
      setReport(sessionId, {
        key: breakdown ? contextKey(breakdown) : key,
        asked: key,
        breakdown,
        loading: false,
        error: null,
      })
    })
    .catch((error: unknown) => {
      if (contextInFlight.get(sessionId) !== requestId) return
      contextInFlight.delete(sessionId)
      contextReadAt.set(sessionId, Date.now())
      setReport(sessionId, {
        key,
        asked: key,
        breakdown: current?.breakdown ?? null,
        loading: false,
        error: errorMessage(error),
      })
    })
}

/** Asks the agent for the current use of its plan limits; they arrive in its status. */
export function refreshLimits(
  agentId: AgentId,
  hostId: string | null = null,
  options?: { force?: boolean },
): Promise<void> {
  return hostAt(hostId, 'agents.refreshLimits', {
    agentId,
    ...(options?.force ? { force: true } : {}),
  })
}

/**
 * Refreshes configured OpenCode agents' provider usage on network reconnect or window focus so
 * failed or empty readings recover automatically without visiting Settings > Agents > Providers.
 */
export function refreshOpenCodeLimits(options?: {
  force?: boolean
  onlyWhenNeedsRecovery?: boolean
  includeRemote?: boolean
  hostIds?: readonly (string | null)[]
}): void {
  const state = useAgentsStore.getState()
  const hosts: readonly (string | null)[] =
    options?.hostIds ??
    (options?.includeRemote
      ? [null, ...otherHosts(useHostsStore.getState()).map((h) => h.id)]
      : [null])
  for (const hostId of hosts) {
    if (!reachable(hostId)) continue
    for (const agent of listedAgents(agentsOn(state, hostId))) {
      if (
        agent.harnessId !== 'opencode' ||
        agent.registered === false ||
        agent.disabled ||
        (agent.state !== 'ready' && agent.state !== 'available')
      ) {
        continue
      }
      if (options?.onlyWhenNeedsRecovery) {
        const needsRecovery =
          agent.providersError !== null ||
          (agent.providers?.length ?? 0) === 0 ||
          agent.providers?.some((provider) => provider.usage?.state === 'error') === true ||
          (agent.account !== null && agent.limits.length === 0)
        if (!needsRecovery) continue
      }
      void refreshLimits(agent.id, hostId, { force: options?.force }).catch(() => {})
    }
  }
}

/** Spends one of an account's reset credits through `hostId`'s agent; it cannot be undone. */
export function spendReset(
  hostId: string | null,
  agentId: AgentId,
  creditId: string,
  requestId: string,
): Promise<{ code: ResetSpendCode }> {
  return hostAt(hostId, 'agents.spendReset', { agentId, creditId, requestId })
}

/** What reads every plan limit this window knows of, by card key, each account once. */
export function planLimitWays(
  isReachable: (hostId: string | null) => boolean = reachable,
  options?: { force?: boolean },
): Map<string, LimitWay[]> {
  const state = useAgentsStore.getState()
  const providersByHost = useAgentProvidersStore.getState().byHost
  const hosts = [null, ...otherHosts(useHostsStore.getState()).map((h) => h.id)]
  return limitWays(
    hosts.map((hostId) => ({
      hostId,
      agents: withOfficialDisabledAgents(
        listedAgents(agentsOn(state, hostId)),
        providersByHost,
        hostId,
      ),
    })),
    isReachable,
    options,
  )
}

/** Reads a card's limits through the first of `ways` that answers; rejects as the last one did. */
export async function readLimitsThrough(
  ways: readonly LimitWay[],
  options?: { force?: boolean },
  onAttempt?: (way: LimitWay) => void,
): Promise<void> {
  let error: unknown = new Error('No host to read the plan limits through')
  for (const way of ways) {
    onAttempt?.(way)
    try {
      await refreshLimits(way.agentId, way.hostId, options)
      return
    } catch (failed) {
      error = failed
    }
  }
  throw error
}

const ALL_SCOPE_KEY = 'all'

/**
 * 解析用量页当前生效的主机选择键：
 * - 无远程主机时恒为本机（null）；
 * - 筛选落在单台主机（本机或仍在列表中的远程主机）时返回该主机（null 或 hostId）；
 * - 其余情况（默认 null 或被移除主机安全回退）返回 `'all'`（全部电脑）。
 */
export function resolveUsageHostKey(
  hosts: readonly OtherHost[],
  filter: string | null,
): string | null {
  if (hosts.length === 0) return null
  const shown = shownHosts(hosts, filter)
  return shown.length === 1 ? shown[0]! : ALL_SCOPE_KEY
}

/** 仅当已选中的远程主机从主机列表中移除时安全回退为 null（全部电脑），本机与已知主机保持不变。 */
export function pruneUsageHostFilter(
  hosts: readonly OtherHost[],
  filter: string | null,
): string | null {
  if (filter === null || filter === THIS_COMPUTER) return filter
  return hosts.some((host) => host.id === filter) ? filter : null
}

/** 根据用量页当前生效键计算对应的离线远程主机；本机、全部电脑或在线主机均返回 null。 */
export function resolveUsageHostAway(
  hosts: readonly OtherHost[],
  filter: string | null,
): OtherHost | null {
  const key = resolveUsageHostKey(hosts, filter)
  if (key === null || key === ALL_SCOPE_KEY) return null
  const matched = hosts.find((host) => host.id === key)
  return matched && matched.connection.state !== 'online' ? matched : null
}

export function useUsageHostKey(): string | null {
  const filter = useUsageStore((s) => s.hostFilter)
  return useHostsStore((s) => resolveUsageHostKey(otherHosts(s), filter))
}

/** 用量页当前筛选的主机范围：单台主机（null 为本机）或全部电脑。 */
export function useUsageHost(): WindowHost {
  const key = useUsageHostKey()
  return key === ALL_SCOPE_KEY ? { kind: 'all' } : { kind: 'one', hostId: key }
}

/** 用量页当前筛选范围内各主机的已启用 Agent 列表，本机（null）在前。 */
export function useUsageHostAgents(): HostAgentList[] {
  const key = useUsageHostKey()
  const others = useHostsStore(useShallow((s) => otherHosts(s).map((h) => h.id)))
  const ids = useMemo(() => (key === ALL_SCOPE_KEY ? [null, ...others] : [key]), [key, others])
  const lists = useAgentsStore(useShallow((s) => ids.map((id) => agentsOn(s, id))))
  const providersByHost = useAgentProvidersStore((s) => s.byHost)
  return useMemo(
    () =>
      ids.map((hostId, index) => ({
        hostId,
        agents: withOfficialDisabledAgents(listedAgents(lists[index]!), providersByHost, hostId),
      })),
    [ids, lists, providersByHost],
  )
}

/** 当用量页聚焦到单台已断开连接的远程主机时返回该主机信息，其余情况返回 null。 */
export function useUsageHostAway(): OtherHost | null {
  const filter = useUsageStore((s) => s.hostFilter)
  return useHostsStore((s) => resolveUsageHostAway(otherHosts(s), filter))
}

/** 用量页当前筛选覆盖的主机列表，本机（null）在前：选中的单台主机，或全部电脑。 */
export function usageHosts(): (string | null)[] {
  return shownHosts(otherHosts(useHostsStore.getState()), useUsageStore.getState().hostFilter)
}

/** 左侧边栏今日用量统计所跟随的窗口全局主机列表，本机（null）在前。 */
export function sidebarUsageHosts(): (string | null)[] {
  return shownHosts(otherHosts(useHostsStore.getState()), useViewStore.getState().hostFilter)
}

const ALL_HOSTS = '*'

/** One host's id, '' for this computer, or every host. */
function usageKey(hosts: readonly (string | null)[]): string {
  return hosts.length === 1 ? (hosts[0] ?? '') : ALL_HOSTS
}

/** Whether a host answers now: this computer always, another while it is online. */
export function reachable(hostId: string | null): boolean {
  if (hostId === null) return true
  const other = otherHosts(useHostsStore.getState()).find((h) => h.id === hostId)
  return other?.connection.state === 'online'
}

const keptPages = new UsagePages()
// A change belongs to one computer. Its two sources confirm it independently.
interface TileReading {
  today: number
  change: number
  read: number
  order: number
  // Only a failure or reconnect requires confirmation. A normal change just queues a read.
  confirmFrom?: number
  days?: UsageSummary['days']
  unavailable?: true
  pending: number
  // Undefined before dispatch, null once the first attempt has settled, even on failure.
  firstReadAt?: number | null
}
let tileOrder = 0
const FIRST_TILE_WAIT_MS = 2_000
let tileWait: ReturnType<typeof setTimeout> | undefined
const keptTiles = new Map<string, TileReading>()
const tileKey = (host: string | null, scope: UsageScope) => JSON.stringify([host, scope])

function tileReading(host: string | null, scope: UsageScope, today: number): TileReading {
  const key = tileKey(host, scope)
  const kept = keptTiles.get(key)
  if (kept?.today === today) return kept
  const reading = { today, change: 0, read: -1, order: 0, pending: 0 }
  keptTiles.set(key, reading)
  return reading
}

function invalidateTiles(
  host: string | null,
  reason: 'change' | 'reconnect' | 'forget' = 'change',
): void {
  for (const scope of ['computer', 'kettu'] as const) {
    const key = tileKey(host, scope)
    const kept = keptTiles.get(key)
    if (reason === 'forget') keptTiles.delete(key)
    else if (kept) {
      kept.change++
      if (reason === 'reconnect') kept.confirmFrom = kept.change
    }
  }
}

function confirmTile(entry: TileReading, version: number, starts: number[], answer: UsageSummary) {
  const offset = starts.indexOf(addDays(entry.today, 1 - TILE_SPARK_DAYS))
  if (version < entry.read || offset < 0) return
  entry.read = version
  if (entry.confirmFrom !== undefined && version >= entry.confirmFrom) entry.confirmFrom = undefined
  entry.unavailable = answer.unavailable
  entry.days = answer.days
    .filter((row) => row.day >= offset && row.day < offset + TILE_SPARK_DAYS)
    .map((row) => ({ ...row, day: row.day - offset }))
}

function startTileRead(host: string | null, entry: TileReading, version: number, starts: number[]) {
  const order = ++tileOrder
  entry.pending++
  useUsageStore.setState((s) => ({ tileReading: [...s.tileReading, host] }))
  if (entry.firstReadAt === undefined) entry.firstReadAt = Date.now()
  return (answer?: UsageSummary) => {
    entry.pending--
    useUsageStore.setState(({ tileReading }) => {
      const done = tileReading.indexOf(host)
      return { tileReading: tileReading.filter((_, i) => i !== done) }
    })
    entry.firstReadAt = null
    if (version < entry.read || (version === entry.read && order < entry.order)) return
    if (!answer) {
      entry.confirmFrom = entry.change
      return
    }
    entry.order = order
    confirmTile(entry, version, starts, answer)
  }
}

// Capture the version at dispatch, before waiting for this or any other computer.
async function readComputer(
  host: string | null,
  filters: UsagePage['filters'],
  today: number,
  periods: Parameters<typeof readPeriods>[0],
  kind: UsageReadKind = 'manual',
) {
  const { scope, model, project } = filters
  const entry = model === null && project === null ? tileReading(host, scope, today) : null
  const version = entry?.change ?? 0
  const finish = entry && startTileRead(host, entry, version, periods.starts)
  let summary: UsageSummary | undefined
  try {
    const result = await readPeriods(periods, (span, bounds, clock) =>
      hostAt(host, 'usage.summary', summaryParams(span, scope, bounds, clock, model, project)),
    )
    if (!reachable(host)) throw new Error('Computer disconnected')
    summary = result.summary
    return result
  } finally {
    finish?.(summary)
    if (entry && summary) tileReads.note(host, kind)
    if (entry) {
      // A project opened during this read may be waiting for its unfiltered answer.
      const state = useUsageStore.getState()
      if (!holdsTile(state) || (state.loading && !state.tile) || state.tileMissing.includes(host)) {
        publishTile(host, scope, entry, version)
      }
    }
  }
}

function tileOf(
  hosts: readonly (string | null)[],
  scope: UsageScope,
  today: number,
  removed = false,
): Pick<UsageStore, 'tile' | 'tileMissing'> {
  const range = { from: addDays(today, 1 - TILE_SPARK_DAYS), to: addDays(today, 1) }
  const { tile: shown, tileMissing: missing, hostFilter } = useUsageStore.getState()
  const key = hostFilter ?? ALL_HOSTS
  const waiting =
    shown?.key === key && shown.scope === scope && shown.today === today
      ? { tile: shown, tileMissing: missing }
      : { tile: null, tileMissing: [] }
  const tileMissing: (string | null)[] = []
  const days: UsageSummary['days'] = []
  let read = 0
  let unavailable = true
  clearTimeout(tileWait)
  let waitUntil = 0
  for (const host of hosts) {
    const kept = tileReading(host, scope, today)
    const online = reachable(host)
    if (online && !kept.days && kept.firstReadAt !== null) {
      // After a deletion the previous total is invalid. Sum the remaining readings
      // without naming a new computer before its first read is due.
      if (
        removed &&
        waiting.tile &&
        (kept.firstReadAt === undefined || kept.firstReadAt + FIRST_TILE_WAIT_MS > Date.now())
      )
        continue
      // Selection can precede dispatch. Only the first request starts the clock.
      if (kept.firstReadAt === undefined) return waiting
      waitUntil = Math.max(waitUntil, kept.firstReadAt + FIRST_TILE_WAIT_MS)
    }
    if (!online || kept.confirmFrom !== undefined || !kept.days) tileMissing.push(host)
    if (!kept.days) continue
    if (!kept.unavailable) unavailable = false
    days.push(...kept.days)
    read++
  }
  const wait = waitUntil - Date.now()
  if (wait > 0) {
    if (pageOpen) {
      tileWait = setTimeout(() => {
        if (dayOf(Date.now()) === today) useUsageStore.setState(tileOf(hosts, scope, today))
      }, wait)
    }
    return waiting
  }
  // Empty answers cannot establish zero for a computer we have never read.
  if (!read || (read < hosts.length && !days.length)) return { tile: null, tileMissing }
  const tile: UsageTileSnapshot = {
    key,
    scope,
    today,
    ...(unavailable ? { unavailable: true } : {}),
    ...usageTileStats(dayTotals({ days }, dayStarts(range), 'all'), today),
  }
  return { tile, tileMissing }
}

/** Whether a page's days hold its tile: they reach back a year whatever the range. */
function holdsTile({ filters }: Pick<UsagePage, 'filters'>): boolean {
  return filters.model === null && filters.project === null
}

/** Only the selected range can supply breakdowns. The tile has its own date span. */
function offlinePage(
  host: string | null,
  filters: UsageFilters,
  today: number,
  firstDay: number,
  current: UsagePage | null,
): UsagePage | null {
  const last = keptPages.lastFor(host, filters, today, firstDay, current)
  if (!last) return null
  const shown = {
    ...last,
    filters: { ...last.filters, range: filters.range },
    key: usageKey([host]),
  }
  if (last.key === shown.key) return { ...shown, missing: [host] }
  const { summaries, hours, sameTime } = last.byHost
  const only = (map: HostSummaries['summaries']) =>
    new Map(map.has(host) ? [[host, map.get(host)!]] : [])
  return withAnswers(shown, {
    summaries: only(summaries),
    hours: only(hours),
    sameTime: only(sameTime),
  })
}

/** Publish the selection and its exact snapshot together, including on account jumps. */
function selectedPage(filters: UsageFilters, generation: number, removed = false) {
  const hosts = usageHosts()
  const now = Date.now()
  const today = dayOf(now)
  const firstDay = firstDayOfWeek(currentLocale())
  const key = pageKey(hosts, filters, today, firstDay, now)
  const targets = hosts.filter(reachable)
  const state = useUsageStore.getState()
  const page =
    !targets.length && hosts.length === 1
      ? offlinePage(hosts[0]!, filters, today, firstDay, state.page)
      : targets.length === hosts.length
        ? keptPages.get(key, filters, generation)
        : null
  if (page && holdsTile(page)) {
    for (const [host, answer] of page.byHost.summaries) {
      const entry = tileReading(host, filters.scope, today)
      if (!entry.days) confirmTile(entry, -1, page.starts, answer)
    }
  }
  const previous = state.page ?? state.preview
  // A partial preview can be used only with exactly the same unavailable computers, and
  // retains their warning. A changed connection or a failed online read needs a fresh reply.
  const preview =
    page ||
    !previous ||
    !targets.length ||
    previous.missing.length !== hosts.length - targets.length ||
    previous.missing.some((host) => !hosts.includes(host) || targets.includes(host))
      ? null
      : dailyPreview(previous, filters, generation, today, firstDay, targets, now)
  return {
    page,
    preview,
    ...tileOf(hosts, filters.scope, today, removed),
    loading: targets.length > 0,
    error: null,
  }
}

let selecting: Promise<void> | null = null
let warmRun = 0
let cancelWarm: (() => void) | null = null

function stopWarm(): void {
  warmRun++
  cancelWarm?.()
  cancelWarm = null
}

/** Drop superseded clicks before dispatch, and keep at most one follow-up for a busy host. */
function scheduleSelection(): void {
  const id = ++request
  parts = null
  pageReadAt = 0
  stopWarm()
  partReads.clear()
  const run = () => {
    if (id !== request) return
    if (selecting) {
      void selecting.then(run)
      return
    }
    const current = loadUsagePage()
    selecting = current
    void current.finally(() => {
      if (selecting === current) selecting = null
    })
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
  else void Promise.resolve().then(run)
}

export function retryUsageTile(hosts = usageHosts()): void {
  const { scope } = useUsageStore.getState().filters
  const today = dayOf(Date.now())
  const range = { from: addDays(today, 1 - TILE_SPARK_DAYS), to: addDays(today, 1) }
  const starts = dayStarts(range)
  for (const host of hosts) {
    const entry = tileReading(host, scope, today)
    const current = entry.read === entry.change && entry.confirmFrom === undefined
    if (!reachable(host) || entry.pending || current) continue
    const done = tileReads.start(host, 'auto')
    const version = entry.change
    const finish = startTileRead(host, entry, version, starts)
    void hostAt(host, 'usage.summary', summaryParams(range, scope, starts, null, null, null))
      .then(
        (answer) => finish(reachable(host) ? answer : undefined),
        () => finish(),
      )
      .finally(() => {
        done()
        publishTile(host, scope, entry, version)
      })
  }
}

function publishTile(host: string | null, scope: UsageScope, entry: TileReading, version: number) {
  const selected = usageHosts()
  if (
    keptTiles.get(tileKey(host, scope)) !== entry ||
    dayOf(Date.now()) !== entry.today ||
    useUsageStore.getState().filters.scope !== scope ||
    !selected.includes(host)
  )
    return
  useUsageStore.setState(tileOf(selected, scope, entry.today))
  if (entry.change > version && pageOpen && !holdsTile(useUsageStore.getState()))
    tileReads.changed(host)
}

/** Each host's answers behind the page, so a change on one host reads only that host again. */
interface PageParts {
  /** The read they came from, as `request` numbers it. */
  request: number
  page: UsagePage
  cacheKey: string
}

let pageOpen = false
let request = 0
let parts: PageParts | null = null
// A hint for All time, even when the earliest day predates the shared heatmap.
// Hosts confirm it in their replies before the result can be published.
let firstRecord: { key: string; scope: UsageScope; at: number | null } | null = null
let reading: number | null = null
let readAgain: UsageReadKind | null = null
/** 每次收到用量变更或主机集合变化时递增，用于使短时访问缓存立即失效。 */
let dirtyEpoch = 0
/** 最近一次成功落盘 `page` 对应的毫秒时间戳，0 表示已过期或尚未读取。 */
let pageReadAt = 0
/** 各主机最近一次触发 `usage.sync` 的毫秒时间戳（键为 hostId，本机为 ''）。 */
const lastSyncedAt = new Map<string, number>()

/** 触发一次受节流窗口保护的后台日志扫描，用于切入用量页或窗口重新聚焦时补拉外部 CLI 写入。 */
export function triggerUsageFocusSync(): void {
  if (!pageOpen) return
  const now = Date.now()
  const targets = usageHosts().filter(reachable)
  for (const hostId of targets) {
    const hostKey = hostId ?? ''
    if (!shouldAutoSyncHost(lastSyncedAt.get(hostKey), now)) continue
    lastSyncedAt.set(hostKey, now)
    void hostAt(hostId, 'usage.sync', undefined).catch(() => {
      if (lastSyncedAt.get(hostKey) === now) lastSyncedAt.delete(hostKey)
    })
  }
}

/** The page came into view or left it; while it shows, a change in the figures reads them again. */
export function usagePageShown(shown: boolean): void {
  pageOpen = shown
  if (!shown) {
    clearTimeout(tileWait)
    stopWarm()
    return
  }
  const now = Date.now()
  const hosts = usageHosts()
  const key = usageKey(hosts)
  const targets = hosts.filter(reachable)
  discardPreviousDay(dayOf(now))
  const { page, error, filters, generations, tile, tileMissing } = useUsageStore.getState()
  const fresh =
    targets.length > 0 &&
    isUsagePageFresh({
      page,
      error,
      filters,
      figuresGeneration: generations.figures,
      key,
      today: dayOf(now),
      firstDay: firstDayOfWeek(currentLocale()),
      readAt: pageReadAt,
      now,
      dirty: pageReadAt === 0,
    })
  // 数据仍在新鲜期内或已有整页读取在途时，直接复用缓存，避免切页瞬间重复打出多路 SQL 查询。
  if ((fresh || reading === request) && !tile && !tileMissing.length)
    useUsageStore.setState(tileOf(hosts, filters.scope, dayOf(now)))
  if (fresh) {
    for (const hostId of targets) partReads.flush(hostId)
    if (page && !holdsTile(page)) retryUsageTile()
    warmRanges()
  } else if (reading !== request) readPage()
  // 进入用量页时按节流窗口触发后台日志扫描，短时间内反复切页不重复扫盘。
  triggerUsageFocusSync()
}

export function setUsageFilters(patch: Partial<UsageFilters>): void {
  const { filters: before, generations } = useUsageStore.getState()
  const filters = { ...before, ...patch }
  if (filters.agent !== before.agent && !patch.range) filters.range = withoutWindow(before.range)
  // The agent filter is applied to the figures already read.
  const read =
    filters.range !== before.range ||
    filters.scope !== before.scope ||
    filters.model !== before.model ||
    filters.project !== before.project
  useUsageStore.setState((s) => ({
    filters,
    ...(read && selectedPage(filters, generations.figures + 1)),
    accountChip: 'agent' in patch ? null : s.accountChip,
    awaitedWindow: 'agent' in patch || 'range' in patch ? null : s.awaitedWindow,
    generations: {
      agent: generations.agent + (filters.agent !== before.agent ? 1 : 0),
      figures: generations.figures + (read ? 1 : 0),
    },
  }))
  if (read) scheduleSelection()
}

/**
 * Asks each host and adds up those that answer; only when none does is it a failure, so a host
 * that drops mid-read leaves the rest of All hosts.
 */
async function readEach<H, T>(hosts: readonly H[], read: (host: H) => Promise<T>): Promise<T[]> {
  const settled = await Promise.allSettled(hosts.map(read))
  const answers = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  if (answers.length === 0) {
    throw (settled.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason
  }
  return answers
}

/**
 * Reads the page's figures for its filters, from the window's hosts added up; a slower answer to an
 * older request is dropped. Offline hosts contribute their last matching answers.
 */
export async function loadUsagePage(
  kind: UsageReadKind = 'manual',
  includeTile = true,
): Promise<void> {
  const id = ++request
  const startedDirty = dirtyEpoch
  const hosts = usageHosts()
  const key = usageKey(hosts)
  const targets = hosts.filter(reachable)
  partReads.clear()
  stopWarm()
  if (targets.length === 0) {
    parts = null
    pageReadAt = 0
    const { filters, generations } = useUsageStore.getState()
    useUsageStore.setState(selectedPage(filters, generations.figures))
    return
  }
  const today = dayOf(Date.now())
  discardPreviousDay(today)
  const { filters, generations, page, preview } = useUsageStore.getState()
  const firstDay = firstDayOfWeek(currentLocale())
  const cacheKey = pageKey(hosts, filters, today, firstDay, Date.now())
  const finish = targets.map((hostId) => partReads.start(hostId, kind))
  // An offline reading stops being exportable immediately. Reconnecting alone cannot
  // clear the warning: wait for this computer's answer, including after a failed read.
  const shown = page ?? preview
  const missing =
    shown && hosts.filter((host) => shown.missing.includes(host) || !targets.includes(host))
  try {
    const pending = fetchRange(id, hosts, filters, generations.figures, today, firstDay, page, kind)
    if (includeTile && !holdsTile({ filters })) {
      if (kind === 'auto') targets.forEach((host) => tileReads.changed(host))
      else retryUsageTile()
    }
    useUsageStore.setState({
      loading: true,
      ...tileOf(hosts, filters.scope, today),
      ...(shown &&
        missing &&
        missing.length !== shown.missing.length &&
        (page ? { page: { ...page, missing } } : { preview: { ...shown, missing } })),
    })
    const result = await pending
    if (!result || id !== request) return
    if (dayOf(Date.now()) !== today) return loadUsagePage(kind)
    const next =
      page &&
      page.generation === generations.figures &&
      page.today === today &&
      page.firstDay === firstDay &&
      page.key === key &&
      page.filters.range === filters.range &&
      page.filters.scope === filters.scope &&
      page.filters.project === filters.project &&
      page.filters.model === filters.model &&
      unchanged(page, result)
        ? page
        : result
    firstRecord = { key, scope: filters.scope, at: next.summary.first }
    keptPages.noteAnswers(next, targets)
    parts = { request: id, page: next, cacheKey }
    // A write during the read rules out a whole-page hit. Keep the individual answers.
    keptPages.put(cacheKey, next, startedDirty === dirtyEpoch ? 'active' : 'stale')
    // One that could not be read is asked again on the next visit.
    const whole = targets.every((hostId) => next.byHost.summaries.has(hostId))
    pageReadAt = whole && startedDirty === dirtyEpoch ? Date.now() : 0
    useUsageStore.setState({
      page: next,
      preview: null,
      ...tileOf(hosts, filters.scope, today),
      loading: false,
      error: null,
    })
    warmRanges()
  } catch (error) {
    if (id === request && dayOf(Date.now()) !== today) return loadUsagePage(kind)
    if (id === request)
      useUsageStore.setState({
        preview: null,
        loading: false,
        error: errorMessage(error),
        ...tileOf(hosts, filters.scope, today),
      })
  } finally {
    for (const done of finish) done()
  }
}

async function fetchRange(
  id: number,
  hosts: (string | null)[],
  filters: UsageFilters,
  generation: number,
  today: number,
  firstDay: number,
  page: UsagePage | null,
  kind: UsageReadKind = 'manual',
): Promise<UsagePage | null> {
  let answering = hosts.filter(reachable)
  if (!answering.length) return null
  const key = usageKey(hosts)
  const offline = hosts.flatMap((hostId) => {
    if (answering.includes(hostId)) return []
    const last = keptPages.lastFor(hostId, filters, today, firstDay, page)
    return last ? [{ hostId, last }] : []
  })
  let first =
    page?.key === key && page.filters.scope === filters.scope
      ? page.summary.first
      : firstRecord?.key === key && firstRecord.scope === filters.scope
        ? firstRecord.at
        : null
  for (const { hostId, last } of offline) {
    const at = last.byHost.summaries.get(hostId)!.first
    if (at !== null) first = Math.min(first ?? at, at)
  }
  for (let pass = 0; ; pass++) {
    const range = rangeOf(filters.range, today, first)
    const heat = heatmapRange(today, firstDay)
    const compare = comparison(filters.range, range, today, Date.now())
    const window = filters.range.kind === 'window'
    // The heatmap always shows the last 53 weeks, whatever the range, and the days before the
    // range are what it is set against. A plan window's own days are read apart, being cut.
    const starts = window
      ? dayStarts(heat)
      : dayStarts({
          from: Math.min(
            range.from,
            heat.from,
            compare.kind === 'before' ? compare.range.from : range.from,
          ),
          to: Math.max(range.to, heat.to),
        })
    const unit = window ? windowUnit(range) : oneDay(range) ? 'hour' : null
    const hourly = unit === 'hour' ? hourStarts(range) : unit === 'day' ? dayStarts(range) : null
    const clockEnd = window ? addDays(today, 1) : range.to
    const clock = unit === 'hour' ? { from: addDays(clockEnd, -CLOCK_DAYS), to: clockEnd } : range
    const sameTime = compare.kind === 'sameTime' ? compare.range : null
    const periods = { range, starts, clock, compare, hourly }
    const answers = await readEach(answering, async (hostId) => {
      const result = await readComputer(hostId, filters, today, periods, kind)
      return { hostId, ...result }
    })
    if (id !== request) return null
    for (const { hostId, last } of offline) {
      const hours = hourly ? (last.byHost.hours.get(hostId) ?? null) : null
      if (hourly && !hours) continue
      const summary = keptPages.offlineSummary(hostId, last, range, starts)
      if (!summary) continue
      answers.push({
        hostId,
        summary,
        hours,
        // The cutoff belongs to yesterday alone. Today's reading is still useful.
        before:
          sameTime && last.compare.kind === 'sameTime' && last.compare.range.to === sameTime.to
            ? (last.byHost.sameTime.get(hostId) ?? null)
            : null,
      })
    }
    // Only All time can change its start once the hosts report their first record.
    if (filters.range.kind === 'all') {
      const earliest = answers.reduce<number | null>(
        (min, { summary }) =>
          summary.first === null ? min : Math.min(min ?? summary.first, summary.first),
        null,
      )
      if (rangeOf(filters.range, today, earliest).from !== range.from) {
        // Losing a host on a retry can change the start again, even back to a single day.
        // Bound retries if a live import keeps moving the first record.
        if (pass > hosts.length) throw new Error('Usage history changed while reading')
        first = earliest
        answering = answers.map((a) => a.hostId).filter(reachable)
        continue
      }
    }
    const byHost: HostSummaries = {
      summaries: new Map(answers.map((answer) => [answer.hostId, answer.summary])),
      hours: new Map(answers.flatMap(({ hostId, hours }) => (hours ? [[hostId, hours]] : []))),
      sameTime: new Map(
        answers.flatMap(({ hostId, before }) => (before ? [[hostId, before]] : [])),
      ),
    }
    const summary = mergeSummaries([...byHost.summaries.values()])
    return {
      key,
      filters: {
        range: filters.range,
        scope: filters.scope,
        model: filters.model,
        project: filters.project,
      },
      generation,
      today,
      firstDay,
      starts,
      range,
      summary,
      used: usedBy(byHost.summaries),
      hours:
        unit && hourly
          ? { unit, starts: hourly, summary: mergeSummaries([...byHost.hours.values()]) }
          : null,
      clock,
      compare,
      sameTime: sameTimeTotal(byHost),
      byHost,
      missing: missingFrom(hosts, byHost),
      unread: false,
    }
  }
}

// Prime one common range per idle turn. Pause only while hidden or away, then resume the rest.
function warmRanges(): void {
  stopWarm()
  if (!pageOpen || typeof requestIdleCallback !== 'function') return
  const run = warmRun
  const id = request
  const { page, filters, generations } = useUsageStore.getState()
  if (!page || page.missing.length || filters.project !== null || filters.model !== null) return
  const hosts = usageHosts()
  const { today, firstDay } = page
  const queue = ['1', '7', '30', '90'] as const
  let index = 0
  const canWarmNow = (): boolean => {
    const attention = getViewAttention()
    return attention === 'active' || attention === 'unfocused'
  }
  const waitForAttention = (): void => {
    if (index >= queue.length || !pageOpen || id !== request || run !== warmRun) return
    let waiting = true
    const unsub = subscribeViewAttention((next) => {
      if (!waiting) return
      if (next !== 'active' && next !== 'unfocused') return
      waiting = false
      unsub()
      cancelWarm = null
      schedule()
    })
    cancelWarm = () => {
      waiting = false
      unsub()
    }
  }
  const schedule = (): void => {
    if (index >= queue.length || !pageOpen || id !== request || run !== warmRun) return
    if (!canWarmNow()) {
      waitForAttention()
      return
    }
    const timer = setTimeout(() => {
      cancelWarm = null
      if (!pageOpen || id !== request || run !== warmRun) return
      if (!canWarmNow()) {
        waitForAttention()
        return
      }
      const callback = requestIdleCallback(() => {
        cancelWarm = null
        const state = useUsageStore.getState()
        if (
          !pageOpen ||
          id !== request ||
          run !== warmRun ||
          state.loading ||
          state.status?.scanning ||
          dayOf(Date.now()) !== today ||
          !hosts.every(reachable)
        )
          return
        if (!canWarmNow()) {
          waitForAttention()
          return
        }
        const range = { kind: queue[index++]! }
        const choice = { ...filters, range }
        const key = pageKey(hosts, choice, today, firstDay, Date.now())
        if (keptPages.has(key) || range.kind === filters.range.kind) return schedule()
        if (!keptPages.canWarm(reachable)) return
        const epoch = dirtyEpoch
        void fetchRange(id, hosts, choice, generations.figures, today, firstDay, state.page)
          .then((result) => {
            if (
              result &&
              pageOpen &&
              id === request &&
              run === warmRun &&
              epoch === dirtyEpoch &&
              dayOf(Date.now()) === today &&
              !result.missing.length
            ) {
              keptPages.noteAnswers(result, hosts)
              keptPages.put(key, result, 'idle')
            }
          })
          .catch(() => {})
          .finally(schedule)
      })
      cancelWarm = () => cancelIdleCallback(callback)
    }, 400)
    cancelWarm = () => clearTimeout(timer)
  }
  schedule()
}

/** A cached answer may count towards a total but cannot make it complete for export. */
function missingFrom(
  hosts: readonly (string | null)[],
  { summaries }: HostSummaries,
): (string | null)[] {
  return hosts.filter((hostId) => !summaries.has(hostId) || !reachable(hostId))
}

/** Each answering host's agents with usage in the range, as `UsagePage.used` holds them. */
function usedBy(summaries: ReadonlyMap<string | null, UsageSummary>): Record<string, AgentId[]> {
  return Object.fromEntries(
    [...summaries].map(([hostId, summary]) => [hostId ?? '', summary.agents]),
  )
}

/** What the page asks a host: its range by day, with the hours of the day over `clock`. */
function summaryParams(
  range: DayRange,
  scope: UsageScope,
  dayStarts: number[],
  clock: DayRange | null,
  model: string | null,
  project: string | null,
) {
  return {
    dayStarts,
    from: range.from,
    to: range.to,
    scope,
    ...(clock && { clock: { ...clock, zones: clockZones(clock.from, clock.to) } }),
    ...(model !== null && { model }),
    ...(project !== null && { project }),
  }
}

/**
 * Reads one host's part of the page again and adds it to the others' as last read. The whole page
 * is read instead when its parts are not the page shown, or when the change moves where All time
 * starts.
 */
async function readHostPart(hostId: string | null, kind: UsageReadKind): Promise<void> {
  const startedDirty = dirtyEpoch
  const base = parts
  const { page } = useUsageStore.getState()
  if (!pageOpen || !reachable(hostId)) return
  if (!base || !page || base.request !== request || base.page !== page) return readPage(kind)
  if (page.today !== dayOf(Date.now())) return readPage(kind)
  // Yesterday up to the same time has moved on, for every host at once.
  const compare = comparison(page.filters.range, page.range, page.today, Date.now())
  if (compare.kind === 'sameTime' && page.compare.kind === 'sameTime') {
    if (compare.range.to !== page.compare.range.to) return readPage(kind)
  }
  let summary: UsageSummary | null = null
  let hours: UsageSummary | null = null
  let before: UsageSummary | null = null
  let failed: unknown = null
  try {
    ;({ summary, hours, before } = await readComputer(
      hostId,
      page.filters,
      page.today,
      {
        ...page,
        hourly: page.hours?.starts ?? null,
      },
      kind,
    ))
  } catch (error) {
    failed = error
  }
  if (parts !== base || base.request !== request || useUsageStore.getState().page !== base.page) {
    return
  }
  // As in a whole read, a host that does not answer is left out, and fails the page only when no
  // other host answered.
  if (page.today !== dayOf(Date.now())) return readPage(kind)
  const summaries = new Map(base.page.byHost.summaries)
  const byHour = new Map(base.page.byHost.hours)
  const sameTimes = new Map(base.page.byHost.sameTime)
  if (summary) summaries.set(hostId, summary)
  else summaries.delete(hostId)
  if (hours) byHour.set(hostId, hours)
  else byHour.delete(hostId)
  if (before) sameTimes.set(hostId, before)
  else sameTimes.delete(hostId)
  if (summaries.size === 0) {
    useUsageStore.setState({
      error: errorMessage(failed),
      ...tileOf(usageHosts(), page.filters.scope, page.today),
    })
    return
  }
  const shown = base.page
  const next = withAnswers(shown, { summaries, hours: byHour, sameTime: sameTimes })
  const merged = next.summary
  const moved = rangeOf(shown.filters.range, shown.today, merged.first).from !== shown.range.from
  if (moved || (shown.hours && byHour.size === 0)) return readPage(kind)
  const same = unchanged(base.page, next)
  if (summary) keptPages.noteAnswers(same ? base.page : next, [hostId])
  if (!same) {
    base.page = next
    keptPages.put(base.cacheKey, next, startedDirty === dirtyEpoch ? 'active' : 'stale')
  }
  if (
    pageOpen &&
    startedDirty === dirtyEpoch &&
    !partReads.hasOutstanding(hostId) &&
    !next.missing.some(reachable)
  ) {
    pageReadAt = Date.now()
  }
  useUsageStore.setState({
    page: base.page,
    ...(holdsTile(next) && tileOf(usageHosts(), next.filters.scope, next.today)),
    error: null,
  })
}

function sameTimeTotal({ summaries, sameTime }: HostSummaries): UsageSummary | null {
  return sameTime.size && sameTime.size === summaries.size
    ? mergeSummaries([...sameTime.values()])
    : null
}

function withAnswers(shown: UsagePage, answers: HostSummaries): UsagePage {
  const { summaries, hours: byHour } = answers
  return {
    ...shown,
    summary: mergeSummaries([...summaries.values()]),
    used: usedBy(summaries),
    hours: shown.hours && {
      ...shown.hours,
      summary: mergeSummaries([...byHour.values()]),
    },
    sameTime: sameTimeTotal(answers),
    byHost: answers,
    missing: missingFrom(usageHosts(), answers),
  }
}

export function retryUsageBody(hosts: (string | null)[]): void {
  const targets = hosts.filter((host) => reachable(host) && !partReads.isReading(host))
  if (!targets.length) return
  if (!parts || parts.request !== request) return void loadUsagePage('manual', false)
  for (const host of targets) readPart(host, 'manual')
}

function readPart(host: string | null, kind: UsageReadKind): void {
  const done = partReads.start(host, kind)
  void readHostPart(host, kind).finally(done)
}

const partReads = new UsageRefresh((hostId, kind) => {
  if (!pageOpen || !usageHosts().includes(hostId)) return
  readPart(hostId, kind)
})
const tileReads = new UsageRefresh((host) => {
  if (pageOpen && usageHosts().includes(host) && !holdsTile(useUsageStore.getState()))
    retryUsageTile([host])
})
const todayReads = new UsageRefresh((hostId, kind) => {
  if (sidebarUsageHosts().includes(hostId)) refreshToday(hostId, kind)
})

function refreshToday(hostId: string | null, kind: UsageReadKind): void {
  const today = dayOf(Date.now())
  void readToday(hostId, today, kind).then((current) => {
    if (current) showToday()
  })
}

/** The day turned while the page shows: the heatmap ends today, so the figures are read again. */
export function usageDayTurned(day: number): void {
  if (pageOpen && discardPreviousDay(day)) void loadUsagePage()
}

function discardPreviousDay(day: number): boolean {
  const { page, preview, tile } = useUsageStore.getState()
  const shown = page ?? preview ?? tile
  if (!shown || shown.today === day) return false
  clearTimeout(tileWait)
  keptPages.clear()
  keptTiles.clear()
  parts = null
  useUsageStore.setState({ page: null, preview: null, tile: null, tileMissing: [] })
  return true
}

export async function loadUsageStatus(): Promise<void> {
  try {
    useUsageStore.setState({ status: await host('usage.status', undefined) })
  } catch {
    // The host is not connected; its status arrives with the next event.
  }
}

/** Each host's figures for the sidebar as last read, by the host's id, '' for this computer. */
const keptToday = new Map<
  string,
  { day: number; total: UsageTotal; readAt: number; failed?: boolean }
>()
let todayRequest = 0

/** Refresh online computers, then include every selected computer last read today. */
export async function loadToday(): Promise<void> {
  const id = ++todayRequest
  todayReads.clear()
  const today = dayOf(Date.now())
  const reached = sidebarUsageHosts().filter(reachable)
  await Promise.all(reached.map((hostId) => readToday(hostId, today, 'manual')))
  if (id === todayRequest) showToday()
}

/** Reads a host's figure for today; on failure what was last read today stands in. */
async function readToday(
  hostId: string | null,
  today: number,
  kind: UsageReadKind,
): Promise<boolean> {
  const done = todayReads.start(hostId, kind)
  // A replacement must supersede earlier reads even if the host has just gone offline.
  if (!reachable(hostId)) return done()
  let total: UsageTotal | undefined
  try {
    total = await hostAt(hostId, 'usage.total', { from: today, to: addDays(today, 1) })
  } catch {
    // What was last read today stands in until the host answers.
  }
  if (!done()) return false
  const key = hostId ?? ''
  if (total) keptToday.set(key, { day: today, total, readAt: Date.now() })
  else {
    const kept = keptToday.get(key)
    if (kept) kept.failed = true
  }
  return true
}

function showToday(): void {
  const today = dayOf(Date.now())
  const todayCached: UsageStore['todayCached'] = []
  const read = sidebarUsageHosts().flatMap((hostId) => {
    const kept = keptToday.get(hostId ?? '')
    if (kept?.day !== today) return []
    if (kept.failed || !reachable(hostId)) todayCached.push({ hostId, readAt: kept.readAt })
    return [kept.total]
  })
  useUsageStore.setState({
    today: read.length > 0 ? read.reduce((sum, total) => sum + total.total, 0) : null,
    todayCosts: costsOf(read),
    todayCached,
  })
}

/**
 * A host's usage changed, null being this computer: if the window shows it, that host alone is
 * read again, one read at a time, and added to the others as last read.
 */
export function usageChanged(hostId: string | null = null): void {
  // 无论当前是否停留在用量页，只要有新用量事件到达即标脏，保证下次切回立刻刷新。
  dirtyEpoch += 1
  pageReadAt = 0
  keptPages.invalidate(hostId)
  invalidateTiles(hostId)
  if (pageOpen && usageHosts().includes(hostId)) {
    partReads.changed(hostId)
    if (!holdsTile(useUsageStore.getState())) tileReads.changed(hostId)
  }
  if (sidebarUsageHosts().includes(hostId)) todayReads.changed(hostId)
}

/** Reads the page, or once more after the read under way, so a scan's notices never pile up. */
function readPage(kind: UsageReadKind = 'manual'): void {
  if (reading === request) {
    if (readAgain !== 'manual') readAgain = kind
    return
  }
  const id = request + 1
  reading = id
  readAgain = null
  void loadUsagePage(kind).finally(() => {
    if (reading !== id) return
    reading = null
    const next = readAgain
    readAgain = null
    if (pageOpen && next) readPage(next)
  })
}

let followedSidebarKey: string | null = null
let followedSidebarReach = ''
let followedPageKey: string | null = null
let followedPageReach = ''
let stopFollowing: (() => void) | null = null

/**
 * 分别追踪侧边栏全局主机范围与用量页独立设备筛选：
 * - 全局主机或其可达性变化时，仅刷新侧边栏今日用量（today / todayCosts）；
 * - 用量页本地设备筛选或主机列表/可达性变化时，仅刷新用量页数据（主机被移除时安全回退到全部电脑）。
 */
export function followUsageHosts(): () => void {
  stopFollowing?.()
  followedSidebarKey = null
  followedSidebarReach = ''
  followedPageKey = null
  followedPageReach = ''

  const followSidebar = (): void => {
    const hosts = sidebarUsageHosts()
    const key = hosts.map((hostId) => hostId ?? '').join('\n')
    const reach = hosts
      .filter(reachable)
      .map((hostId) => hostId ?? '')
      .join('\n')
    if (key === followedSidebarKey && reach === followedSidebarReach) return
    const first = followedSidebarKey === null
    followedSidebarKey = key
    followedSidebarReach = reach
    if (first) return
    void loadToday()
  }

  const followPage = (removed = false): void => {
    const others = otherHosts(useHostsStore.getState())
    const currentFilter = useUsageStore.getState().hostFilter
    const safeFilter = pruneUsageHostFilter(others, currentFilter)
    if (safeFilter !== currentFilter) {
      useUsageStore.setState({ hostFilter: safeFilter })
    }
    const hosts = usageHosts()
    const key = JSON.stringify(hosts)
    const reach = JSON.stringify(hosts.map(reachable))
    if (key === followedPageKey && reach === followedPageReach) return
    const first = followedPageKey === null
    const changedSelection = key !== followedPageKey
    followedPageKey = key
    followedPageReach = reach
    if (first) return
    dirtyEpoch += 1
    pageReadAt = 0
    request++
    stopWarm()
    selecting = null
    parts = null
    firstRecord = null
    // A connection change leaves the current reading in place until the next answers arrive.
    // It may be newer than (or too large for) the range cache.
    if (changedSelection || !pageOpen) {
      const { filters, generations } = useUsageStore.getState()
      useUsageStore.setState(selectedPage(filters, generations.figures, removed))
    }
    if (pageOpen) void loadUsagePage()
  }

  const offView = useViewStore.subscribe((state, previous) => {
    if (state.hostFilter !== previous.hostFilter) followSidebar()
  })
  const offUsage = useUsageStore.subscribe((state, previous) => {
    if (state.hostFilter !== previous.hostFilter) followPage()
  })
  const offHosts = useHostsStore.subscribe((state, previous) => {
    if (state.status !== previous.status || state.kept !== previous.kept) {
      // A disconnected host still owns its readings. Forget them when it is removed.
      const known = new Map(otherHosts(state).map((host) => [host.id, host.connection.state]))
      let removed = false
      for (const { id, connection } of otherHosts(previous)) {
        if (!known.has(id)) {
          removed = true
          keptPages.clear(id)
          keptToday.delete(id)
          invalidateTiles(id, 'forget')
        } else if (known.get(id) !== connection.state) {
          keptPages.invalidate(id)
          if (known.get(id) === 'online') invalidateTiles(id, 'reconnect')
        }
      }
      followSidebar()
      followPage(removed)
    }
  })
  const offSettings = useSettingsStore.subscribe((state, previous) => {
    if (state.settings.hostWorkspaces !== previous.settings.hostWorkspaces) {
      followSidebar()
    }
  })
  followSidebar()
  followPage()

  const stop = (): void => {
    offView()
    offUsage()
    offHosts()
    offSettings()
    partReads.clear()
    tileReads.clear()
    clearTimeout(tileWait)
    todayReads.clear()
    keptPages.clear()
    keptTiles.clear()
    request++
    selecting = null
    parts = null
    firstRecord = null
    stopWarm()
    reading = null
    readAgain = null
    if (stopFollowing === stop) stopFollowing = null
  }
  stopFollowing = stop
  return stop
}

export function receiveUsageStatus(status: UsageStatus): void {
  const finished = useUsageStore.getState().status?.scanning && !status.scanning
  useUsageStore.setState({ status })
  if (finished && pageOpen) warmRanges()
}

/** Reads a host's logs again, null being this computer. */
export async function syncUsage(hostId: string | null = null): Promise<void> {
  lastSyncedAt.set(hostId ?? '', Date.now())
  await hostAt(hostId, 'usage.sync', undefined)
  flushUsageChanges(hostId)
}

function flushUsageChanges(hostId: string | null): void {
  partReads.flush(hostId)
  tileReads.flush(hostId)
  todayReads.flush(hostId)
}

/**
 * Reads logs across multiple hosts in parallel; rejects only when every reachable host fails so
 * a transient failure on one host does not block syncing the others.
 */
export async function syncUsageHosts(hosts: readonly (string | null)[]): Promise<void> {
  const targets = hosts.filter(reachable)
  if (targets.length === 0) return
  await readEach(targets, (hostId) => syncUsage(hostId))
}

/** Never restore a pre-import page. Leave the other computers available for a single-host refresh. */
async function replaceUsageRecord(
  hostId: string | null,
  replace: () => Promise<unknown>,
): Promise<void> {
  dirtyEpoch++
  pageReadAt = 0
  lastSyncedAt.delete(hostId ?? '')
  const invalidate = (pending: boolean) => {
    firstRecord = null
    keptPages.clear(hostId)
    invalidateTiles(hostId, 'forget')
    stopWarm()
    if (!usageHosts().includes(hostId)) return
    const { page, filters } = useUsageStore.getState()
    const today = dayOf(Date.now())
    const entry = tileReading(hostId, filters.scope, today)
    entry.firstReadAt = null
    // A notification can arrive before the replacement finishes. The final read covers it.
    if (pending) entry.pending++
    const base = parts
    const without = <T>(map: ReadonlyMap<string | null, T>) => {
      const next = new Map(map)
      next.delete(hostId)
      return next
    }
    const summaries = page && without(page.byHost.summaries)
    const rest =
      page && summaries?.size && base?.page === page && base.request === request
        ? withAnswers(page, {
            summaries,
            hours: without(page.byHost.hours),
            sameTime: without(page.byHost.sameTime),
          })
        : null
    request++
    parts = rest && base ? { ...base, page: rest, request } : null
    useUsageStore.setState({
      page: rest,
      preview: null,
      ...tileOf(usageHosts(), filters.scope, today),
      loading: false,
    })
  }
  invalidate(true)
  try {
    await replace()
    // Settings can replace a host outside both the page and the sidebar selection.
    keptToday.delete(hostId ?? '')
    showToday()
    refreshToday(hostId, 'manual')
  } finally {
    invalidate(false)
    if (pageOpen && usageHosts().includes(hostId)) {
      readPart(hostId, 'manual')
      if (!holdsTile(useUsageStore.getState())) retryUsageTile([hostId])
    }
    flushUsageChanges(hostId)
  }
}

export async function reimportUsage(agentId: AgentId, hostId: string | null = null): Promise<void> {
  await replaceUsageRecord(hostId, () => hostAt(hostId, 'usage.reimport', { agentId }))
}

export async function clearUsageRecord(hostId: string | null = null): Promise<void> {
  await replaceUsageRecord(hostId, () => hostAt(hostId, 'usage.clearRecord', undefined))
}
