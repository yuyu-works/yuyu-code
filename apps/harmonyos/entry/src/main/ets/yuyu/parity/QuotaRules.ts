// Keep pace thresholds, status priority and sort ties aligned with shared/plan-quota.ts.
import { usageLimitsLength, usageLimitsIsExtraUsage, usageLimitsLeadWindows } from '../../state/UsageLimitsModel';
import type { UsageLimitsCard, UsageLimitsWindow } from '../../state/UsageLimitsModel';
import { subscriptionRisk } from '../../state/UsageSubscriptions';

export type QuotaSort = 'risk' | 'reset' | 'expiry' | 'name' | 'custom';
type LimitLevel = 'ok' | 'warn' | 'bad';
type QuotaWindowTone = LimitLevel | 'idle';
const DAY = 86400000;
const PACE_PROJECT_FROM = 0.05;
const TIME_GONE_MIN = 0.03;

export function windowLength(limit: UsageLimitsWindow): number | null {
  const id = limit.window.slice(limit.window.indexOf(':') + 1);
  const own = /^(five_hour|seven_day)(_|$)|^(rolling|weekly|daily|monthly|annual|\d+_(minute|hour|day))$/.test(id);
  if (own) return usageLimitsLength(id);
  const tail = /_(five_hour|seven_day|daily|monthly|annual|\d+_(?:minute|hour|day))$/.exec(id);
  return tail ? usageLimitsLength(tail[1]) : null;
}

function isPack(limit: UsageLimitsWindow): boolean {
  const id = limit.window.slice(limit.window.indexOf(':') + 1);
  return id === 'resource_pack' || id === 'org_resource_pack' ||
    (id.endsWith('_resource_pack') && limit.label.includes(' · '));
}

interface QuotaWindowStatus {
  kind: string;
  tone: string;
  resetsAt?: number | null;
  outAt?: number;
  coveredBy?: string;
}

export interface WindowPace {
  /** The share of the window already passed, 0 to 1. */
  passed: number
  /** Where its use heads by the reset at the rate so far, in percent; null too early to tell. */
  projected: number | null
  /** When it runs out at that rate, if that is before its reset; null otherwise. */
  outAt: number | null
}

/**
 * A window's pace, for one of known length and reset time that counts a share of the plan; null
 * for one counted in credits or requests, one of unknown length, and one whose reset has passed.
 */
export function windowPace(limit: UsageLimitsWindow, now: number): WindowPace | null {
  if (limit.amount || limit.usedPercent == null || limit.resetsAt == null) return null
  if (limit.resetsAt <= now) return null
  const length = windowLength(limit)
  if (length === null) return null
  const elapsed = length - Math.min(limit.resetsAt - now, length)
  const passed = elapsed / length
  if (passed < PACE_PROJECT_FROM) return { passed, projected: null, outAt: null }
  const used = Math.min(100, limit.usedPercent)
  const projected = used / passed
  const outAt =
    used > 0 && used < 100 && projected > 100 ? now + ((100 - used) / used) * elapsed : null
  return { passed, projected, outAt: outAt !== null && outAt < limit.resetsAt ? outAt : null }
}

/**
 * Elapsed share (0 to 1) of a window's cycle, including monthly overage caps that report a future
 * reset time; null when untimed or already past reset.
 */
export function windowElapsedShare(limit: UsageLimitsWindow, now: number): number | null {
  if (limit.resetsAt == null || limit.resetsAt <= now) return null
  const length = windowLength(limit) ?? (usageLimitsIsExtraUsage(limit) ? 30 * DAY : null)
  if (length === null || length <= 0) return null
  const remaining = Math.min(limit.resetsAt - now, length)
  return (length - remaining) / length
}

export interface QuotaWindowInput {
  limit: UsageLimitsWindow
  /** Whole percentage used (0..100); 0 once its reset has passed. */
  percent: number
  level: LimitLevel
  reached: boolean
  /** True when exhausted windows with extraUsage are covered by credits (e.g. Codex). */
  coveredByCredits?: boolean
  /** True when exhausted windows with extraUsage are covered by an active resource pack. */
  coveredByResourcePack?: boolean
}

export interface QuotaWindowAnalysis {
  idle: boolean
  covered: boolean
  isOverage: boolean
  reached: boolean
  tone: QuotaWindowTone
  ringLevel: LimitLevel
  pace: WindowPace | null
  passed: number | null
  showTimeGone: boolean
  status: QuotaWindowStatus
}

/**
 * Computes a quota bar row's single status hue, pace projection, time-gone visibility, and
 * status sentence kind. Percent stays ink; only the bar and warning sentences take a status hue.
 */
export function analyzeQuotaWindow(input: QuotaWindowInput, now: number): QuotaWindowAnalysis {
  const limit = input.limit
  const percent = input.percent
  const coveredByCredits = input.coveredByCredits ?? false
  const coveredByResourcePack = input.coveredByResourcePack ?? false
  const isOverage = usageLimitsIsExtraUsage(limit)
  const isUntimedPack = isPack(limit)
  const stale = limit.resetsAt != null && limit.resetsAt <= now
  const hasFutureReset = limit.resetsAt != null && limit.resetsAt > now
  const effectivePercent = stale ? 0 : Math.max(0, Math.min(100, Math.round(percent)))
  const effectiveLevel: LimitLevel = stale ? 'ok' : input.level
  const effectiveReached =
    !stale && (input.reached || limit.state === 'reached' || effectivePercent >= 100)
  const idle =
    !effectiveReached &&
    !limit.amount &&
    !isUntimedPack &&
    effectivePercent === 0 &&
    !hasFutureReset
  const covered = effectiveReached && limit.extraUsage === true
  const pace = idle || effectiveReached ? null : windowPace(limit, now)
  const outAt =
    !idle && !effectiveReached && hasFutureReset && pace?.outAt != null ? pace.outAt : null
  const passed = idle ? null : (pace?.passed ?? windowElapsedShare(limit, now))
  const showTimeGone = !idle && !effectiveReached && passed !== null && passed >= TIME_GONE_MIN

  let tone: QuotaWindowTone
  if (idle) {
    tone = 'idle'
  } else if (covered) {
    tone = coveredByResourcePack ? 'bad' : 'warn'
  } else if (effectiveReached || effectiveLevel === 'bad') {
    tone = 'bad'
  } else if (outAt !== null || effectiveLevel === 'warn') {
    tone = 'warn'
  } else {
    tone = 'ok'
  }

  const ringLevel: LimitLevel = tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : 'ok'

  let status: QuotaWindowStatus
  if (idle) {
    status = { kind: 'idle', tone: 'idle' }
  } else if (covered) {
    status = coveredByResourcePack
      ? { kind: 'covered', coveredBy: 'resourcePack', tone: 'neutral' }
      : {
          kind: 'covered',
          coveredBy: coveredByCredits ? 'credits' : 'extraUsage',
          tone: 'warn',
        }
  } else if (limit.amount) {
    status = { kind: 'amount', tone: effectiveReached ? 'bad' : 'neutral' }
  } else if (effectiveReached) {
    status = { kind: 'recover', resetsAt: hasFutureReset ? limit.resetsAt! : null, tone: 'bad' }
  } else if (outAt !== null) {
    status = { kind: 'paceOut', outAt, tone: tone === 'bad' ? 'bad' : 'warn' }
  } else if (hasFutureReset) {
    status = { kind: 'reset', resetsAt: limit.resetsAt!, tone: 'neutral' }
  } else {
    status = { kind: 'none', tone: 'neutral' }
  }

  return {
    idle,
    covered,
    isOverage,
    reached: effectiveReached,
    tone,
    ringLevel,
    pace,
    passed,
    showTimeGone,
    status,
  }
}

export interface QuotaCardMetricWindow {
  limit: UsageLimitsWindow
  analysis: QuotaWindowAnalysis
  percent: number
  resetsAt: number | null
}

export interface SortableQuotaCard {
  attention?: string
  expiresOn?: string
  key: string
  name: string
  tier: string | null
  state: 'ready' | 'reading' | 'notYet' | 'failed'
  windows: QuotaCardMetricWindow[]
  main?: QuotaCardMetricWindow[]
}

interface RiskMetrics {
  tier: number
  uncoveredReached: number
  coveredReached: number
  earliestOutAt: number
  maxPercent: number
  soonestResetAt: number
  emptyRank: number
}

function riskMetricsOf(card: SortableQuotaCard, now: number): RiskMetrics {
  const source = card.main ?? card.windows
  const primary = source.filter((w) => !w.analysis.isOverage)
  const pool = primary.length > 0 ? primary : source

  let uncoveredReached = 0
  let coveredReached = 0
  let earliestOutAt = Infinity
  let maxPercent = -1
  let soonestResetAt = Infinity

  for (const w of pool) {
    if (w.analysis.reached) {
      if (w.analysis.covered) coveredReached++
      else uncoveredReached++
    }
    if (w.analysis.status.kind === 'paceOut' && w.analysis.status.outAt! < earliestOutAt) {
      earliestOutAt = w.analysis.status.outAt!
    }
    if (w.percent > maxPercent) maxPercent = w.percent
    if (w.resetsAt !== null && w.resetsAt > now && w.resetsAt < soonestResetAt) {
      soonestResetAt = w.resetsAt
    }
  }

  let tier: number
  if (uncoveredReached > 0) tier = 0
  else if (coveredReached > 0) tier = 1
  else if (earliestOutAt < Infinity) tier = 2
  else if (pool.length > 0) tier = 3
  else tier = 4

  const emptyRank = card.state === 'failed' ? 0 : card.state === 'notYet' ? 1 : 2
  return {
    tier,
    uncoveredReached,
    coveredReached,
    earliestOutAt,
    maxPercent,
    soonestResetAt,
    emptyRank,
  }
}

function soonestFutureResetOf(card: SortableQuotaCard, now: number): number {
  let soonest = Infinity
  for (const w of card.windows) {
    if (w.resetsAt !== null && w.resetsAt > now && w.resetsAt < soonest) {
      soonest = w.resetsAt
    }
  }
  return soonest
}

interface RankedCard {
  card: SortableQuotaCard
  risk: RiskMetrics
  index: number
  soonestReset: number
}

function compareByRisk(
  a: RankedCard,
  b: RankedCard,
): number {
  if (a.risk.tier !== b.risk.tier) return a.risk.tier - b.risk.tier
  switch (a.risk.tier) {
    case 0:
      return (
        b.risk.uncoveredReached - a.risk.uncoveredReached ||
        b.risk.coveredReached - a.risk.coveredReached ||
        b.risk.maxPercent - a.risk.maxPercent ||
        a.card.name.localeCompare(b.card.name, undefined, { sensitivity: 'base' }) ||
        a.index - b.index
      )
    case 1:
      return (
        b.risk.coveredReached - a.risk.coveredReached ||
        a.risk.earliestOutAt - b.risk.earliestOutAt ||
        b.risk.maxPercent - a.risk.maxPercent ||
        a.card.name.localeCompare(b.card.name, undefined, { sensitivity: 'base' }) ||
        a.index - b.index
      )
    case 2:
      return (
        a.risk.earliestOutAt - b.risk.earliestOutAt ||
        b.risk.maxPercent - a.risk.maxPercent ||
        a.card.name.localeCompare(b.card.name, undefined, { sensitivity: 'base' }) ||
        a.index - b.index
      )
    case 3:
      return (
        b.risk.maxPercent - a.risk.maxPercent ||
        a.risk.soonestResetAt - b.risk.soonestResetAt ||
        a.card.name.localeCompare(b.card.name, undefined, { sensitivity: 'base' }) ||
        a.index - b.index
      )
    default:
      return (
        a.risk.emptyRank - b.risk.emptyRank ||
        a.card.name.localeCompare(b.card.name, undefined, { sensitivity: 'base' }) ||
        a.index - b.index
      )
  }
}

function actionRank(card: SortableQuotaCard): number {
  return card.attention === 'stopped' ? 0 : card.attention === 'login' ? 1 : card.attention === 'soon' ? 2 : 3
}

/**
 * Sorts quota account cards by the chosen mode:
 * - `risk`: accounts needing action, then used-up (uncovered, then covered), then soonest to run out, then highest used %, then empty/loading;
 * - `expiry`: host calendar day first, missing days last;
 * - `reset`: soonest future window reset first, cards without upcoming resets last;
 * - `name`: case-insensitive account name, then plan tier;
 * - `custom`: saved card key order, with unplaced cards appended in `risk` order.
 */
export function sortQuotaCards(
  cards: SortableQuotaCard[],
  mode: QuotaSort,
  now: number,
  customOrder: string[] = [],
): SortableQuotaCard[] {
  const entries = cards.map((card: SortableQuotaCard, index: number): RankedCard => ({
    card,
    index,
    risk: riskMetricsOf(card, now),
    soonestReset: soonestFutureResetOf(card, now),
  }))

  if (mode === 'risk') {
    entries.sort((a, b) => actionRank(a.card) - actionRank(b.card) || compareByRisk(a, b))
    return entries.map((e) => e.card)
  }

  if (mode === 'expiry') {
    entries.sort((a, b) => {
      const left = a.card.expiresOn
      const right = b.card.expiresOn
      return (
        (left && right ? left.localeCompare(right) : Number(!left) - Number(!right)) ||
        compareByRisk(a, b)
      )
    })
    return entries.map((e) => e.card)
  }

  if (mode === 'reset') {
    entries.sort((a, b) => a.soonestReset - b.soonestReset || compareByRisk(a, b))
    return entries.map((e) => e.card)
  }

  if (mode === 'name') {
    entries.sort(
      (a, b) =>
        a.card.name.localeCompare(b.card.name, undefined, { sensitivity: 'base' }) ||
        (a.card.tier ?? '').localeCompare(b.card.tier ?? '', undefined, { sensitivity: 'base' }) ||
        a.card.key.localeCompare(b.card.key) ||
        a.index - b.index,
    )
    return entries.map((e) => e.card)
  }

  // custom: saved order first, unplaced cards follow in default risk order.
  const positions = new Map<string, number>()
  customOrder.forEach((key, pos) => { positions.set(key, pos) })
  entries.sort((a, b) => {
    const pa = positions.get(a.card.key)
    const pb = positions.get(b.card.key)
    if (pa !== undefined && pb !== undefined) return pa - pb
    if (pa !== undefined) return -1
    if (pb !== undefined) return 1
    return compareByRisk(a, b)
  })
  return entries.map((e) => e.card)
}

export function quotaMetric(limit: UsageLimitsWindow, now: number, credits: boolean = false,
  pack: boolean = false): QuotaCardMetricWindow {
  const stale = limit.resetsAt != null && limit.resetsAt <= now;
  const percent = stale ? 0 : Math.round(limit.usedPercent ?? 0);
  const reached = !stale && (limit.state === 'reached' || percent >= 100);
  const level: LimitLevel = reached || percent >= 90 ? 'bad' : percent >= 70 ? 'warn' : 'ok';
  const analysis = analyzeQuotaWindow({ limit, percent, reached, level, coveredByCredits: credits,
    coveredByResourcePack: pack }, now);
  return { limit, percent, resetsAt: limit.resetsAt ?? null, analysis };
}

export function quotaMetrics(card: UsageLimitsCard, key: string, name: string, now: number): SortableQuotaCard {
  const lead = new Set(usageLimitsLeadWindows(card.limits, now).map(row => row.limit));
  const pack = card.limits.some(limit => isPack(limit) && limit.state !== 'reached' && (limit.usedPercent ?? 0) < 100);
  const windows = card.limits.filter(limit => limit.usedPercent != null)
    .map(limit => quotaMetric(limit, now, card.balances.length > 0, pack));
  return { key, name, tier: card.tier, state: card.state, attention: subscriptionRisk(card, now),
    expiresOn: card.subscription?.date?.day, windows, main: windows.filter(row => lead.has(row.limit)) };
}

export function reorderCardKeys(visible: string[], saved: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= visible.length || to >= visible.length) return saved.slice();
  const next = visible.slice();
  const moved = next.splice(from, 1)[0];
  next.splice(to, 0, moved);
  const slots = new Set(visible);
  let index = 0;
  return Array.from(new Set(saved.concat(visible))).map(key => slots.has(key) ? next[index++] : key);
}
