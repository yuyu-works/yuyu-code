import { memo, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { UsageScope } from '@shared/usage'
import { monthDay } from '@renderer/lib/format'
import type { UsagePage as PageData } from '@renderer/stores/usage'
import { ChartTip, TipRow } from './chart'
import {
  addDays,
  busiestWeekday,
  figures,
  heatLevels,
  heatmapRange,
  metricKind,
  metricValue,
  streaks,
  wholeDays,
  type DayRange,
  type DayTotal,
  type Metric,
  type ShownCurrency,
} from './model'
import { dayText, useMetricText, useRangeText, wholePercent } from './text'

/** Jan 4, 2026 was a Sunday, so the days after it name each weekday. */
const A_SUNDAY = new Date(2026, 0, 4).getTime()
/** The weekdays the rows are named by: Monday, Wednesday and Friday. */
const NAMED_DAYS = [1, 3, 5]
/** A month's name needs this many week columns clear before the next one. */
const MONTH_COLUMNS = 3
/** SVG coordinate size of one heatmap grid step (cell + gap), and corner radius on the outline. */
const OUTLINE_UNIT = 10
const OUTLINE_CORNER = 2.2

/**
 * The last 53 weeks day by day, shaded by the chosen metric, then what those weeks add up to,
 * whatever the range.
 */
export function Activity({
  days,
  page,
  metric,
  scope,
  currency,
  className,
}: {
  /** The page's days for the agents the filter keeps, in the currency. */
  days: DayTotal[]
  page: PageData
  metric: Metric
  scope: UsageScope
  currency: ShownCurrency
  className?: string
}) {
  const { t, i18n } = useTranslation('usage')
  const kind = metricKind(metric, scope)
  const text = useMetricText(kind, currency.code)
  const rangeText = useRangeText()
  const heat = heatmapRange(page.today, page.firstDay)
  const heatDays = useMemo(
    () => days.filter((d) => d.day >= heat.from && d.day < heat.to),
    [days, heat.from, heat.to],
  )
  const starts = useMemo(() => heatDays.map((d) => d.day), [heatDays])
  const values = useMemo(
    () => heatDays.map((d) => metricValue(d.parts, metric, scope) ?? 0),
    [heatDays, metric, scope],
  )
  const wholeRange = page.filters.range.kind === '365' || page.filters.range.kind === 'all'
  const selectedRange = useMemo(
    () => (wholeRange ? null : wholeDays(page.range)),
    [wholeRange, page.range],
  )
  // The card is the last year's, whatever the range above.
  const year = useMemo(() => ({ from: heat.from, to: heat.to }), [heat.from, heat.to])
  const active = useMemo(() => figures(days, year, metric, scope), [days, year, metric, scope])
  const runs = useMemo(() => streaks(days, year, page.today), [days, year, page.today])
  const weekday = useMemo(
    () => busiestWeekday(days, year, page.firstDay, metric, scope),
    [days, year, page.firstDay, metric, scope],
  )
  const weekdays = useMemo(() => {
    const names = (weekday: 'long' | 'short') => {
      const format = new Intl.DateTimeFormat(i18n.language, { weekday })
      return Array.from({ length: 7 }, (_, day) => format.format(addDays(A_SUNDAY, day)))
    }
    return { long: names('long'), short: names('short') }
  }, [i18n.language])
  const none = t('activity.stats.none')
  const stats = [
    {
      label: t('activity.stats.active'),
      value: String(active.activeDays),
      tail: t('activity.stats.activeOf', { count: active.days }),
    },
    {
      label: t('activity.stats.average'),
      value: active.average === null ? none : text.short(active.average),
      tail: active.average === null ? null : t('activity.stats.onActive'),
    },
    {
      label: t('activity.stats.current'),
      value: runs.current > 0 ? t('activity.stats.days', { count: runs.current }) : none,
    },
    {
      label: t('activity.stats.longest'),
      value: runs.longest ? t('activity.stats.days', { count: runs.longest.days }) : none,
      tail: runs.longest
        ? runs.longest.days === 1
          ? monthDay(runs.longest.from)
          : rangeText(runs.longest.from, addDays(runs.longest.to, 1))
        : null,
    },
    {
      label: t('activity.stats.weekday'),
      value: weekday ? weekdays.long[weekday.weekday] : none,
      tail: weekday && wholePercent(weekday.share),
    },
  ]
  return (
    <section
      data-kettu-slot="usage-chart"
      className={`k-u-card k-u-act ${className ?? ''}`}
      aria-labelledby="activity-title"
    >
      <header className="k-u-card__head">
        <h3 id="activity-title">{t('activity.title')}</h3>
        <span className="k-u-meta">
          {kind === 'cost' && currency.name && `${currency.name} · `}
          {t('activity.span')}
        </span>
        <span aria-hidden className="k-u-act__legend">
          {t('activity.less')}
          {[0, 1, 2, 3, 4].map((v) => (
            <i key={v} data-v={v} />
          ))}
          {t('activity.more')}
        </span>
      </header>
      <div className="k-u-act__body">
        <Heatmap
          days={starts}
          values={values}
          today={page.today}
          firstDay={page.firstDay}
          selectedRange={selectedRange}
          weekday={(day) => weekdays.short[day]!}
          label={t('activity.label')}
          tip={(i) => (values[i]! > 0 ? text.short(values[i]!) : t('figures.none'))}
          spoken={(i) => text.sentence(dayText(starts[i]!), values[i]!)}
        />
      </div>
      <dl className="k-u-act__stats">
        {stats.map((stat) => (
          <div key={stat.label}>
            <dt>{stat.label}</dt>
            <dd className="k-num">
              {stat.value}
              {stat.tail && <small>{stat.tail}</small>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

interface GridPoint {
  col: number
  row: number
}

interface GridEdge {
  from: GridPoint
  to: GridPoint
}

const pointKey = (p: GridPoint) => `${p.col},${p.row}`
const edgeKey = (e: GridEdge) => `${e.from.col},${e.from.row}>${e.to.col},${e.to.row}`

/**
 * Outer boundary path for the selected range in grid coordinates (one unit = cell + gap), or null
 * when the range covers the whole heatmap, has no overlap, or is only today.
 */
function outlinePath(
  days: readonly number[],
  range: DayRange | null,
  today: number,
): string | null {
  if (!range || days.length === 0) return null
  const cells = new Map<string, GridPoint>()
  let singleDay: number | null = null
  for (let i = 0; i < days.length; i++) {
    const day = days[i]!
    if (day < range.from || day >= range.to) continue
    const cell = { col: Math.floor(i / 7), row: i % 7 }
    cells.set(pointKey(cell), cell)
    singleDay = cells.size === 1 ? day : null
  }
  if (cells.size === 0 || cells.size === days.length) return null
  if (cells.size === 1 && singleDay === today) return null

  const outgoing = new Map<string, GridEdge[]>()
  const addEdge = (from: GridPoint, to: GridPoint) => {
    const key = pointKey(from)
    const list = outgoing.get(key)
    if (list) list.push({ from, to })
    else outgoing.set(key, [{ from, to }])
  }
  for (const { col: c, row: r } of cells.values()) {
    if (!cells.has(`${c},${r - 1}`)) addEdge({ col: c, row: r }, { col: c + 1, row: r })
    if (!cells.has(`${c + 1},${r}`)) addEdge({ col: c + 1, row: r }, { col: c + 1, row: r + 1 })
    if (!cells.has(`${c},${r + 1}`)) addEdge({ col: c + 1, row: r + 1 }, { col: c, row: r + 1 })
    if (!cells.has(`${c - 1},${r}`)) addEdge({ col: c, row: r + 1 }, { col: c, row: r })
  }

  const used = new Set<string>()
  const segments: string[] = []
  const fmt = (n: number) => Number(n.toFixed(2))
  for (const edges of outgoing.values()) {
    for (const first of edges) {
      if (used.has(edgeKey(first))) continue
      const raw: GridPoint[] = [first.from]
      let current = first
      used.add(edgeKey(current))
      while (current.to.col !== first.from.col || current.to.row !== first.from.row) {
        raw.push(current.to)
        const candidates = (outgoing.get(pointKey(current.to)) ?? []).filter(
          (edge) => !used.has(edgeKey(edge)),
        )
        if (candidates.length === 0) break
        const dx = current.to.col - current.from.col
        const dy = current.to.row - current.from.row
        // At a diagonal pinch vertex, turning clockwise (-dy, dx) keeps disjoint blocks separate.
        const next =
          candidates.find(
            (edge) => edge.to.col - edge.from.col === -dy && edge.to.row - edge.from.row === dx,
          ) ?? candidates[0]!
        used.add(edgeKey(next))
        current = next
      }
      const ring = raw.filter((curr, i) => {
        const prev = raw[(i + raw.length - 1) % raw.length]!
        const next = raw[(i + 1) % raw.length]!
        const sameCol = prev.col === curr.col && curr.col === next.col
        const sameRow = prev.row === curr.row && curr.row === next.row
        return !sameCol && !sameRow
      })
      if (ring.length < 3) continue
      const corner = (index: number) => {
        const prev = ring[(index + ring.length - 1) % ring.length]!
        const curr = ring[index]!
        const next = ring[(index + 1) % ring.length]!
        const ix = Math.sign(prev.col - curr.col)
        const iy = Math.sign(prev.row - curr.row)
        const ox = Math.sign(next.col - curr.col)
        const oy = Math.sign(next.row - curr.row)
        const x = curr.col * OUTLINE_UNIT
        const y = curr.row * OUTLINE_UNIT
        return {
          ax: fmt(x + ix * OUTLINE_CORNER),
          ay: fmt(y + iy * OUTLINE_CORNER),
          x: fmt(x),
          y: fmt(y),
          bx: fmt(x + ox * OUTLINE_CORNER),
          by: fmt(y + oy * OUTLINE_CORNER),
        }
      }
      const start = corner(0)
      let d = `M${start.bx} ${start.by}`
      for (let k = 1; k <= ring.length; k++) {
        const c = corner(k % ring.length)
        d += `L${c.ax} ${c.ay}Q${c.x} ${c.y} ${c.bx} ${c.by}`
      }
      segments.push(`${d}Z`)
    }
  }
  return segments.length > 0 ? segments.join(' ') : null
}

/** Where the arrow keys, Home and End take a day: left and right a week, up and down a day. */
function moveDay(key: string, index: number, count: number): number | null {
  const steps: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }
  const next =
    key === 'Home' ? 0 : key === 'End' ? count - 1 : key in steps ? index + steps[key]! : null
  if (next === null) return null
  return Math.min(count - 1, Math.max(0, next))
}

/**
 * A week to a column, the first day of the week on top, the months named above and three
 * weekdays beside; today is outlined and the days after it are left empty. A day is read on
 * hover, or with the arrow keys once the grid has focus.
 */
function Heatmap({
  days,
  values,
  today,
  firstDay,
  selectedRange,
  weekday,
  label,
  tip,
  spoken,
}: {
  /** The heatmap's day starts, oldest first, starting on the first day of a week. */
  days: readonly number[]
  values: readonly number[]
  today: number
  firstDay: number
  selectedRange: DayRange | null
  weekday: (day: number) => string
  label: string
  tip: (index: number) => string
  spoken: (index: number) => string
}) {
  const { i18n } = useTranslation('usage')
  const grid = useRef<HTMLDivElement>(null)
  const [picked, setChosen] = useState<number | null>(null)
  const chosen = picked !== null && picked < days.length ? picked : null
  const [at, setAt] = useState<DOMRect | null>(null)
  const levels = useMemo(() => heatLevels(values), [values])
  const busiest = useMemo(
    () =>
      values.reduce((best, value, i) => (value > (values[best] ?? 0) ? i : best), days.length - 1),
    [values, days.length],
  )
  const future = (7 - (days.length % 7)) % 7
  const columns = Math.ceil(days.length / 7)
  const outline = useMemo(
    () => outlinePath(days, selectedRange, today),
    [days, selectedRange, today],
  )
  const months = useMemo(() => {
    const format = new Intl.DateTimeFormat(i18n.language, { month: 'short' })
    const out: { column: number; text: string }[] = []
    for (let column = 0; column < columns; column++) {
      const first = days[column * 7]
      if (first === undefined) continue
      const date = new Date(first)
      if (date.getDate() > 7) continue
      const last = out[out.length - 1]
      if (last && column - last.column < MONTH_COLUMNS) continue
      out.push({ column, text: format.format(first) })
    }
    // The first column's month gives way to the next one's when they would crowd.
    if (out.length > 1 && out[1]!.column - out[0]!.column < MONTH_COLUMNS) out.shift()
    return out
  }, [days, columns, i18n.language])

  const choose = (index: number | null) => {
    setChosen(index)
    const cell =
      index === null ? null : grid.current?.querySelector<HTMLElement>(`[data-i="${index}"]`)
    setAt(cell ? cell.getBoundingClientRect() : null)
  }
  const pick = (event: PointerEvent) => {
    const index = (event.target as HTMLElement).dataset.i
    if (index !== undefined && Number(index) !== chosen) choose(Number(index))
  }

  return (
    <div className="k-u-heat" style={{ '--weeks': columns } as CSSProperties}>
      <span aria-hidden className="k-u-heat__months">
        {months.map((month) => (
          <span key={month.column} style={{ gridColumnStart: month.column + 1 }}>
            {month.text}
          </span>
        ))}
      </span>
      <span aria-hidden className="k-u-heat__days">
        {Array.from({ length: 7 }, (_, row) => {
          const day = (firstDay + row) % 7
          return <span key={row}>{NAMED_DAYS.includes(day) ? weekday(day) : ''}</span>
        })}
      </span>
      <div
        ref={grid}
        role="group"
        tabIndex={0}
        aria-label={label}
        className="k-u-act__grid"
        onPointerOver={pick}
        onPointerLeave={() => choose(null)}
        onFocus={(event) => {
          if (event.target.matches(':focus-visible') && days.length > 0) choose(busiest)
        }}
        onBlur={() => choose(null)}
        onKeyDown={(event) => {
          const next = moveDay(event.key, chosen ?? busiest, days.length)
          if (next === null) return
          event.preventDefault()
          choose(next)
        }}
      >
        <HeatCells levels={levels} today={days.indexOf(today)} chosen={chosen} />
        {Array.from({ length: future }, (_, i) => (
          <i key={`f${i}`} data-later />
        ))}
        {outline && (
          <svg
            aria-hidden
            className="k-u-act__outline"
            viewBox={`0 0 ${columns * OUTLINE_UNIT} ${7 * OUTLINE_UNIT}`}
            preserveAspectRatio="none"
          >
            <path d={outline} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
      </div>
      <ChartTip at={chosen === null ? null : at}>
        {chosen !== null && <TipRow label={dayText(days[chosen]!)} value={tip(chosen)} />}
      </ChartTip>
      <span role="status" className="sr-only">
        {chosen !== null ? spoken(chosen) : ''}
      </span>
    </div>
  )
}

/** A range change redraws the outline, but rarely changes any of the 53 weeks' shades. */
const HeatCells = memo(
  function HeatCells({
    levels,
    today,
    chosen,
  }: {
    levels: readonly number[]
    today: number
    chosen: number | null
  }) {
    return levels.map((level, i) => (
      <i
        key={i}
        data-i={i}
        data-v={level}
        data-today={i === today || undefined}
        data-on={i === chosen || undefined}
      />
    ))
  },
  (a, b) =>
    a.today === b.today &&
    a.chosen === b.chosen &&
    a.levels.length === b.levels.length &&
    a.levels.every((level, i) => level === b.levels[i]),
)
