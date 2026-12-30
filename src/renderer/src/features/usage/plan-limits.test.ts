import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlanLimit } from '@shared/agent-host'
import type { AgentId, HarnessId } from '@shared/thread'
import { shortLimitScope, type LimitView } from '@shared/plan-limits'
import { sortQuotaCards, summarizeQuotaCards } from '@shared/plan-quota'
import { PlanRings, type PlanRing } from '@renderer/components/plan-rings'
import type { UsageCard } from './plan-cards'
import type { PlanQuotaState, QuotaCardModel } from './use-plan-quota'

// ---- Minimal React hooks test harness (no react-dom dependency) ----

interface MemoSlot {
  deps: readonly unknown[] | undefined
  value: unknown
}

interface HookInstance {
  cursor: number
  states: { value: unknown }[]
  memos: (MemoSlot | undefined)[]
  rendering: boolean
  renderDirty: boolean
  mounted: boolean
  renderFn: () => unknown
  lastResult: unknown
}

let activeInstance: HookInstance | null = null
let idCounter = 0

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next || prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i++) if (!Object.is(prev[i], next[i])) return true
  return false
}

function runRender<T>(inst: HookInstance): T {
  const prev = activeInstance
  activeInstance = inst
  inst.rendering = true
  try {
    let passes = 0
    do {
      inst.renderDirty = false
      inst.cursor = 0
      inst.lastResult = inst.renderFn()
      passes += 1
      if (passes > 25) throw new Error('Too many render-phase state updates')
    } while (inst.renderDirty)
  } finally {
    inst.rendering = false
    activeInstance = prev
  }
  return inst.lastResult as T
}

function mountComponent<T>(renderFn: () => T) {
  const inst: HookInstance = {
    cursor: 0,
    states: [],
    memos: [],
    rendering: false,
    renderDirty: false,
    mounted: true,
    renderFn,
    lastResult: undefined,
  }
  runRender<T>(inst)
  return {
    get current(): T {
      return inst.lastResult as T
    },
    rerender(nextRender?: () => T): T {
      if (nextRender) inst.renderFn = nextRender
      return runRender<T>(inst)
    },
    unmount(): void {
      inst.mounted = false
    },
  }
}

// What reads the theme's templates also reads the platform as it loads, and there is no page here.
vi.hoisted(() => vi.stubGlobal('window', { kettu: { platform: 'darwin' } }))

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react')
  return {
    ...actual,
    useId: () => {
      const inst = activeInstance
      if (!inst) return actual.useId()
      const idx = inst.cursor++
      if (!(idx in inst.states)) inst.states[idx] = { value: `test-id-${++idCounter}` }
      return inst.states[idx]!.value as string
    },
    useState: <S>(initial: S | (() => S)) => {
      const inst = activeInstance
      if (!inst) return actual.useState(initial)
      const idx = inst.cursor++
      if (!(idx in inst.states)) {
        inst.states[idx] = {
          value: typeof initial === 'function' ? (initial as () => S)() : initial,
        }
      }
      const setState = (next: S | ((prev: S) => S)) => {
        if (!inst.mounted) return
        const prev = inst.states[idx]!.value as S
        const resolved = typeof next === 'function' ? (next as (p: S) => S)(prev) : next
        if (Object.is(prev, resolved)) return
        inst.states[idx]!.value = resolved
        if (inst.rendering) {
          inst.renderDirty = true
        } else {
          runRender(inst)
        }
      }
      return [inst.states[idx]!.value as S, setState] as const
    },
    useMemo: <T>(factory: () => T, deps: readonly unknown[]) => {
      const inst = activeInstance
      if (!inst) return actual.useMemo(factory, deps)
      const idx = inst.cursor++
      const slot = inst.memos[idx]
      if (!slot || depsChanged(slot.deps, deps)) {
        const value = factory()
        inst.memos[idx] = { deps, value }
        return value
      }
      return slot.value as T
    },
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps: readonly unknown[]) => {
      const inst = activeInstance
      if (!inst) return actual.useCallback(fn, deps)
      const idx = inst.cursor++
      const slot = inst.memos[idx]
      if (!slot || depsChanged(slot.deps, deps)) {
        inst.memos[idx] = { deps, value: fn }
        return fn
      }
      return slot.value as T
    },
  }
})

// ---- Module mocks ----

let currentLimitView: LimitView = 'used'

vi.mock('@dnd-kit/react', () => ({
  DragDropProvider: ({ children }: { children?: ReactNode }) => children ?? null,
  PointerSensor: {
    defaults: { activationConstraints: [] },
    configure: () => ({}),
  },
}))

vi.mock('@dnd-kit/react/sortable', () => ({
  isSortable: () => false,
  useSortable: () => ({ ref: undefined, isDragging: false }),
}))

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  }),
}))

vi.mock('@renderer/components/trans', () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}))

vi.mock('@renderer/components/affect/app-shell', () => ({
  Dropdown: () => null,
  Icon: () => null,
}))

vi.mock('@renderer/components/agents/agent-mark', () => ({
  AgentMark: () => null,
}))

vi.mock('@renderer/components/providers/provider-mark', () => ({
  ProviderMark: () => null,
}))

vi.mock('@renderer/components/plan-limit-view', () => ({
  LimitViewSwitch: () => null,
}))

vi.mock('@renderer/components/glide-list', () => ({
  GlideList: ({ children }: { children?: ReactNode }) => children ?? null,
}))

vi.mock('@renderer/components/ui/hover-card', () => ({
  HoverCard: ({ children }: { children?: ReactNode }) => children ?? null,
  HoverCardTrigger: ({ children }: { children?: ReactNode }) => children ?? null,
  HoverCardContent: () => null,
}))

vi.mock('@renderer/components/ui/spinner', () => ({
  Spinner: () => null,
}))

vi.mock('@renderer/features/sidebar/plan-usage', () => ({
  countdown: (ms: number) => `${Math.round(ms / 60_000)}m`,
  planReset: () => 'in 2d',
  planResetShort: () => '2d',
}))

vi.mock('@renderer/hooks/use-limit-view', () => ({
  useLimitView: () => currentLimitView,
}))

vi.mock('@renderer/lib/format', () => ({
  balanceLabel: (label: string) => label,
  calendarDate: () => 'Dec 21',
  clockTime: () => '12:00',
  limitLength: (limit: Pick<PlanLimit, 'label' | 'window'>) => limit.label || limit.window,
  limitShortScope: (limit: Pick<PlanLimit, 'label' | 'window'>) => shortLimitScope(limit),
  longAgo: () => '1m ago',
  monthDay: () => 'Dec 21',
  monthDayTime: () => 'Dec 21 12:00',
  planAmount: (used: number, total: number, unit: string) => `${used}/${total} ${unit}`,
  planBalance: (amount: number, unit: string) => `${amount} ${unit}`,
  shortAgo: () => '1m',
  subscriptionSeenAt: () => 'Dec 21',
}))

vi.mock('@renderer/lib/host', () => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

vi.mock('@renderer/lib/use-now', () => ({
  useNow: () => NOW,
}))

vi.mock('@renderer/lib/i18n', () => ({
  currentLocale: () => 'en',
}))

vi.mock('@renderer/stores/agents', () => ({
  agentsOn: () => ({ byId: {} }),
  isRunnableHarness: () => true,
  useAgentsStore: Object.assign((selector: (s: unknown) => unknown) => selector({}), {
    getState: () => ({ byId: {}, order: [], hosts: {} }),
    subscribe: () => () => {},
  }),
  usePlanReadings: () => ({}),
}))

vi.mock('@renderer/stores/agent-providers', () => ({
  isAgentOfficialDisabled: () => false,
  refreshHostProviderBalances: vi.fn(),
  useAgentProvidersStore: (selector: (s: unknown) => unknown) => selector({}),
}))

vi.mock('@renderer/stores/external-quotas', () => ({
  externalQuotaHostKey: () => '',
  externalSourcePrefKey: () => '',
  refreshExternalQuotas: vi.fn(),
  toggleExternalSourceCollapsed: vi.fn(),
  toggleExternalSourceInRing: vi.fn(),
  useExternalQuotasStore: (selector: (s: unknown) => unknown) => selector({}),
  useHostsExternalQuotas: () => ({}),
}))

vi.mock('@renderer/stores/hosts', () => ({
  otherHosts: () => [],
  useHostsStore: (selector: (s: unknown) => unknown) => selector({}),
}))

vi.mock('@renderer/stores/overlays', () => ({
  useOverlayPresence: () => {},
}))

vi.mock('@renderer/stores/plan-order', () => ({
  movePlanCard: vi.fn(),
  setPlanCardOrder: vi.fn(),
  setPlanQuotaSort: vi.fn(),
  usePlanCardOrder: () => [],
  usePlanOrderStore: { getState: () => ({ order: [] }) },
}))

vi.mock('@renderer/stores/settings', () => ({
  prefersReducedMotion: () => false,
}))

vi.mock('@renderer/stores/usage', () => ({
  openUsageAccount: vi.fn(),
  planLimitWays: () => [],
  reachable: () => true,
  readLimitsThrough: vi.fn(),
  useUsageHost: () => null,
  useUsageHostAgents: () => [],
  useUsageHostAway: () => false,
}))

vi.mock('@renderer/features/settings/host-sections', () => ({
  openHostSettingsItem: vi.fn(),
  openHostSettingsRow: vi.fn(),
}))

vi.mock('@renderer/stores/view', () => ({
  openMarketplace: vi.fn(),
  openProviderSettings: vi.fn(),
  openSettings: vi.fn(),
}))

vi.mock('@renderer/stores/window-host', () => ({
  useHostName: () => () => 'This computer',
}))

vi.mock('./spend-reset', () => ({
  SpendResetDialog: () => null,
}))

// ---- Element-tree helpers ----

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  out: ReactElement<Record<string, unknown>>[] = [],
): ReactElement<Record<string, unknown>>[] {
  if (
    node == null ||
    typeof node === 'boolean' ||
    typeof node === 'string' ||
    typeof node === 'number'
  ) {
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out)
    return out
  }
  if (isValidElement<Record<string, unknown>>(node)) {
    if (predicate(node)) out.push(node)
    if ('children' in node.props) findElements(node.props.children as ReactNode, predicate, out)
  }
  return out
}

function textContent(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (isValidElement<Record<string, unknown>>(node)) {
    return textContent(node.props.children as ReactNode)
  }
  return ''
}

// ---- Fixture builders ----

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 21, 12, 0, 0)

function makeLimit(overrides: Partial<PlanLimit> = {}): PlanLimit {
  return {
    window: 'seven_day',
    label: 'Weekly',
    usedPercent: 20,
    resetsAt: NOW + 3.5 * DAY,
    state: 'ok',
    observedAt: NOW - 30_000,
    ...overrides,
  }
}

let analyzeCardModelFn: typeof import('./use-plan-quota').analyzeCardModel
let cardRingsFn: typeof import('./plan-cards').cardRings

function makeCardModel(
  key: string,
  name: string,
  limits: readonly PlanLimit[],
  overrides: Partial<UsageCard> = {},
): QuotaCardModel {
  const agentId = overrides.agentId ?? 'claude-code'
  const harnessId = overrides.harnessId ?? 'claude-code'
  const card: UsageCard = {
    key,
    agentId,
    harnessId,
    hostId: null,
    name,
    email: null,
    plan: 'Claude Pro',
    tier: 'Pro',
    rings: cardRingsFn(limits, NOW),
    state: 'ready',
    readAt: NOW - 30_000,
    places: [{ hostId: null, agentId, agentName: name }],
    resets: null,
    showHostLabel: false,
    ...overrides,
  }
  return analyzeCardModelFn(card, NOW)
}

function makeQuotaState(summaryCards: QuotaCardModel[]): PlanQuotaState {
  return {
    cards: summaryCards,
    externalSections: [],
    hiddenMergedSources: [],
    summaryCards,
    summary: summarizeQuotaCards(summaryCards, NOW),
    unreported: [],
    limitsOff: [],
    named: false,
    readAt: NOW - 30_000,
    reading: false,
    sort: 'risk',
    now: NOW,
    refreshAll: vi.fn(),
    retryCard: vi.fn(),
    retryExternalSource: vi.fn(),
    toggleExternalInRing: vi.fn(),
    toggleExternalCollapsed: vi.fn(),
  }
}

// ---- Test suite ----

describe('QuotaSummaryTile', () => {
  let QuotaSummaryTile: typeof import('./plan-limits').QuotaSummaryTile
  let PlanWindows: typeof import('./plan-window-rows').PlanWindows

  beforeAll(async () => {
    ;({ QuotaSummaryTile } = await import('./plan-limits'))
    ;({ PlanWindows } = await import('./plan-window-rows'))
    ;({ analyzeCardModel: analyzeCardModelFn } = await import('./use-plan-quota'))
    ;({ cardRings: cardRingsFn } = await import('./plan-cards'))
  })

  beforeEach(() => {
    currentLimitView = 'used'
  })

  function renderTile(cards: QuotaCardModel[]) {
    const quota = makeQuotaState(cards)
    return mountComponent(() =>
      QuotaSummaryTile({
        quota,
        selected: true,
        id: 'quota-tab',
        panelId: 'quota-panel',
        onSelect: vi.fn(),
        onKeyDown: vi.fn(),
      }),
    )
  }

  /** The elements a component of the tile's renders, each time it is asked. */
  function rendered(tree: ReactNode, name: string) {
    return findElements(tree, (el) => typeof el.type === 'function' && el.type.name === name).map(
      (el) => {
        const component = el.type as (props: Record<string, unknown>) => ReactNode
        return mountComponent(() => component(el.props)).current
      },
    )
  }

  const rings = (tree: ReactNode) =>
    rendered(tree, 'AccountRing').map((ring) => ({
      circles: findElements(ring, (el) => el.type === PlanRings)[0]!.props
        .rings as readonly PlanRing[],
      percent: textContent(findElements(ring, (el) => el.type === 'b')),
    }))

  it('draws the longest windows outside and the shorter ones inside, in the chosen view', () => {
    const pooled = makeCardModel('a', 'Pooled', [
      makeLimit({ window: 'seven_day', usedPercent: 20 }),
      makeLimit({ window: 'five_hour', usedPercent: 85, resetsAt: NOW + 2.5 * HOUR }),
      makeLimit({ window: 'seven_day_opus', label: 'Weekly Opus', usedPercent: 40 }),
    ])
    const usedUp = makeCardModel('b', 'Used up', [
      makeLimit({ window: 'seven_day', usedPercent: 100, state: 'reached' }),
    ])
    const tile = renderTile([pooled, usedUp])
    expect(rings(tile.current)).toMatchObject([
      {
        circles: [
          { id: 'short', percent: 85, level: 'warn' },
          { id: 'long', percent: 40, level: 'ok' },
        ],
        percent: '85%',
      },
      { circles: [{ id: 'long', percent: 100, level: 'bad' }], percent: '100%' },
    ])

    currentLimitView = 'left'
    tile.rerender()
    expect(rings(tile.current)).toMatchObject([
      {
        circles: [
          { id: 'short', percent: 15, level: 'warn' },
          { id: 'long', percent: 60, level: 'ok' },
        ],
        percent: '15%',
      },
      { circles: [{ id: 'long', percent: 0, level: 'bad' }], percent: '0%' },
    ])
  })

  it('reads the account under the pointer, and counts those past the fifth place', () => {
    const cards = Array.from({ length: 7 }, (_, i) =>
      makeCardModel(`acc-${i}`, `Account ${i}`, [makeLimit({ usedPercent: 10 * (i + 1) })]),
    )
    currentLimitView = 'left'
    const tile = renderTile(cards)
    const found = findElements(
      tile.current,
      (el) => typeof el.type === 'function' && el.type.name === 'AccountRing',
    )
    expect(found).toHaveLength(4)
    expect(textContent(tile.current)).toContain('+3')

    ;(found[1]!.props.onRead as () => void)()
    expect(textContent(tile.current)).toContain('Account 1')
    expect(textContent(rendered(tile.current, 'AccountWindows'))).toContain('80%')
  })

  function renderPlanGroups(model: QuotaCardModel) {
    const mounted = mountComponent(() => PlanWindows({ model, now: NOW }))
    return findElements(
      mounted.current,
      (el) =>
        el.type === 'div' &&
        (el.props.className === 'k-plan-main' || el.props.className === 'k-plan-extra'),
    ).map((groupEl) => {
      const heading = findElements(
        groupEl,
        (el) =>
          el.type === 'span' &&
          (el.props.className === 'k-u-qgh' || el.props.className === 'sr-only'),
      )[0]
      const rows = findElements(
        groupEl,
        (el) => typeof el.type === 'function' && el.type.name === 'QuotaBarRow',
      ).map((rowEl) => {
        const item = rowEl.props.item as QuotaCardModel['windows'][number]
        return { window: item.ring.limit.window, percent: item.percent }
      })
      return {
        className: groupEl.props.className as string,
        heading: heading ? textContent(heading) : null,
        rows,
      }
    })
  }

  it('aligns Antigravity rings, group order, and risk sorting with the Gemini primary pool', () => {
    const antigravity = makeCardModel(
      'ag',
      'Antigravity',
      [
        makeLimit({
          window: 'seven_day_gemini',
          label: 'Weekly · Gemini',
          usedPercent: 47,
          resetsAt: NOW + 2 * DAY,
        }),
        makeLimit({
          window: 'five_hour_gemini',
          label: '5-hour · Gemini',
          usedPercent: 61,
          resetsAt: NOW + 1 * HOUR,
        }),
        makeLimit({
          window: 'seven_day_claude',
          label: 'Weekly · Claude and GPT',
          usedPercent: 100,
          state: 'reached',
          resetsAt: NOW + 5 * DAY,
        }),
        makeLimit({
          window: 'five_hour_claude',
          label: '5-hour · Claude and GPT',
          usedPercent: 100,
          state: 'reached',
          resetsAt: NOW + 3 * HOUR,
        }),
      ],
      { agentId: 'antigravity', harnessId: 'antigravity', plan: 'Antigravity' },
    )
    const exhaustedClaude = makeCardModel('cc', 'Claude Code', [
      makeLimit({
        window: 'seven_day',
        label: 'Weekly',
        usedPercent: 100,
        state: 'reached',
        resetsAt: NOW + 3 * DAY,
      }),
    ])

    const tile = renderTile([antigravity])
    expect(rings(tile.current)).toMatchObject([
      {
        circles: [
          { id: 'short', percent: 61, level: 'ok' },
          { id: 'long', percent: 47, level: 'ok' },
        ],
        percent: '61%',
      },
    ])

    expect(renderPlanGroups(antigravity)).toEqual([
      {
        className: 'k-plan-main',
        heading: 'Gemini',
        rows: [
          { window: 'seven_day_gemini', percent: 47 },
          { window: 'five_hour_gemini', percent: 61 },
        ],
      },
      {
        className: 'k-plan-extra',
        heading: 'Claude and GPT',
        rows: [
          { window: 'seven_day_claude', percent: 100 },
          { window: 'five_hour_claude', percent: 100 },
        ],
      },
    ])

    expect(sortQuotaCards([antigravity, exhaustedClaude], 'risk', NOW).map((c) => c.key)).toEqual([
      'cc',
      'ag',
    ])
    expect(summarizeQuotaCards([antigravity], NOW)).toEqual({
      kind: 'reached',
      reachedCount: 2,
      outCount: 0,
      nextResetAt: NOW + 3 * HOUR,
    })
  })

  it('keeps Claude whole-plan plus Opus slice rings and group order unchanged', () => {
    const claude = makeCardModel('cc-opus', 'Claude Code', [
      makeLimit({ window: 'seven_day', label: 'Weekly', usedPercent: 60, resetsAt: NOW + 4 * DAY }),
      makeLimit({
        window: 'five_hour',
        label: '5-hour',
        usedPercent: 20,
        resetsAt: NOW + 3 * HOUR,
      }),
      makeLimit({
        window: 'seven_day_opus',
        label: 'Weekly · Opus',
        usedPercent: 100,
        state: 'reached',
        resetsAt: NOW + 4 * DAY,
      }),
    ])

    const tile = renderTile([claude])
    expect(rings(tile.current)).toMatchObject([
      {
        circles: [
          { id: 'short', percent: 20, level: 'ok' },
          { id: 'long', percent: 100, level: 'bad' },
        ],
        percent: '100%',
      },
    ])

    expect(renderPlanGroups(claude)).toEqual([
      {
        className: 'k-plan-main',
        heading: 'Opus',
        rows: [{ window: 'seven_day_opus', percent: 100 }],
      },
      {
        className: 'k-plan-extra',
        heading: 'quota.allModels',
        rows: [
          { window: 'seven_day', percent: 60 },
          { window: 'five_hour', percent: 20 },
        ],
      },
    ])
  })

  it('reports the reached window reset instead of an earlier non-reached window reset', () => {
    const card = makeCardModel(
      'reset-match',
      'Antigravity',
      [
        makeLimit({
          window: 'seven_day_claude',
          label: 'Weekly · Claude and GPT',
          usedPercent: 100,
          state: 'reached',
          resetsAt: NOW + 2 * HOUR,
        }),
        makeLimit({
          window: 'five_hour_gemini',
          label: '5-hour · Gemini',
          usedPercent: 30,
          resetsAt: NOW + 27 * 60_000,
        }),
      ],
      { agentId: 'antigravity', harnessId: 'antigravity' },
    )

    expect(summarizeQuotaCards([card], NOW)).toEqual({
      kind: 'reached',
      reachedCount: 1,
      outCount: 0,
      nextResetAt: NOW + 2 * HOUR,
    })
  })

  it('handles external cards without windows, balances, failed reads, and expired windows', () => {
    const balanceOnly = makeCardModel('ext-bal', 'Provider', [], {
      agentId: 'custom' as AgentId,
      harnessId: 'custom' as HarnessId,
      externalSource: {
        kind: 'provider',
        sourceKey: 'p1',
        title: 'Provider',
        pooledCount: null,
        activeRoute: false,
        error: null,
      },
      balances: [{ label: 'Credit', amount: 12.5, currency: 'USD' }],
    })
    const failed = makeCardModel('ext-fail', 'Plugin', [], {
      agentId: 'custom' as AgentId,
      harnessId: 'custom' as HarnessId,
      state: 'failed',
      limitsError: 'Network error',
      externalSource: {
        kind: 'plugin',
        sourceKey: 'plug',
        title: 'Plugin',
        pooledCount: null,
        activeRoute: false,
        error: 'Network error',
      },
    })
    const expiredWindow = makeLimit({
      window: 'five_hour_gemini',
      label: '5-hour · Gemini',
      usedPercent: 90,
      resetsAt: NOW - 60_000,
    })
    const withExpired = makeCardModel(
      'ag-exp',
      'Antigravity',
      [
        makeLimit({
          window: 'seven_day_gemini',
          label: 'Weekly · Gemini',
          usedPercent: 40,
          resetsAt: NOW + 4 * DAY,
        }),
        expiredWindow,
        makeLimit({
          window: 'seven_day_claude',
          label: 'Weekly · Claude and GPT',
          usedPercent: 100,
          state: 'reached',
          resetsAt: NOW + 4 * DAY,
        }),
      ],
      { agentId: 'antigravity', harnessId: 'antigravity' },
    )

    expect(balanceOnly.windows).toEqual([])
    expect(balanceOnly.main).toEqual([])
    expect(failed.windows).toEqual([])
    expect(failed.main).toEqual([])
    const tile = renderTile([balanceOnly, failed])
    expect(
      rendered(tile.current, 'AccountRing').map((ring) =>
        textContent(findElements(ring, (el) => el.type === 'b')),
      ),
    ).toEqual(['—', '—'])
    expect(textContent(rendered(renderTile([balanceOnly]).current, 'AccountWindows'))).toContain(
      '12.5 USD',
    )
    expect(renderPlanGroups(balanceOnly)).toEqual([])
    expect(renderPlanGroups(failed)).toEqual([])

    const mainExpired = withExpired.main.find((w) => w.ring.limit.window === 'five_hour_gemini')
    expect(mainExpired).toBe(
      withExpired.windows.find((w) => w.ring.limit.window === 'five_hour_gemini'),
    )
    expect(mainExpired?.ring.limit).toBe(expiredWindow)
  })
})

describe('quota reads batching and coalescing', () => {
  it('orders visible, resetting-soon/expired, unread/failed, then remaining cards in page order', async () => {
    const { orderQuotaReads, QUOTA_RESET_SOON_MS } = await import('./quota-reads')
    const now = NOW
    const way = (id: string) => [{ hostId: null, agentId: id as AgentId }]
    const candidates = [
      {
        key: 'normal-0',
        ways: way('a0'),
        order: 0,
        visible: false,
        readAt: now - 10 * 60_000,
        failed: false,
        limits: [makeLimit({ resetsAt: now + DAY })],
      },
      {
        key: 'failed-1',
        ways: way('a1'),
        order: 1,
        visible: false,
        readAt: now - 60_000,
        failed: true,
        limits: [makeLimit({ resetsAt: now + DAY })],
      },
      {
        key: 'unread-2',
        ways: way('a2'),
        order: 2,
        visible: false,
        readAt: null,
        failed: false,
        limits: [],
      },
      {
        key: 'soon-3',
        ways: way('a3'),
        order: 3,
        visible: false,
        readAt: now - 60_000,
        failed: false,
        limits: [makeLimit({ resetsAt: now + QUOTA_RESET_SOON_MS - 60_000 })],
      },
      {
        key: 'expired-4',
        ways: way('a4'),
        order: 4,
        visible: false,
        readAt: now - 120_000,
        failed: false,
        limits: [makeLimit({ resetsAt: now - 10_000, observedAt: now - 120_000 })],
      },
      {
        key: 'visible-5',
        ways: way('a5'),
        order: 5,
        visible: true,
        readAt: now - 60_000,
        failed: false,
        limits: [makeLimit({ resetsAt: now + DAY })],
      },
      {
        key: 'visible-2',
        ways: way('a6'),
        order: 2,
        visible: true,
        readAt: now - 60_000,
        failed: false,
        limits: [makeLimit({ resetsAt: now + DAY })],
      },
      {
        key: 'normal-6',
        ways: way('a7'),
        order: 6,
        visible: false,
        readAt: now - 10 * 60_000,
        failed: false,
        limits: [makeLimit({ resetsAt: now + DAY })],
      },
    ]

    expect(orderQuotaReads(candidates, now).map((c) => c.key)).toEqual([
      'visible-2',
      'visible-5',
      'expired-4',
      'soon-3',
      'failed-1',
      'unread-2',
      'normal-0',
      'normal-6',
    ])
  })

  it('skips hidden fresh cards within 5 minutes unless failed, expired, or forced', async () => {
    const { shouldReadQuotaCard, QUOTA_HIDDEN_FRESH_MS } = await import('./quota-reads')
    const now = NOW
    const freshLimit = [makeLimit({ resetsAt: now + DAY, observedAt: now - 60_000 })]

    // Hidden + read 2 min ago + no error + no expired window -> skipped.
    expect(
      shouldReadQuotaCard(
        { visible: false, readAt: now - 2 * 60_000, failed: false, limits: freshLimit },
        now,
      ),
    ).toBe(false)

    // Visible + read 10 s ago -> still asked (host 60 s cooldown decides).
    expect(
      shouldReadQuotaCard(
        { visible: true, readAt: now - 10_000, failed: false, limits: freshLimit },
        now,
      ),
    ).toBe(true)

    // Hidden + read >= 5 min ago -> asked.
    expect(
      shouldReadQuotaCard(
        { visible: false, readAt: now - QUOTA_HIDDEN_FRESH_MS, failed: false, limits: freshLimit },
        now,
      ),
    ).toBe(true)

    // Hidden + fresh + failed -> asked.
    expect(
      shouldReadQuotaCard(
        { visible: false, readAt: now - 60_000, failed: true, limits: freshLimit },
        now,
      ),
    ).toBe(true)

    // Hidden + fresh + expired window -> asked.
    expect(
      shouldReadQuotaCard(
        {
          visible: false,
          readAt: now - 60_000,
          failed: false,
          limits: [makeLimit({ resetsAt: now - 1_000, observedAt: now - 60_000 })],
        },
        now,
      ),
    ).toBe(true)

    // Hidden + never read -> asked.
    expect(
      shouldReadQuotaCard({ visible: false, readAt: null, failed: false, limits: [] }, now),
    ).toBe(true)

    // Hidden + fresh + forced (Refresh All) -> asked.
    expect(
      shouldReadQuotaCard(
        { visible: false, readAt: now - 10_000, failed: false, limits: freshLimit },
        now,
        { force: true },
      ),
    ).toBe(true)
  })

  it('caps in-flight reads to 8 per host, tries multi-host ways in order, and cancels queued cleanly on leave', async () => {
    const { QuotaReadScheduler, QUOTA_MAX_IN_FLIGHT_PER_HOST } = await import('./quota-reads')
    expect(QUOTA_MAX_IN_FLIGHT_PER_HOST).toBe(8)

    const pending = new Map<string, { resolve: () => void; reject: (err: Error) => void }>()
    let inFlightLocal = 0
    let maxInFlightLocal = 0
    let inFlightRemote = 0
    const started: string[] = []

    const scheduler = new QuotaReadScheduler({
      readWay: (way) => {
        const tag = `${way.hostId ?? 'local'}:${way.agentId}`
        started.push(tag)
        if (way.hostId === null) {
          inFlightLocal++
          maxInFlightLocal = Math.max(maxInFlightLocal, inFlightLocal)
        } else {
          inFlightRemote++
        }
        return new Promise<void>((resolve, reject) => {
          pending.set(tag, {
            resolve: () => {
              if (way.hostId === null) inFlightLocal--
              else inFlightRemote--
              resolve()
            },
            reject: (err) => {
              if (way.hostId === null) inFlightLocal--
              else inFlightRemote--
              reject(err)
            },
          })
        })
      },
    })

    // Queue 12 local cards and 1 remote card.
    const tasks = Array.from({ length: 12 }, (_, i) =>
      scheduler.enqueue({
        key: `card-${i}`,
        ways: [{ hostId: null, agentId: `codex~${i}` as AgentId }],
        force: false,
        priority: 1,
        resetAt: Number.POSITIVE_INFINITY,
        order: i,
      }),
    )
    const remoteTask = scheduler.enqueue({
      key: 'remote-card',
      ways: [{ hostId: 'mac2', agentId: 'codex' }],
      force: false,
      priority: 1,
      resetAt: Number.POSITIVE_INFINITY,
      order: 12,
    })

    // Local caps at 8; remote starts immediately without being blocked by local's 8 slots.
    expect(inFlightLocal).toBe(8)
    expect(maxInFlightLocal).toBe(8)
    expect(inFlightRemote).toBe(1)

    // Complete card-0 -> card-8 immediately dispatches to keep 8 in flight.
    pending.get('local:codex~0')!.resolve()
    expect(await tasks[0]).toEqual({
      status: 'succeeded',
      through: { hostId: null, agentId: 'codex~0' },
    })
    expect(started).toContain('local:codex~8')
    expect(inFlightLocal).toBe(8)

    // Multi-host fallback card: fails on local, falls back to mac2, succeeds and stops before mac3.
    const fallbackTask = scheduler.enqueue({
      key: 'multi-host',
      ways: [
        { hostId: null, agentId: 'claude-code' },
        { hostId: 'mac2', agentId: 'claude-code' },
        { hostId: 'mac3', agentId: 'claude-code' },
      ],
      force: false,
      priority: 0,
      resetAt: Number.POSITIVE_INFINITY,
      order: 0,
    })
    pending.get('local:codex~1')!.resolve()
    await tasks[1]
    expect(started).toContain('local:claude-code')
    pending.get('local:claude-code')!.reject(new Error('local failed'))
    await Promise.resolve()
    expect(started).toContain('mac2:claude-code')
    pending.get('mac2:claude-code')!.resolve()
    expect(await fallbackTask).toEqual({
      status: 'succeeded',
      through: { hostId: 'mac2', agentId: 'claude-code' },
    })
    expect(started).not.toContain('mac3:claude-code')

    // Failing local:claude-code freed its local slot, so local:codex~9 started immediately.
    expect(started).toContain('local:codex~9')

    // Leaving the page stops dispatching remaining queued cards (card-10..11) and marks them
    // cancelled (not failed), while already in-flight cards still finish cleanly.
    scheduler.stop()
    expect(await tasks[10]).toEqual({ status: 'cancelled' })
    expect(await tasks[11]).toEqual({ status: 'cancelled' })
    expect(started).not.toContain('local:codex~10')
    expect(started).not.toContain('local:codex~11')

    pending.get('mac2:codex')!.resolve()
    expect(await remoteTask).toEqual({
      status: 'succeeded',
      through: { hostId: 'mac2', agentId: 'codex' },
    })
    for (const [tag, handle] of pending) {
      if (tag.startsWith('local:codex~') && !['local:codex~0', 'local:codex~1'].includes(tag)) {
        handle.resolve()
      }
    }
    await Promise.all(tasks)
    expect(maxInFlightLocal).toBe(8)
  })

  it('commits the first reading immediately and coalesces subsequent updates every 240 ms', async () => {
    vi.useFakeTimers()
    try {
      const { CoalescedBatcher, QUOTA_COMMIT_COALESCE_MS } = await import('./quota-reads')
      expect(QUOTA_COMMIT_COALESCE_MS).toBe(240)

      const batches: string[][] = []
      const batcher = new CoalescedBatcher<string>((items) => batches.push(items), {
        intervalMs: () => QUOTA_COMMIT_COALESCE_MS,
      })

      // First reading paints immediately.
      batcher.push('r1')
      expect(batches).toEqual([['r1']])

      // Rapid updates within 240 ms coalesce into a single flush at 240 ms.
      vi.advanceTimersByTime(40)
      batcher.push('r2')
      vi.advanceTimersByTime(60)
      batcher.push('r3')
      vi.advanceTimersByTime(100)
      batcher.push('r4')
      expect(batches).toEqual([['r1']])

      vi.advanceTimersByTime(40) // total 240 ms
      expect(batches).toEqual([['r1'], ['r2', 'r3', 'r4']])

      // Next burst coalesces to the next 240 ms boundary.
      vi.advanceTimersByTime(50)
      batcher.push('r5')
      vi.advanceTimersByTime(189)
      expect(batches).toHaveLength(2)
      vi.advanceTimersByTime(1)
      expect(batches).toEqual([['r1'], ['r2', 'r3', 'r4'], ['r5']])

      // After idle >= 240 ms, the next update flushes immediately again.
      vi.advanceTimersByTime(240)
      batcher.push('r6')
      expect(batches).toEqual([['r1'], ['r2', 'r3', 'r4'], ['r5'], ['r6']])

      batcher.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('settles joined non-force callers and queued forced refreshes across host failover', async () => {
    const { QuotaReadScheduler } = await import('./quota-reads')
    const A = { hostId: 'a', agentId: 'codex' as AgentId }
    const B = { hostId: 'b', agentId: 'codex' as AgentId }
    const base = {
      priority: 1,
      resetAt: Number.POSITIVE_INFINITY,
      order: 0,
    }

    const attempts: Array<{ hostId: string | null; force: boolean }> = []
    const s = new QuotaReadScheduler({
      maxPerHost: 1,
      readWay: async (w, opts) => {
        attempts.push({ hostId: w.hostId, force: Boolean(opts.force) })
        await Promise.resolve()
        if (w.hostId === 'a') throw new Error('offline')
      },
    })

    let initialOutcome: unknown = null
    let joinedOutcome: unknown = null
    let refreshOutcome: unknown = null

    const initial = s.enqueue({ key: 'k', ways: [A, B], force: false, ...base }).then((r) => {
      initialOutcome = r
      return r
    })
    const joined = s.enqueue({ key: 'k', ways: [A, B], force: false, ...base }).then((r) => {
      joinedOutcome = r
      return r
    })
    const refresh = s.enqueue({ key: 'k', ways: [A, B], force: true, ...base }).then((r) => {
      refreshOutcome = r
      return r
    })

    // Flush microtasks so host A fails and failover to host B completes.
    for (let i = 0; i < 12; i++) await Promise.resolve()

    expect(initialOutcome).toEqual({ status: 'succeeded', through: B })
    expect(joinedOutcome).toEqual({ status: 'succeeded', through: B })
    expect(refreshOutcome).toEqual({ status: 'succeeded', through: B })
    expect(attempts.some((a) => a.hostId === 'b' && a.force)).toBe(true)
    await Promise.all([initial, joined, refresh])
  })

  it('flushes buffered updates with CoalescedBatcher.flush without dropping pending items', async () => {
    vi.useFakeTimers()
    try {
      const { CoalescedBatcher, QUOTA_COMMIT_COALESCE_MS } = await import('./quota-reads')
      const batches: string[][] = []
      const batcher = new CoalescedBatcher<string>((items) => batches.push(items), {
        intervalMs: () => QUOTA_COMMIT_COALESCE_MS,
      })

      batcher.push('r1')
      vi.advanceTimersByTime(50)
      batcher.push('r2')
      batcher.push('r3')
      expect(batches).toEqual([['r1']])

      ;(batcher as unknown as { flush(): void }).flush()
      expect(batches).toEqual([['r1'], ['r2', 'r3']])

      // Resetting the cadence after flush lets the very next push paint immediately.
      batcher.reset()
      batcher.push('r4')
      expect(batches).toEqual([['r1'], ['r2', 'r3'], ['r4']])

      batcher.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('indexes cards, provider prefixes, visibility, and host agent errors in O(N)', async () => {
    const { buildQuotaReadIndex, findWayForCard, quotaCandidateForWay } =
      await import('./quota-reads')
    const now = NOW
    const cards = [
      makeCardModel('/opencode:openai', 'OpenCode OpenAI', [makeLimit()], {
        agentId: 'opencode' as AgentId,
        readAt: now - 60_000,
      }),
      makeCardModel('/opencode:anthropic', 'OpenCode Anthropic', [makeLimit()], {
        agentId: 'opencode' as AgentId,
        readAt: now - 120_000,
      }),
      makeCardModel('account:codex:acct1', 'Codex 1', [makeLimit()], {
        agentId: 'codex' as AgentId,
        readAt: now - 30_000,
      }),
    ]
    const hosts = [
      {
        hostId: null,
        agents: [
          { id: 'opencode' as AgentId, limitsError: null, balance: undefined, providers: [] },
          {
            id: 'codex' as AgentId,
            limitsError: 'Rate limited',
            balance: undefined,
            providers: [],
          },
        ] as unknown as import('@shared/agent-host').AgentStatus[],
      },
    ]
    const visibleKeys = new Set(['/opencode:anthropic'])
    const index = buildQuotaReadIndex(cards, hosts, visibleKeys)

    // Provider prefix key /opencode matches both provider cards and inherits visibility & earliest readAt.
    const ocCandidate = quotaCandidateForWay(
      '/opencode',
      [{ hostId: null, agentId: 'opencode' as AgentId }],
      index,
      99,
      false,
    )
    expect(ocCandidate.order).toBe(0)
    expect(ocCandidate.visible).toBe(true)
    expect(ocCandidate.readAt).toBe(now - 120_000)
    expect(ocCandidate.failed).toBe(false)
    expect(ocCandidate.limits).toHaveLength(2)

    // Exact account card picks up underlying agent limitsError from host agent map.
    const codexCandidate = quotaCandidateForWay(
      'account:codex:acct1',
      [{ hostId: null, agentId: 'codex' as AgentId }],
      index,
      99,
      false,
    )
    expect(codexCandidate.order).toBe(2)
    expect(codexCandidate.visible).toBe(false)
    expect(codexCandidate.failed).toBe(true)

    // Prefix lookup resolves provider card keys to their agent way in O(1).
    const ways = new Map<string, string>([
      ['/opencode', 'opencode-way'],
      ['account:codex:acct1', 'codex-way'],
    ])
    expect(findWayForCard('/opencode:openai', ways)).toBe('opencode-way')
    expect(findWayForCard('account:codex:acct1', ways)).toBe('codex-way')
    expect(findWayForCard('/missing', ways)).toBeUndefined()
  })
})
