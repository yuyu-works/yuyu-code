// Hook loading, analyzing, sorting, and summarizing plan-quota accounts for the Usage page.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus } from '@shared/agent-host'
import {
  reconcileExternalQuotas,
  selectDenoisedExternalCards,
  type ExternalQuotaSourceRef,
  type HostExternalQuotaCard,
  type HostExternalQuotaSource,
  type NativeDedupCardInput,
  type ReconciledExternalCard,
  type ReconciledExternalSourceGroup,
} from '@shared/external-quotas'
import {
  EMPTY_REQUESTED_PLAN_LIMITS,
  mergeRequestedPlanLimits,
  selectPlanLimitReads,
  type PlanLimitReadWay,
  type RequestedPlanLimitReads,
} from '@shared/plan-accounts'
import { isResourcePackLimit, summarizeAgentPlanLimits } from '@shared/plan-limits'
import {
  analyzeQuotaWindow,
  groupQuotaWindows,
  showQuotaGroupHeadings,
  sortQuotaCards,
  summarizeQuotaCards,
  type QuotaSortMode,
  type QuotaTileSummary,
  type QuotaWindowAnalysis,
  type QuotaWindowGroup,
} from '@shared/plan-quota'
import {
  PlanReadRequests,
  finishPlanRead,
  livePlanWindows,
  planReadWarning,
  samePlanOwner,
  type PlanAttention,
  type PlanReads,
  type PlanTarget,
} from '@shared/plan-subscriptions'
import { SUBSCRIPTION_ACCOUNTS } from '@shared/yuyu/features'
import type { AgentId, HarnessId } from '@shared/thread'
import { limitShortScope } from '@renderer/lib/format'
import { errorMessage } from '@renderer/lib/host'
import {
  accountCardKey,
  accountKey,
  limitWays,
  newestReadings,
  ownKey,
  readAtOf,
  type HostAgentList,
  type PlanReading,
} from '@renderer/lib/plan-readings'
import { useNow } from '@renderer/lib/use-now'
import {
  agentsOn,
  listedAgents,
  planReadingsOf,
  useAgentsStore,
  type AgentsStore,
} from '@renderer/stores/agents'
import {
  isAgentOfficialDisabled,
  refreshHostProviderBalances,
  useAgentProvidersStore,
  withOfficialDisabledAgents,
  type HostProviderState,
} from '@renderer/stores/agent-providers'
import {
  externalQuotaHostKey,
  externalSourcePrefKey,
  refreshExternalQuotas,
  toggleExternalSourceCollapsed,
  toggleExternalSourceInRing,
  useExternalQuotasStore,
  useHostsExternalQuotas,
} from '@renderer/stores/external-quotas'
import { otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { usePlanCardOrder, usePlanOrderStore } from '@renderer/stores/plan-order'
import {
  planLimitWays,
  reachable,
  refreshLimits,
  useUsageHost,
  useUsageHostAway,
  type UsageViewMode,
} from '@renderer/stores/usage'
import { cardRings, usageCards, type CardRing, type CardState, type UsageCard } from './plan-cards'
import {
  CoalescedBatcher,
  QUOTA_COMMIT_COALESCE_MS,
  QUOTA_MAX_IN_FLIGHT_PER_HOST,
  QUOTA_SMALL_ACCOUNT_COUNT,
  QuotaReadScheduler,
  buildQuotaReadIndex,
  expandWayKeys,
  findWayForCard,
  orderQuotaReads,
  providerCardOwnerKey,
  quotaCandidateForWay,
  quotaReadPriority,
  shouldReadQuotaCard,
  type QuotaReadCandidate,
} from './quota-reads'

const EMPTY_LIMIT_WAYS: ReadonlyMap<string, readonly PlanLimitReadWay[]> = new Map()
const EMPTY_READS: PlanReads = {}
const TILE_VISIBLE_COUNT = 5

type AgentsStoreSlice = Pick<AgentsStore, 'byId' | 'order' | 'hosts'>

interface AgentsSnapshot {
  shownHosts: HostAgentList[]
  allReadings: ReadonlyMap<string, PlanReading>
  source: AgentsStoreSlice
}

interface PlannedQuotaRead {
  key: string
  ways: readonly PlanLimitReadWay[]
  read: boolean
  priority: number
  resetAt: number
  order: number
}

const EMPTY_PLANNED_READS: ReadonlyMap<string, PlannedQuotaRead> = new Map()

type QuotaCommitEvent =
  | { kind: 'agents' }
  | {
      kind: 'read'
      hostKey: string
      key: string
      cancelled?: boolean
      message?: string
      through?: PlanLimitReadWay
      target: boolean
      skipped: boolean
    }

function agentForRead({ hostId, agentId }: PlanLimitReadWay) {
  return agentsOn(useAgentsStore.getState(), hostId).byId[agentId]
}

function unchangedFailure(before: AgentStatus | undefined, way: PlanLimitReadWay): boolean {
  if (!before?.limitsError) return false
  const current = agentForRead(way)
  return (
    current?.limitsError === before.limitsError &&
    samePlanOwner(before, current) &&
    readAtOf(current.limits) === readAtOf(before.limits)
  )
}

function readAgentsSnapshot(
  ids: readonly (string | null)[],
  providersByHost: Record<string, HostProviderState>,
): AgentsSnapshot {
  const state = useAgentsStore.getState()
  const shownHosts: HostAgentList[] = ids.map((hostId) => ({
    hostId,
    agents: withOfficialDisabledAgents(
      listedAgents(agentsOn(state, hostId)),
      providersByHost,
      hostId,
    ),
  }))
  const allReadings = planReadingsOf(state, providersByHost)
  return {
    shownHosts,
    allReadings,
    source: { byId: state.byId, order: state.order, hosts: state.hosts },
  }
}

function agentsSliceChanged(prev: AgentsStoreSlice, next: AgentsStoreSlice): boolean {
  return prev.byId !== next.byId || prev.order !== next.order || prev.hosts !== next.hosts
}

function sameStringSet(a: ReadonlySet<string> | null, b: ReadonlySet<string> | null): boolean {
  if (a === b) return true
  if (!a || !b || a.size !== b.size) return false
  for (const key of a) if (!b.has(key)) return false
  return true
}

/** True when a store update carries a new quota reading or read error rather than startup churn. */
function hasNewQuotaReading(
  prev: AgentsStoreSlice,
  next: AgentsStoreSlice,
  ids: readonly (string | null)[],
): boolean {
  for (const hostId of ids) {
    const prevById = agentsOn(prev, hostId).byId
    const nextById = agentsOn(next, hostId).byId
    if (prevById === nextById) continue
    for (const [id, agent] of Object.entries(nextById)) {
      if (!agent) continue
      const before = prevById[id as AgentId]
      if (!before) {
        if (
          agent.limits.length > 0 ||
          (agent.balances?.length ?? 0) > 0 ||
          agent.limitsError !== null
        ) {
          return true
        }
        continue
      }
      if (
        (agent.limits !== before.limits && agent.limits.length > 0) ||
        agent.balances !== before.balances ||
        agent.balance !== before.balance ||
        agent.providers !== before.providers ||
        agent.limitsError !== before.limitsError
      ) {
        return true
      }
    }
  }
  return false
}

function effectiveVisibleKeys(
  orderedCards: readonly QuotaCardModel[],
  activeView: UsageViewMode,
  observedVisible: ReadonlySet<string> | null,
): Set<string> {
  if (activeView === 'quota' && observedVisible !== null && observedVisible.size > 0) {
    return new Set(observedVisible)
  }
  const limit =
    orderedCards.length <= QUOTA_SMALL_ACCOUNT_COUNT
      ? orderedCards.length
      : activeView === 'usage'
        ? TILE_VISIBLE_COUNT
        : QUOTA_MAX_IN_FLIGHT_PER_HOST
  return new Set(orderedCards.slice(0, limit).map((card) => card.key))
}

function buildCardOrderByWayKey(orderedCards: readonly QuotaCardModel[]): Map<string, number> {
  const orderByWay = new Map<string, number>()
  for (let i = 0; i < orderedCards.length; i++) {
    const key = orderedCards[i]!.key
    if (!orderByWay.has(key)) orderByWay.set(key, i)
    const owner = providerCardOwnerKey(key)
    if (owner !== null && !orderByWay.has(owner)) orderByWay.set(owner, i)
  }
  return orderByWay
}

/** Converts one reconciled external quota card into the unified `UsageCard` presentation model. */
function externalUsageCard(entry: ReconciledExternalCard, now: number): UsageCard {
  const { hostId, card, provenance } = entry
  const rings = cardRings(card.limits, now)
  const unmeasured = card.limits.filter((l) => l.usedPercent === null && l.amount !== undefined)
  const hasData = rings.length > 0 || unmeasured.length > 0 || card.balances.length > 0
  const state: CardState = card.state === 'error' ? 'failed' : hasData ? 'ready' : 'notYet'
  const mergedExternalCount = Math.max(0, provenance.length - 1)
  return {
    key: `${hostId ?? ''}\0${card.key}`,
    agentId: (card.brand ?? 'custom') as AgentId,
    harnessId: (card.brand ?? 'custom') as HarnessId,
    hostId,
    name: card.title,
    email: null,
    plan: card.tier,
    tier: card.tier,
    rings,
    ...(unmeasured.length > 0 ? { unmeasured } : {}),
    balances: card.balances,
    state,
    readAt: card.observedAt,
    places: [],
    resets: null,
    showHostLabel: false,
    externalBrand: card.brand,
    externalSource: {
      sourceKey: card.sourceKey,
      kind: card.sourceKind,
      title: card.sourceTitle,
      pooledCount: card.pooled?.count ?? null,
      activeRoute: card.route?.active === true,
      error: card.error,
    },
    ...(state === 'failed' && card.error ? { limitsError: card.error } : {}),
    ...(provenance.length > 1 ? { provenance, mergedExternalCount } : {}),
  }
}

function cardUsesResourcePackCoverage(card: UsageCard): boolean {
  return card.rings.some(
    (ring) =>
      isResourcePackLimit(ring.limit) &&
      !ring.reached &&
      ring.percent < 100 &&
      ring.limit.state !== 'reached',
  )
}

function cardUsesCreditsCoverage(card: UsageCard): boolean {
  if (card.harnessId === 'codex') return true
  return (card.balances ?? []).some((b) => b.currency === 'credits' && b.amount > 0)
}

// Account collection recreates containers even for untouched readings. Reuse
// their analyses until a field changes or the clock advances.
export function sameReading(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>
  const keys = Object.keys(x)
  return (
    keys.length === Object.keys(y).length &&
    keys.every((k) => Object.hasOwn(y, k) && sameReading(x[k], y[k]))
  )
}

function analysisCache(now: number) {
  let previous = new Map<string, QuotaCardModel>()
  return (inputs: UsageCard[]) => {
    const next = new Map<string, QuotaCardModel>()
    for (const input of inputs) {
      const old = previous.get(input.key)
      next.set(input.key, old && sameReading(old.card, input) ? old : analyzeCardModel(input, now))
    }
    previous = next
    return [...next.values()]
  }
}

export function analyzeCardModel(card: UsageCard, now: number): QuotaCardModel {
  const coveredByResourcePack = cardUsesResourcePackCoverage(card)
  const coveredByCredits = cardUsesCreditsCoverage(card)
  const windows: QuotaWindowItem[] = livePlanWindows(card.rings, card.accountPlan).map((ring) => ({
    ring,
    analysis: analyzeQuotaWindow(
      {
        limit: ring.limit,
        percent: ring.percent,
        level: ring.level,
        reached: ring.reached,
        coveredByCredits,
        coveredByResourcePack,
      },
      now,
    ),
    percent: ring.percent,
    resetsAt: ring.limit.resetsAt,
  }))
  const mainIds = new Set(
    summarizeAgentPlanLimits(
      windows.map((item) => item.ring.limit),
      { harnessId: card.harnessId, now, keepExpired: true },
    ).poolWindows.map((limit) => limit.window),
  )
  const main = windows.filter((item) => mainIds.has(item.ring.limit.window))
  const groups = groupQuotaWindows(
    windows,
    (item) => item.ring.limit,
    (limit) => limitShortScope(limit),
  )
  return {
    key: card.key,
    attention: card.accountPlan?.attention,
    expiresOn: card.accountPlan?.subscription?.date?.day,
    name: card.name,
    tier: card.tier,
    state: card.state,
    card,
    windows,
    main,
    groups,
    showGroupHeadings: showQuotaGroupHeadings(groups),
  }
}

export interface ExternalQuotaSectionModel {
  prefKey: string
  hostId: string | null
  source: ExternalQuotaSourceRef
  cards: QuotaCardModel[]
  mergedCount: number
  /** Whether the user opted this source into the main ring & summary tile. */
  inRing: boolean
  /** True when included automatically because no native subscription accounts exist. */
  autoInRing: boolean
  collapsed: boolean
}

export interface QuotaWindowItem {
  ring: CardRing
  analysis: QuotaWindowAnalysis
  percent: number
  resetsAt: number | null
}

export interface QuotaCardModel {
  attention?: PlanAttention
  expiresOn?: string
  key: string
  name: string
  tier: string | null
  state: UsageCard['state']
  card: UsageCard
  windows: QuotaWindowItem[]
  main: QuotaWindowItem[]
  groups: QuotaWindowGroup<QuotaWindowItem>[]
  showGroupHeadings: boolean
}

export interface PlanQuotaState {
  providerHosts?: readonly (string | null)[]
  walletCards?: UsageCard[]
  cards: QuotaCardModel[]
  /** External quota sections (plugins & HTTP Model Providers) after global N-to-1 deduplication. */
  externalSections: ExternalQuotaSectionModel[]
  /** External sources hidden because 100% of their accounts were merged into existing cards. */
  hiddenMergedSources: ReconciledExternalSourceGroup[]
  /** De-noised cards represented in the summary tile and mini rings. */
  summaryCards: QuotaCardModel[]
  summary: QuotaTileSummary
  unreported: AgentStatus[]
  limitsOff: AgentStatus[]
  named: boolean
  readAt: number
  reading: boolean
  scope?: string
  sort: QuotaSortMode
  now: number
  refreshAll: () => void
  retryCard: (cardKey: string, target?: PlanTarget) => void
  retryExternalSource: (hostId: string | null, sourceKey: string) => void
  toggleExternalInRing: (prefKey: string) => void
  toggleExternalCollapsed: (prefKey: string) => void
  /** Reports which native card keys currently intersect the Usage scroll viewport. */
  setVisibleKeys?: (keys: ReadonlySet<string>) => void
}

/**
 * Loads, analyzes, sorts, and summarizes plan-quota cards for the active Usage host filter.
 * Batches quota reads per host, prioritizes visible cards, skips fresh hidden cards, and
 * coalesces incoming updates so large account lists stay responsive.
 */
export function usePlanQuota(
  used: Readonly<Record<string, readonly AgentId[]>>,
  activeView: UsageViewMode,
): PlanQuotaState {
  const host = useUsageHost()
  const hostKey = host.kind === 'all' ? '*' : (host.hostId ?? '')
  const singleHostId = host.kind === 'one' ? host.hostId : null
  const now = useNow()
  const otherHostIds = useHostsStore(useShallow((s) => otherHosts(s).map((h) => h.id)))
  const hostIds = useMemo(
    () => (host.kind === 'all' ? [null, ...otherHostIds] : [singleHostId]),
    [host.kind, singleHostId, otherHostIds],
  )
  const providersByHost = useAgentProvidersStore((s) => s.byHost)
  const away = useUsageHostAway() !== null
  const sort = usePlanOrderStore((s) => s.sort)
  const onlineHosts = useHostsStore((s) =>
    otherHosts(s)
      .filter((h) => h.connection.state === 'online')
      .map((h) => h.id)
      .join('\0'),
  )
  const { byHost: externalByHost, loading: externalLoading } = useHostsExternalQuotas(hostIds)
  const ringSources = useExternalQuotasStore((s) => s.ringSources)
  const collapsedSources = useExternalQuotasStore((s) => s.collapsedSources)

  const [scopeState, setScopeState] = useState<{
    hostKey: string
    hostIds: readonly (string | null)[]
    providersByHost: Record<string, HostProviderState>
    agents: AgentsSnapshot
    visibleKeys: ReadonlySet<string> | null
    requested: RequestedPlanLimitReads
    planned: ReadonlyMap<string, PlannedQuotaRead>
    reads: PlanReads
    refreshing: boolean
  }>(() => ({
    hostKey,
    hostIds,
    providersByHost,
    agents: readAgentsSnapshot(hostIds, providersByHost),
    visibleKeys: null,
    requested: EMPTY_REQUESTED_PLAN_LIMITS,
    planned: EMPTY_PLANNED_READS,
    reads: EMPTY_READS,
    refreshing: false,
  }))

  // Reset per-host read tracking and observed viewport keys when switching computers, and sync
  // snapshot when host list or provider settings change.
  if (scopeState.hostKey !== hostKey) {
    setScopeState({
      hostKey,
      hostIds,
      providersByHost,
      agents: readAgentsSnapshot(hostIds, providersByHost),
      visibleKeys: null,
      requested: EMPTY_REQUESTED_PLAN_LIMITS,
      planned: EMPTY_PLANNED_READS,
      reads: EMPTY_READS,
      refreshing: false,
    })
  } else if (scopeState.hostIds !== hostIds || scopeState.providersByHost !== providersByHost) {
    setScopeState((prev) =>
      prev.hostKey !== hostKey
        ? prev
        : {
            ...prev,
            hostIds,
            providersByHost,
            agents: readAgentsSnapshot(hostIds, providersByHost),
          },
    )
  }

  const shownHosts = scopeState.agents.shownHosts
  const allReadings = scopeState.agents.allReadings
  const readings = useMemo(
    () => (SUBSCRIPTION_ACCOUNTS ? newestReadings(shownHosts) : allReadings),
    [allReadings, shownHosts],
  )
  const customOrder = usePlanCardOrder(shownHosts)
  const shownHostIds = useMemo(() => shownHosts.map((h) => h.hostId), [shownHosts])

  // Opening the page reads the model providers' balances again, on each computer it shows.
  const balanceHosts = shownHostIds.map((id) => id ?? '').join('\0')
  useEffect(() => {
    if (away || shownHostIds.length === 0) return
    const online = new Set(onlineHosts.split('\0'))
    for (const id of balanceHosts.split('\0')) {
      if (id === '') refreshHostProviderBalances(null)
      else if (online.has(id)) refreshHostProviderBalances(id)
    }
    // The ids are compared by value: the list is new whenever an agent's status changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [away, balanceHosts, onlineHosts])

  const requested =
    scopeState.hostKey === hostKey ? scopeState.requested : EMPTY_REQUESTED_PLAN_LIMITS
  const planned = scopeState.hostKey === hostKey ? scopeState.planned : EMPTY_PLANNED_READS
  const reads = scopeState.hostKey === hostKey ? scopeState.reads : EMPTY_READS

  const onlineWays = useCallback(
    (options?: { force?: boolean }) => {
      const online = new Set(onlineHosts ? onlineHosts.split('\0') : [])
      const connected = (id: string | null) => id === null || online.has(id)
      return SUBSCRIPTION_ACCOUNTS
        ? limitWays(shownHosts, connected, options)
        : planLimitWays(connected, options)
    },
    [onlineHosts, shownHosts],
  )

  const {
    cards: collected,
    unreported,
    limitsOff,
  } = useMemo(
    () => usageCards(shownHosts, readings, used, reads, now, SUBSCRIPTION_ACCOUNTS, true),
    [shownHosts, readings, used, reads, now],
  )

  const rawCards = useMemo(() => collected.filter((c) => !c.walletName), [collected])
  const walletCards = useMemo(() => collected.filter((c) => c.walletName), [collected])
  const reconciled = useMemo(() => {
    const nativeInputs: NativeDedupCardInput[] = rawCards.map((card) => ({
      key: card.key,
      harnessId: card.harnessId,
      name: card.name,
      email: card.email,
      accountId: card.accountId,
      hostId: card.hostId,
      limits: [...card.rings.map((r) => r.limit), ...(card.unmeasured ?? [])],
      balances: card.balances,
      readAt: card.readAt,
    }))
    const externalSources: HostExternalQuotaSource[] = []
    const externalCards: HostExternalQuotaCard[] = []
    for (const id of shownHostIds) {
      const snap = externalByHost[externalQuotaHostKey(id)]?.snapshot
      if (!snap) continue
      for (const source of snap.sources) externalSources.push({ hostId: id, source })
      for (const card of snap.cards) externalCards.push({ hostId: id, card })
    }
    return reconcileExternalQuotas({
      nativeCards: nativeInputs,
      externalSources,
      externalCards,
    })
  }, [rawCards, shownHostIds, externalByHost])

  const analyze = useMemo(() => analysisCache(now), [now])
  const cards = useMemo(() => {
    const inputs = rawCards.map((card) => {
      const overlay = reconciled.nativeOverlays.get(card.key)
      if (!overlay) return card
      const rings = cardRings(overlay.limits, now)
      const unmeasured = overlay.limits.filter(
        (l) => l.usedPercent === null && l.amount !== undefined,
      )
      const hasData = rings.length > 0 || unmeasured.length > 0 || overlay.balances.length > 0
      const mergedCard: UsageCard = {
        ...card,
        rings,
        ...(unmeasured.length > 0 ? { unmeasured } : { unmeasured: undefined }),
        balances: overlay.balances,
        readAt: overlay.readAt,
        state:
          card.state === 'reading' || (SUBSCRIPTION_ACCOUNTS && card.state === 'failed')
            ? card.state
            : hasData
              ? 'ready'
              : card.state,
        provenance: overlay.provenance,
        mergedExternalCount: overlay.mergedExternalCount,
      }
      return mergedCard
    })
    return sortQuotaCards(analyze(inputs), sort, now, customOrder)
  }, [rawCards, reconciled.nativeOverlays, now, sort, customOrder, analyze])

  const nextReads = useMemo(
    () =>
      away
        ? EMPTY_LIMIT_WAYS
        : selectPlanLimitReads({
            away,
            subscriptions: SUBSCRIPTION_ACCOUNTS,
            shownHosts,
            readings,
            used,
            waysByKey: onlineWays(),
            requested,
          }),
    [away, shownHosts, readings, used, onlineWays, requested],
  )

  // Decide once which newly requested cards will actually be read vs skipped, using the same
  // visible-key set for both the `reading` state and the effect dispatch below.
  if (nextReads.size > 0 && scopeState.hostKey === hostKey) {
    const totalCount = Math.max(cards.length, requested.entries.size + nextReads.size)
    const smallSet = totalCount <= QUOTA_SMALL_ACCOUNT_COUNT
    const visible = effectiveVisibleKeys(cards, activeView, scopeState.visibleKeys)
    const index = buildQuotaReadIndex(cards, shownHosts, visible)
    const toRead: QuotaReadCandidate[] = []
    const skipped: QuotaReadCandidate[] = []
    let fallbackIndex = cards.length
    for (const [key, ways] of nextReads) {
      const candidate = quotaCandidateForWay(key, ways, index, fallbackIndex++, smallSet)
      if (shouldReadQuotaCard(candidate, now, { force: false })) toRead.push(candidate)
      else skipped.push(candidate)
    }
    const ordered = orderQuotaReads(toRead, now)
    const batchPlans: PlannedQuotaRead[] = [
      ...ordered.map((item) => {
        const { tier, resetAt } = quotaReadPriority(item, now)
        return {
          key: item.key,
          ways: item.ways,
          read: true,
          priority: tier + 1,
          resetAt,
          order: item.order,
        }
      }),
      ...skipped.map((item) => ({
        key: item.key,
        ways: item.ways,
        read: false,
        priority: 4,
        resetAt: Number.POSITIVE_INFINITY,
        order: item.order,
      })),
    ]
    setScopeState((prev) => {
      if (prev.hostKey !== hostKey) return prev
      const nextReadStates = { ...prev.reads }
      const nextPlanned = new Map(prev.planned)
      for (const plan of batchPlans) {
        nextPlanned.set(plan.key, plan)
        if (plan.read) nextReadStates[plan.key] = { state: 'reading' }
      }
      return {
        ...prev,
        requested: mergeRequestedPlanLimits(prev.requested, nextReads),
        planned: nextPlanned,
        reads: nextReadStates,
      }
    })
  }

  const hostIdsRef = useRef(hostIds)
  const providersRef = useRef(providersByHost)
  const shownHostsRef = useRef(shownHosts)
  const cardsRef = useRef(cards)
  const activeViewRef = useRef(activeView)
  const agentsSourceRef = useRef(scopeState.agents.source)
  const cardCountRef = useRef(Math.max(cards.length, requested.entries.size))
  const visibleKeysRef = useRef<ReadonlySet<string> | null>(null)
  const skippedInitialRef = useRef<Map<string, readonly PlanLimitReadWay[]>>(new Map())
  const hasDrawnReadingRef = useRef(false)
  const dispatchedRef = useRef<{ hostKey: string; keys: Set<string> }>({
    hostKey,
    keys: new Set(),
  })
  const requests = useRef(new PlanReadRequests())
  const mountedRef = useRef(true)

  const schedulerRef = useRef<{ hostKey: string; scheduler: QuotaReadScheduler } | null>(null)
  const ensureScheduler = useCallback((forHostKey: string): QuotaReadScheduler => {
    if (schedulerRef.current && schedulerRef.current.hostKey === forHostKey) {
      return schedulerRef.current.scheduler
    }
    schedulerRef.current?.scheduler.stop()
    const scheduler = new QuotaReadScheduler({
      readWay: (way, opts) => refreshLimits(way.agentId, way.hostId, opts),
    })
    schedulerRef.current = { hostKey: forHostKey, scheduler }
    return scheduler
  }, [])

  const batcherRef = useRef<CoalescedBatcher<QuotaCommitEvent> | null>(null)
  const ensureBatcher = useCallback((): CoalescedBatcher<QuotaCommitEvent> => {
    if (batcherRef.current) return batcherRef.current
    const batcher = new CoalescedBatcher<QuotaCommitEvent>(
      (events) => {
        if (!mountedRef.current) return
        const refreshAgents = events.some((event) => event.kind === 'agents')
        setScopeState((prev) => {
          let nextReads = prev.reads
          for (const event of events) {
            if (event.kind !== 'read' || event.hostKey !== prev.hostKey) continue
            if (event.cancelled) {
              if (nextReads[event.key]?.state === 'reading') {
                const updated = { ...nextReads }
                delete updated[event.key]
                nextReads = updated
              }
              continue
            }
            if (event.skipped && nextReads[event.key]?.state === 'succeeded') continue
            nextReads = finishPlanRead(
              nextReads,
              event.key,
              event.message,
              SUBSCRIPTION_ACCOUNTS ? event.through : undefined,
              event.target,
            )
          }
          const nextAgents = refreshAgents
            ? readAgentsSnapshot(hostIdsRef.current, providersRef.current)
            : prev.agents
          if (nextReads === prev.reads && nextAgents === prev.agents) return prev
          return { ...prev, agents: nextAgents, reads: nextReads }
        })
      },
      {
        intervalMs: () =>
          cardCountRef.current <= QUOTA_SMALL_ACCOUNT_COUNT ? 0 : QUOTA_COMMIT_COALESCE_MS,
      },
    )
    batcherRef.current = batcher
    return batcher
  }, [])

  useLayoutEffect(() => {
    hostIdsRef.current = hostIds
    providersRef.current = providersByHost
    shownHostsRef.current = shownHosts
    cardsRef.current = cards
    activeViewRef.current = activeView
    agentsSourceRef.current = scopeState.agents.source
    cardCountRef.current = Math.max(cards.length, requested.entries.size)
  })

  useEffect(() => {
    mountedRef.current = true
    const batcher = ensureBatcher()
    const unsubscribe = useAgentsStore.subscribe((next, prev) => {
      if (!agentsSliceChanged(prev, next)) return
      const urgent = hasNewQuotaReading(prev, next, hostIdsRef.current)
      const immediate = urgent && !hasDrawnReadingRef.current
      if (urgent) hasDrawnReadingRef.current = true
      batcher.push({ kind: 'agents' }, { immediate })
    })
    // Catch any store update that landed between the initial render snapshot and subscribing.
    const current = useAgentsStore.getState()
    const snap = agentsSourceRef.current
    if (agentsSliceChanged(snap, current)) {
      if (hasNewQuotaReading(snap, current, hostIdsRef.current)) {
        hasDrawnReadingRef.current = true
      }
      batcher.push({ kind: 'agents' }, { immediate: true })
    }
    return () => {
      mountedRef.current = false
      unsubscribe()
      schedulerRef.current?.scheduler.stop()
      schedulerRef.current = null
      batcherRef.current?.dispose()
      batcherRef.current = null
    }
  }, [ensureBatcher])

  const readCard = useCallback(
    async (
      key: string,
      ways: readonly PlanLimitReadWay[],
      mode: 'initial' | 'retry' | 'refresh' | 'background',
      options?: {
        target?: PlanTarget
        priority?: number
        resetAt?: number
        order?: number
      },
    ) => {
      const target = options?.target
      const track = mode !== 'background' || SUBSCRIPTION_ACCOUNTS
      const accept = track ? requests.current.start(key) : undefined
      let message: string | undefined
      let through = target && ways[0]
      let before: AgentStatus | undefined
      let cancelled = false

      if (target && !reachable(target.hostId)) {
        message = errorMessage({ code: 'host_offline' })
      } else {
        const scheduler = ensureScheduler(hostKey)
        const outcome = await scheduler.enqueue({
          key,
          ways,
          force: mode === 'retry' || mode === 'refresh',
          priority: options?.priority ?? (mode === 'retry' ? 0 : 1),
          resetAt: options?.resetAt ?? Number.POSITIVE_INFINITY,
          order: options?.order ?? 0,
          onAttempt: (way) => {
            through = way
            if (track && mode === 'background') before = agentForRead(way)
          },
        })
        if (outcome.status === 'cancelled') {
          cancelled = true
        } else if (outcome.status === 'failed') {
          through = outcome.through ?? through
          message = errorMessage(outcome.error)
          console.warn(planReadWarning(message))
        } else {
          through = outcome.through
        }
      }

      if (!accept?.() || !mountedRef.current) return
      if (cancelled) {
        ensureBatcher().push({
          kind: 'read',
          hostKey,
          key,
          cancelled: true,
          target: !!target,
          skipped: false,
        })
        return
      }
      if (
        target &&
        !samePlanOwner(
          target.agent,
          agentsOn(useAgentsStore.getState(), target.hostId).byId[target.agent.id],
        )
      ) {
        message = undefined
        through = undefined
      }
      // A host in backoff resolves without reading. Keep the computer that supplied the limits.
      const skipped = Boolean(through && message === undefined && unchangedFailure(before, through))
      const immediate = !skipped && !hasDrawnReadingRef.current
      if (!skipped) hasDrawnReadingRef.current = true
      ensureBatcher().push(
        {
          kind: 'read',
          hostKey,
          key,
          message,
          through,
          target: !!target,
          skipped,
        },
        { immediate },
      )
    },
    [ensureBatcher, ensureScheduler, hostKey],
  )

  useEffect(() => {
    if (dispatchedRef.current.hostKey !== hostKey) {
      requests.current.clear()
      dispatchedRef.current = { hostKey, keys: new Set() }
      visibleKeysRef.current = null
      skippedInitialRef.current.clear()
      hasDrawnReadingRef.current = false
      const batcher = ensureBatcher()
      batcher.reset()
      ensureScheduler(hostKey)
      // Ensure the newly selected host renders the latest store state after discarding prior reads.
      const current = useAgentsStore.getState()
      if (agentsSliceChanged(agentsSourceRef.current, current)) {
        batcher.push({ kind: 'agents' }, { immediate: true })
      }
    }
    const undispatched: PlannedQuotaRead[] = []
    for (const [key, plan] of planned) {
      if (dispatchedRef.current.keys.has(key)) continue
      dispatchedRef.current.keys.add(key)
      undispatched.push(plan)
    }
    if (undispatched.length === 0) return

    cardCountRef.current = Math.max(cardsRef.current.length, planned.size, undispatched.length)
    for (const plan of undispatched) {
      if (plan.read) {
        skippedInitialRef.current.delete(plan.key)
        void readCard(plan.key, plan.ways, 'initial', {
          priority: plan.priority,
          resetAt: plan.resetAt,
          order: plan.order,
        })
      } else {
        skippedInitialRef.current.set(plan.key, plan.ways)
      }
    }
  }, [ensureBatcher, ensureScheduler, hostKey, planned, readCard])

  const setVisibleKeys = useCallback(
    (keys: ReadonlySet<string>) => {
      visibleKeysRef.current = keys
      setScopeState((prev) => {
        if (prev.hostKey !== hostKey || sameStringSet(prev.visibleKeys, keys)) return prev
        return { ...prev, visibleKeys: keys }
      })
      if (schedulerRef.current?.hostKey === hostKey) {
        schedulerRef.current.scheduler.updateVisibility(keys)
      }
      if (away || skippedInitialRef.current.size === 0) return
      const expandedVisible = expandWayKeys(keys)
      const currentCards = cardsRef.current
      const orderByWay = buildCardOrderByWayKey(currentCards)
      const revealed: Array<{ key: string; ways: readonly PlanLimitReadWay[]; order: number }> = []
      for (const [wayKey, ways] of [...skippedInitialRef.current]) {
        if (!expandedVisible.has(wayKey)) continue
        skippedInitialRef.current.delete(wayKey)
        revealed.push({
          key: wayKey,
          ways,
          order: orderByWay.get(wayKey) ?? currentCards.length,
        })
      }
      if (revealed.length === 0) return
      revealed.sort((a, b) => a.order - b.order)
      for (const item of revealed) {
        void readCard(item.key, item.ways, 'background', {
          priority: 1,
          order: item.order,
        })
      }
    },
    [away, hostKey, readCard],
  )

  // Re-read visible accounts when switching to the quota view (throttled per-host by default;
  // hidden accounts read cleanly within 5 minutes are skipped and remembered for scroll reveal).
  const prevViewRef = useRef<UsageViewMode>(activeView)
  useEffect(() => {
    const switchedToQuota = prevViewRef.current !== 'quota' && activeView === 'quota'
    prevViewRef.current = activeView
    if (!switchedToQuota || away) return
    const nowMs = Date.now()
    const waysByKey = onlineWays()
    const currentCards = cardsRef.current
    const visible = effectiveVisibleKeys(currentCards, 'quota', visibleKeysRef.current)
    const index = buildQuotaReadIndex(currentCards, shownHostsRef.current, visible)
    const matchedEntries: Array<[string, readonly PlanLimitReadWay[]]> = []
    for (const [key, ways] of waysByKey) {
      if (ways.length > 0 && index.cardsByWayKey.has(key)) matchedEntries.push([key, ways])
    }
    const smallSet =
      Math.max(currentCards.length, matchedEntries.length) <= QUOTA_SMALL_ACCOUNT_COUNT
    const toRead: QuotaReadCandidate[] = []
    for (let i = 0; i < matchedEntries.length; i++) {
      const [key, ways] = matchedEntries[i]!
      const candidate = quotaCandidateForWay(key, ways, index, currentCards.length + i, smallSet)
      if (shouldReadQuotaCard(candidate, nowMs, { force: false })) {
        skippedInitialRef.current.delete(candidate.key)
        toRead.push(candidate)
      } else {
        skippedInitialRef.current.set(candidate.key, candidate.ways)
      }
    }
    for (const item of orderQuotaReads(toRead, nowMs)) {
      const { tier, resetAt } = quotaReadPriority(item, nowMs)
      void readCard(item.key, item.ways, 'background', {
        priority: tier + 1,
        resetAt,
        order: item.order,
      })
    }
    const online = new Set(onlineHosts ? onlineHosts.split('\0') : [])
    for (const id of shownHostIds) {
      if (id === null || online.has(id)) {
        void refreshExternalQuotas(id)
      }
    }
  }, [activeView, away, onlineHosts, onlineWays, readCard, shownHostIds])

  // Re-read expired windows immediately while staying on the page.
  const expiredRef = useRef<Map<string, string>>(new Map())
  const expiryWays = SUBSCRIPTION_ACCOUNTS ? onlineWays : planLimitWays
  const expiredTokens = rawCards
    .map((card) => {
      const expired = card.rings
        .filter(
          (ring) =>
            ring.limit.resetsAt !== null &&
            ring.limit.resetsAt <= now &&
            ring.limit.observedAt < ring.limit.resetsAt,
        )
        .map((ring) => `${ring.limit.window}@${ring.limit.resetsAt}`)
      if (!expired.length) return null
      // Account keys can contain both line breaks and the token separator.
      const key = SUBSCRIPTION_ACCOUNTS ? encodeURIComponent(card.key) : card.key
      return `${key}=${expired.join(',')}`
    })
    .filter((entry): entry is string => entry !== null)
    .join('\n')

  useEffect(() => {
    if (away || !expiredTokens) {
      if (!expiredTokens) expiredRef.current.clear()
      return
    }
    const waysByKey = expiryWays()
    const currentKeys = new Set<string>()
    for (const line of expiredTokens.split('\n')) {
      const sep = line.indexOf('=')
      if (sep <= 0) continue
      const key = line.slice(0, sep)
      const cardKey = SUBSCRIPTION_ACCOUNTS ? decodeURIComponent(key) : key
      const sig = line.slice(sep + 1)
      currentKeys.add(cardKey)
      if (expiredRef.current.get(cardKey) === sig) continue
      const matchedWays = findWayForCard(cardKey, waysByKey)
      if (!matchedWays || matchedWays.length === 0) continue
      expiredRef.current.set(cardKey, sig)
      void readCard(cardKey, matchedWays, 'background', { priority: 2 })
    }
    for (const key of expiredRef.current.keys()) {
      if (!currentKeys.has(key)) expiredRef.current.delete(key)
    }
  }, [away, expiredTokens, expiryWays, readCard])

  const retryCard = useCallback(
    (cardKey: string, target?: PlanTarget) => {
      if (away) return
      const retry = (ways: readonly PlanLimitReadWay[]) => {
        setScopeState((prev) =>
          prev.hostKey !== hostKey
            ? prev
            : {
                ...prev,
                reads: {
                  ...prev.reads,
                  [cardKey]: { state: 'reading', target: target && ways[0], recheck: !!target },
                },
              },
        )
        void readCard(cardKey, ways, 'retry', { target, priority: 0 })
      }
      if (SUBSCRIPTION_ACCOUNTS && target) {
        const { hostId, agent } = target
        const current = agentsOn(useAgentsStore.getState(), hostId).byId[agent.id]
        if (
          !current ||
          !samePlanOwner(agent, current) ||
          current.disabled ||
          current.registered === false ||
          isAgentOfficialDisabled(useAgentProvidersStore.getState().byHost, hostId, current)
        )
          return
        // Do not fall back to another computer: only this agent can clear its stopped flag.
        retry([{ hostId, agentId: agent.id }])
        return
      }
      const matchedWays = findWayForCard(cardKey, onlineWays())
      if (matchedWays?.length) retry(matchedWays)
    },
    [away, hostKey, onlineWays, readCard],
  )

  const retryExternalSource = useCallback(
    (targetHostId: string | null, sourceKey: string) => {
      if (away) return
      void refreshExternalQuotas(targetHostId, { sourceKey, force: true })
    },
    [away],
  )

  const refreshAll = useCallback(() => {
    if (away) return
    const nowMs = Date.now()
    const waysByKey = onlineWays({ force: true })
    const expandedCardKeys = expandWayKeys(collected.map((c) => c.key))
    // Administrator-managed accounts have no card, so the button is their only way back to one.
    const managedKeys = new Set(
      shownHosts.flatMap(({ hostId, agents }) =>
        agents
          .filter((agent) => agent.limitsReason === 'administrator-managed')
          .map((agent) => {
            const account = accountKey(agent)
            return account === null ? ownKey(hostId, agent.id) : accountCardKey(account)
          }),
      ),
    )
    const entries: Array<[string, readonly PlanLimitReadWay[]]> = []
    for (const [wayKey, ways] of waysByKey) {
      if (
        ways.length > 0 &&
        (rawCards.length === 0 || expandedCardKeys.has(wayKey) || managedKeys.has(wayKey))
      ) {
        entries.push([wayKey, ways])
      }
    }
    const online = new Set(onlineHosts ? onlineHosts.split('\0') : [])
    const externalHostsToRefresh = shownHostIds.filter((id) => id === null || online.has(id))
    if (entries.length === 0 && externalHostsToRefresh.length === 0) return

    skippedInitialRef.current.clear()
    hasDrawnReadingRef.current = false
    const batcher = ensureBatcher()
    batcher.flush()
    batcher.reset()
    const currentCards = cardsRef.current
    const smallSet = Math.max(currentCards.length, entries.length) <= QUOTA_SMALL_ACCOUNT_COUNT
    const viewportVisible = effectiveVisibleKeys(
      currentCards,
      activeViewRef.current,
      visibleKeysRef.current,
    )
    const index = buildQuotaReadIndex(currentCards, shownHostsRef.current, viewportVisible)
    const ordered = orderQuotaReads(
      entries.map(([key, ways], i) =>
        quotaCandidateForWay(key, ways, index, currentCards.length + i, smallSet),
      ),
      nowMs,
    )
    setScopeState((prev) => (prev.hostKey === hostKey ? { ...prev, refreshing: true } : prev))
    for (const id of externalHostsToRefresh) refreshHostProviderBalances(id)
    const tasks: Promise<unknown>[] = [
      ...ordered.map((item) => {
        const { tier, resetAt } = quotaReadPriority(item, nowMs)
        return readCard(item.key, item.ways, 'refresh', {
          priority: tier + 1,
          resetAt,
          order: item.order,
        })
      }),
      ...externalHostsToRefresh.map((id) => refreshExternalQuotas(id, { force: true })),
    ]
    void Promise.allSettled(tasks).finally(() => {
      if (!mountedRef.current) return
      setScopeState((prev) => (prev.hostKey === hostKey ? { ...prev, refreshing: false } : prev))
    })
  }, [
    away,
    ensureBatcher,
    collected,
    hostKey,
    onlineHosts,
    onlineWays,
    rawCards,
    readCard,
    shownHostIds,
    shownHosts,
  ])

  const { externalSections, summaryCards } = useMemo(() => {
    const hasNative = cards.length > 0
    const sections: ExternalQuotaSectionModel[] = []
    const includedExternalCards: QuotaCardModel[] = []

    for (const group of reconciled.groups) {
      if (group.hiddenBecauseAllMerged || group.source.state === 'disabled') continue
      const prefKey = externalSourcePrefKey(group.hostId, group.source.sourceKey)
      const inRing = Boolean(ringSources[prefKey])
      const autoInRing = !hasNative
      const collapsed = Boolean(collapsedSources[prefKey])

      const analyzedCards = group.cards.map((entry) =>
        analyzeCardModel(externalUsageCard(entry, now), now),
      )
      const sortedCards = sortQuotaCards(analyzedCards, sort, now, customOrder)

      sections.push({
        prefKey,
        hostId: group.hostId,
        source: group.source,
        cards: sortedCards,
        mergedCount: group.mergedCount,
        inRing,
        autoInRing,
        collapsed,
      })

      if (autoInRing || inRing) {
        const denoisedKeys = new Set(
          selectDenoisedExternalCards(group.cards.map((c) => c.card)).map(
            (c) => `${group.hostId ?? ''}\0${c.key}`,
          ),
        )
        for (const model of sortedCards) {
          if (denoisedKeys.has(model.key)) includedExternalCards.push(model)
        }
      }
    }

    return {
      externalSections: sections,
      summaryCards: hasNative ? [...cards, ...includedExternalCards] : includedExternalCards,
    }
  }, [cards, reconciled.groups, ringSources, collapsedSources, now, sort, customOrder])

  const summary = useMemo(() => summarizeQuotaCards(summaryCards, now), [summaryCards, now])
  const readAt = useMemo(() => {
    const nativeMax = Math.max(0, ...rawCards.map((card) => card.readAt ?? 0))
    const extMax = Math.max(
      0,
      ...externalSections.map((sec) => sec.source.readAt ?? 0),
      ...externalSections.flatMap((sec) => sec.cards.map((c) => c.card.readAt ?? 0)),
    )
    return Math.max(nativeMax, extMax)
  }, [rawCards, externalSections])
  const reading =
    scopeState.refreshing ||
    externalLoading ||
    Object.values(reads).some((read) => read?.state === 'reading')

  return {
    cards,
    providerHosts: shownHostIds,
    walletCards,
    externalSections,
    hiddenMergedSources: reconciled.hiddenMergedSources,
    summaryCards,
    summary,
    unreported,
    limitsOff,
    named: shownHosts.length > 1,
    readAt,
    reading,
    scope: hostKey,
    sort,
    now,
    refreshAll,
    retryCard,
    retryExternalSource,
    toggleExternalInRing: toggleExternalSourceInRing,
    toggleExternalCollapsed: toggleExternalSourceCollapsed,
    setVisibleKeys,
  }
}
