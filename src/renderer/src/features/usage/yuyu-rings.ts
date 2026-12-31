import { windowLength } from '@shared/plan-quota'
import { shownPercent, type LimitLevel, type LimitView } from '@renderer/lib/plan-limit'
import type { QuotaWindowItem } from './use-plan-quota'

const LEVEL_RANK: Record<LimitLevel, number> = { ok: 0, warn: 1, bad: 2 }

/**
 * An account's circles in a compact dial, innermost first: its longest windows are the outer one and the
 * shorter ones the inner, each at the fullest of its windows and in the color of the worst. Extra
 * usage counts only without a window of the plan's own.
 */
function accountCircles(
  windows: readonly QuotaWindowItem[],
): { id: string; percent: number; level: LimitLevel }[] {
  const own = windows.filter((item) => !item.analysis.isOverage)
  const timed = (own.length > 0 ? own : windows).map((item) => ({
    item,
    length: windowLength(item.ring.limit),
  }))
  const longest = Math.max(0, ...timed.map((w) => w.length ?? 0))
  const isLong = (w: { length: number | null }) => w.length === null || w.length === longest
  return [
    { id: 'short', group: timed.filter((w) => !isLong(w)) },
    { id: 'long', group: timed.filter(isLong) },
  ]
    .filter(({ group }) => group.length > 0)
    .map(({ id, group }) => ({
      id,
      percent: Math.max(...group.map((w) => w.item.percent)),
      level: group
        .map((w) => w.item.analysis.ringLevel)
        .reduce((worst, level) => (LEVEL_RANK[level] > LEVEL_RANK[worst] ? level : worst)),
    }))
}

export function compactDial(windows: readonly QuotaWindowItem[], view: LimitView) {
  const circles = accountCircles(windows)
  return {
    circles: circles.map((c) => ({ ...c, percent: shownPercent(c.percent, view) })),
    percent: circles.length
      ? shownPercent(Math.max(...circles.map((c) => c.percent)), view) + '%'
      : '—',
  }
}
