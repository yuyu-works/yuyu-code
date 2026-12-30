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
  useAgentsStore: (selector: (s: unknown) => unknown) => selector({}),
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
