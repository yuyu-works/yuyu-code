// One set of quarter-aligned boundaries serves the heatmap, trend and same-time comparison.
// Older hosts already bucket by these boundaries independently of the model/project range.
import { addTokenParts, type DayUsage, type UsageSummary } from '@shared/usage'
import { mergeSummaries } from '@shared/usage-merge'
import { comparison, oneDay, rangeOf } from '@renderer/features/usage/model'
import type { UsageFilters, UsagePage } from './usage'

type Periods = Pick<UsagePage, 'starts' | 'range' | 'compare' | 'clock'> & {
  hourly: number[] | null
}
type Answer = { summary: UsageSummary; hours: UsageSummary | null; before: UsageSummary | null }
type Query = (
  span: Periods['range'],
  starts: number[],
  clock: Periods['clock'] | null,
) => Promise<UsageSummary>

function regroup(summary: UsageSummary, boundaries: number[], starts: number[]): DayUsage[] {
  const days = new Map<string, DayUsage>()
  const indices: number[] = []
  let day = -1
  for (const at of boundaries) {
    while (day + 1 < starts.length && starts[day + 1]! <= at) day++
    indices.push(day)
  }
  for (const row of summary.days) {
    const index = indices[row.day]
    if (index === undefined || index < 0 || index >= starts.length - 1) continue
    const key = index + '\n' + row.agentId
    const previous = days.get(key)
    if (previous) addTokenParts(previous, row)
    else days.set(key, { ...row, day: index })
  }
  return [...days.values()]
}

export async function readPeriods(
  { starts, range, compare, clock, hourly }: Periods,
  ask: Query,
): Promise<Answer> {
  if (!hourly) return { summary: await ask(range, starts, clock), hours: null, before: null }
  const same = compare.kind === 'sameTime' ? [compare.range.from, compare.range.to] : null
  const boundaries = [...new Set([...starts, ...hourly, ...(same ?? [])])].sort((a, b) => a - b)
  // A multi-decade custom span might already fill the host's list of day starts.
  if (boundaries.length > 18_264) {
    const [summary, hours, before] = await Promise.all([
      ask(range, starts, clock),
      ask(range, hourly, null),
      compare.kind === 'sameTime' && same ? ask(compare.range, same, null) : null,
    ])
    return { summary, hours, before }
  }
  const whole = await ask(range, boundaries, clock)
  // Only the main summary owns the breakdowns. The other panels consume interval totals.
  const series = (points: number[]): UsageSummary => ({
    ...whole,
    days: regroup(whole, boundaries, points),
    clock: [],
    models: [],
    projects: [],
  })
  return {
    summary: { ...whole, days: regroup(whole, boundaries, starts) },
    hours: series(hourly),
    before: same ? series(same) : null,
  }
}

/** Multi-day totals and the trend are already in the heatmap. A clock or project ranking is
 * range-specific: leave those panels and export unavailable until the matching reply arrives. */
export function dailyPreview(
  page: UsagePage | null,
  filters: UsageFilters,
  generation: number,
  today: number,
  firstDay: number,
  hosts: readonly (string | null)[],
  now: number,
): UsagePage | null {
  if (
    !page ||
    page.today !== today ||
    page.firstDay !== firstDay ||
    !hosts.length ||
    !hosts.every((h) => page.byHost.summaries.has(h)) ||
    [...page.byHost.summaries.keys()].some(
      (h) => !hosts.includes(h) && !page.missing.includes(h),
    ) ||
    page.filters.scope !== filters.scope ||
    page.filters.model !== filters.model ||
    page.filters.project !== filters.project ||
    filters.range.kind === 'window'
  )
    return null
  // The last page can include a disconnected host's cached breakdown for the old range.
  // Preview only the computers that can answer the new query.
  const daily = (s: UsageSummary): UsageSummary => ({ ...s, models: [], projects: [], clock: [] })
  const summaries = new Map(hosts.map((host) => [host, daily(page.byHost.summaries.get(host)!)]))
  const summary =
    summaries.size === page.byHost.summaries.size
      ? daily(page.summary)
      : mergeSummaries([...summaries.values()])
  const range = rangeOf(filters.range, today, summary.first)
  if (oneDay(range)) return null
  const compare = comparison(filters.range, range, today, now)
  const from = compare.kind === 'before' ? compare.range.from : range.from
  if (from < page.starts[0]! || range.to > page.starts.at(-1)!) return null
  return {
    ...page,
    generation,
    range,
    filters: {
      range: filters.range,
      scope: filters.scope,
      model: filters.model,
      project: filters.project,
    },
    compare,
    hours: null,
    sameTime: null,
    clock: range,
    summary,
    used: Object.fromEntries([...summaries].map(([host, answer]) => [host ?? '', answer.agents])),
    byHost: {
      summaries,
      hours: new Map(),
      sameTime: new Map(),
    },
  }
}
