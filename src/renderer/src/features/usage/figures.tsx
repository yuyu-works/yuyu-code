// The four figures under the plan limits: tokens, requests, the estimated cost and what came from
// the prompt cache, whatever the metric, each set against the period before. Costs in several
// currencies stand side by side. Pointing at a chart reads it in the card's top line.

import { useMemo, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import {
  Activity01Icon,
  ArrowUpRight01Icon,
  Coins01Icon,
  DatabaseIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Trans } from '@renderer/components/trans'
import { DOLLARS, type TokenParts, type UsageScope } from '@shared/usage'
import { costsOf, partsIn, savingsOf, unpricedTokensOf, type Amount } from '@shared/usage-currency'
import { Icon } from '@renderer/components/affect/app-shell'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { known, plain } from '@renderer/features/theme-components/data'
import { ThemePart } from '@renderer/features/theme-components/theme-part'
import { useTokenUnit } from '@renderer/hooks/use-token-unit'
import {
  clockTime,
  cost,
  costs,
  currencyName,
  exactTurnCost,
  percent,
  tokens,
} from '@renderer/lib/format'
import type { UsagePage as PageData } from '@renderer/stores/usage'
import { useBarReading } from './bar-reading'
import { Bars } from './bars'
import { Count } from './count'
import {
  addDays,
  change,
  costBefore,
  daysIn,
  dayTotals,
  figures,
  fromCache,
  hourBars,
  metricKind,
  metricValue,
  trend,
  type AgentFilter,
  type DayTotal,
  type Metric,
  type TokenPart,
} from './model'
import { COMPOSITION, PART_COLOR } from './plot'
import { changePercent, dayText, sharePercent, usePeriodText, useRangeText } from './text'

/** The days the bars show for a one-day range, whose trend is by hour: the week to it. */
const WEEK = 7
const DAY_MS = 86_400_000

/**
 * One day's totals per hour, or a plan window's per hour or part of a day, the starts they were
 * summed over, and whether clocks change.
 */
export interface HourTotals {
  unit: 'hour' | 'day'
  totals: DayTotal[]
  starts: number[]
  zoned: boolean
}

export function FigureCards({
  page,
  days,
  hours,
  begun,
  agent,
  scope,
  currencies,
  onCurrency,
  metric,
  onMetricChange,
}: {
  page: PageData
  /** The page's days, or a plan window's own periods, for the agents the filter keeps, in every currency. */
  days: DayTotal[]
  hours: HourTotals | null
  /** The end of the period under way in `hours`. */
  begun: number
  agent: AgentFilter
  scope: UsageScope
  /** The page's currencies, in the order they are shown. */
  currencies: readonly string[]
  /** Shows the charts below in a currency. */
  onCurrency: (currency: string) => void
  metric: Metric
  onMetricChange: (next: Metric) => void
}) {
  const { t } = useTranslation('usage')
  const { t: pageText } = useTranslation('yuyu')
  const tokenUnit = useTokenUnit()
  const formatCount = (value: number) => tokens(value, tokenUnit)
  const rangeText = useRangeText()
  const { range, compare } = page
  const requestKind = metricKind('requests', scope) as 'requests' | 'turns'
  const facts = useMemo(() => figures(days, range), [days, range])
  // A day so far is counted by its hours, any other range by its days.
  const span = useMemo(
    () => (hours ? figures(hours.totals, { from: hours.starts[0]!, to: begun }) : facts),
    [hours, begun, facts],
  )
  const before = useMemo(() => {
    if (compare.kind === 'before') return figures(days, compare.range)
    if (compare.kind === 'sameTime' && page.sameTime) {
      const starts = [compare.range.from, compare.range.to]
      return figures(dayTotals(page.sameTime, starts, agent), compare.range)
    }
    return null
  }, [compare, days, page.sameTime, agent])

  // The range's own currencies, of the page's, whose charts may reach further back.
  const spent = useMemo(() => costsOf([facts.parts], currencies), [facts.parts, currencies])
  const pair = spent.length > 1
  const currency = spent[0]?.currency ?? currencies[0] ?? DOLLARS

  // The bars: a plan window's periods so far, the week up to a one-day range, else the trend's.
  const window = page.filters.range.kind === 'window' ? hours : null
  const weekly = hours !== null && !window
  const periods = useMemo(() => {
    const of = (from: DayTotal[], metric: Metric, windowTotals?: DayTotal[]) =>
      window
        ? hourBars(windowTotals ?? window.totals, window.starts, metric, scope).filter(
            (bar) => bar.from < begun,
          )
        : weekly
          ? from
              .filter((d) => d.day >= addDays(range.from, 1 - WEEK) && d.day <= range.from)
              .map((d) => ({
                from: d.day,
                to: addDays(d.day, 1),
                total: metricValue(d.parts, metric, scope) ?? 0,
              }))
          : trend(from, range, page.firstDay, metric, scope).bars
    return {
      tokens: of(days, 'tokens'),
      requests: of(days, 'requests'),
      cost: pair
        ? []
        : of(
            daysIn(days, currency, true),
            'cost',
            window ? daysIn(window.totals, currency, true) : undefined,
          ),
    }
  }, [window, begun, weekly, days, range, page.firstDay, scope, pair, currency])
  const unit = window ? window.unit : weekly ? 'day' : trend(days, range, page.firstDay).unit
  const labels = usePeriodText(unit, periods.tokens, window?.zoned)

  const used = facts.activeDays > 0
  const requests = metricValue(facts.parts, 'requests', scope) ?? 0
  const total = pair ? null : (spent[0]?.amount ?? null)
  const per = hours?.unit ?? 'day'
  const perPeriod = (value: number) => (span.activePeriods > 0 ? value / span.activePeriods : null)
  const unpriced = unpricedTokensOf(facts.parts)
  const saved = savingsOf([facts.parts], currencies.length > 0 ? currencies : [DOLLARS])
  const unknownRequests = facts.parts.unknownRequests ?? 0
  const cache = fromCache(facts.parts)
  // Turns read back from before currencies were kept cost an amount with no savings beside it.
  const savingsKnown = !facts.parts.currencies

  /**
   * The line that sets a figure against the period before, or says since when it counts; `unknown`
   * says why it cannot be compared, in short for the card and in full.
   */
  const versus = (
    current: number,
    previous: number | null,
    unknown: { line: string; text: string } | null = null,
  ): Versus | null => {
    if (compare.kind === 'since') {
      const text = t('figures.since', { date: dayText(compare.from) })
      return { line: text, text, when: null }
    }
    if (previous === null || compare.kind === 'none') return null
    const shift = unknown === null ? change(current, previous) : null
    // Something was used, but this figure of it is 0: there is no share to give.
    if (shift === null && unknown === null && before && before.tokens > 0) return null
    const sameTime = compare.kind === 'sameTime'
    const days = Math.round((compare.range.to - compare.range.from) / DAY_MS)
    const none =
      unknown?.line ?? t(sameTime ? 'figures.noneYesterday' : 'figures.noneBefore', { count: days })
    const when = sameTime
      ? t('figures.yesterdayUntil', { time: clockTime(compare.range.to) })
      : rangeText(compare.range.from, compare.range.to)
    const key = sameTime ? 'figures.vsYesterday' : 'figures.vsBefore'
    return {
      text:
        shift === null
          ? (unknown?.text ?? none)
          : plain(t(key, { change: changePercent(shift), count: days })),
      line:
        shift === null ? (
          none
        ) : (
          <Trans
            t={t}
            i18nKey={key}
            values={{ change: changePercent(shift), count: days }}
            components={{ b: <b /> }}
          />
        ),
      short: shift === null ? undefined : changePercent(shift),
      when: unknown ? `${unknown.text} · ${when}` : when,
    }
  }
  const tokenChange = versus(facts.tokens, before?.tokens ?? null)
  const requestChange = versus(
    requests,
    before ? (metricValue(before.parts, 'requests', scope) ?? 0) : null,
  )
  const previousCost = (of: string) => before && (partsIn(before.parts, of, true).cost ?? 0)
  const beforeInCurrency =
    before && !pair ? { ...before, parts: partsIn(before.parts, currency, true) } : null
  const priced = beforeInCurrency && costBefore(beforeInCurrency)
  const costChange =
    total === null
      ? null
      : versus(
          total,
          previousCost(currency),
          priced === 'unpriced' || priced === 'partly'
            ? {
                line: t(`figures.costBefore.${priced}Short`),
                text: t(`figures.costBefore.${priced}`),
              }
            : null,
        )

  const average = perPeriod(facts.tokens)
  const requestAverage = perPeriod(requests)

  // What came from the cache, as the words under its name say it.
  const cacheText =
    cache.share === null
      ? null
      : saved.length > 0
        ? t('figures.saved', {
            cost:
              saved.length > 2
                ? t('figures.savedMore', {
                    cost: costs(saved.slice(0, 1)),
                    count: saved.length - 1,
                  })
                : costs(saved),
          })
        : cache.read === 0
          ? t('figures.cacheNone')
          : savingsKnown
            ? t('figures.savedNone')
            : null

  /** The figures as fields, for a theme that draws them itself. */
  const draw = () => {
    const none = t('figures.none')
    const figure = (
      id: Metric,
      label: string,
      value: string | null,
      versus: Versus | null,
      detail: string,
    ) => ({
      id,
      label,
      ...known({ value, change: versus?.short, against: versus?.text }),
      detail,
      selected: metric === id,
      choice: true,
      series: periods[id].map((period) => period.total),
      bars: shares(periods[id].map((period) => period.total)),
    })
    const all = COMPOSITION.reduce((sum, part) => sum + facts.parts[part], 0)
    return {
      data: {
        metric,
        figures: [
          figure(
            'tokens',
            t('figures.tokens'),
            used ? formatCount(facts.tokens) : null,
            tokenChange,
            average === null
              ? none
              : plain(
                  t(`figures.tokensPer.${per}`, {
                    value: formatCount(average),
                    active: span.activePeriods,
                    count: span.periods,
                  }),
                ),
          ),
          figure(
            'requests',
            t(`metrics.${requestKind}`),
            used ? formatCount(requests) : null,
            requestChange,
            requestAverage === null || requests <= 0
              ? unknownRequests > 0
                ? t('figures.unknownShort', { count: unknownRequests })
                : none
              : [
                  plain(
                    t(`figures.requestsPer.${requestKind}.${per}`, {
                      value: formatCount(
                        requestAverage < 10 ? requestAverage : Math.round(requestAverage),
                      ),
                      tokens: formatCount(facts.tokens / requests),
                    }),
                  ),
                  unknownRequests > 0 && t('figures.unknownShort', { count: unknownRequests }),
                ]
                  .filter(Boolean)
                  .join(' · '),
          ),
          figure(
            'cost',
            t('figures.cost'),
            pair ? costs(spent, ' · ') : total === null ? null : cost(total, currency),
            costChange,
            pair
              ? unpriced > 0
                ? t('figures.unpricedShort', { tokens: formatCount(unpriced) })
                : ''
              : total === null
                ? used
                  ? t('figures.noPrice')
                  : none
                : [
                    requests > 0 &&
                      plain(
                        t(`figures.costPer.${requestKind}`, {
                          value: cost(total / requests, currency),
                        }),
                      ),
                    unpriced > 0 && t('figures.unpricedShort', { tokens: formatCount(unpriced) }),
                  ]
                    .filter(Boolean)
                    .join(' · '),
          ),
          {
            id: 'cache',
            label: pageText('usagePage.cacheRate'),
            ...known({
              value: cache.share === null ? null : percent(cache.share),
              against: cacheText,
            }),
            detail:
              cache.share === null
                ? none
                : plain(
                    t('figures.cacheParts', {
                      read: formatCount(facts.parts.cacheRead),
                      written: formatCount(facts.parts.cacheWrite),
                    }),
                  ),
            selected: false,
            choice: false,
            series: [],
            bars: [],
          },
        ],
        kinds: COMPOSITION.filter((part) => facts.parts[part] > 0).map((part) => ({
          id: part,
          label: t(`figures.parts.${part}`),
          value: formatCount(facts.parts[part]),
          percent: (facts.parts[part] / all) * 100,
          color: PART_COLOR[part],
        })),
      },
      actions: {
        tokens: () => onMetricChange('tokens'),
        requests: () => onMetricChange('requests'),
        cost: () => onMetricChange('cost'),
      },
      root: {
        render: (
          <section
            data-kettu-slot="usage-chart"
            className="k-u-span-12"
            aria-label={t('figures.label')}
          />
        ),
      },
    }
  }

  return (
    <ThemePart id="usage.totals" draw={draw}>
      <section
        data-kettu-slot="usage-chart"
        className="k-u-figs k-u-span-12"
        aria-label={t('figures.label')}
      >
        <BarFigure
          icon={Activity01Icon}
          label={t('figures.tokens')}
          selected={metric === 'tokens'}
          onSelect={() => onMetricChange('tokens')}
          value={used ? <Count value={facts.tokens} /> : null}
          values={periods.tokens.map((p) => p.total)}
          labels={labels}
          format={formatCount}
          versus={tokenChange}
          detail={
            average === null ? (
              t('figures.none')
            ) : (
              <Trans
                t={t}
                i18nKey={`figures.tokensPer.${per}`}
                values={{
                  value: formatCount(average),
                  active: span.activePeriods,
                  count: span.periods,
                }}
                components={{ b: <b /> }}
              />
            )
          }
        />
        <BarFigure
          icon={ArrowUpRight01Icon}
          label={t(`metrics.${requestKind}`)}
          selected={metric === 'requests'}
          onSelect={() => onMetricChange('requests')}
          value={used ? <Count value={requests} /> : null}
          values={periods.requests.map((p) => p.total)}
          labels={labels}
          format={formatCount}
          versus={requestChange}
          detail={
            requestAverage === null || requests <= 0 ? (
              unknownRequests > 0 ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="k-u-fig__hint" />}>
                    {t('figures.unknownShort', { count: unknownRequests })}
                  </TooltipTrigger>
                  <TooltipContent className="max-w-72">
                    {t('figures.unknown', { count: unknownRequests })}
                  </TooltipContent>
                </Tooltip>
              ) : (
                t('figures.none')
              )
            ) : (
              <>
                <Trans
                  t={t}
                  i18nKey={`figures.requestsPer.${requestKind}.${per}`}
                  values={{
                    value: formatCount(
                      requestAverage < 10 ? requestAverage : Math.round(requestAverage),
                    ),
                    tokens: formatCount(facts.tokens / requests),
                  }}
                  components={{ b: <b /> }}
                />
                {unknownRequests > 0 && (
                  <>
                    {' · '}
                    <Tooltip>
                      <TooltipTrigger render={<span className="k-u-fig__hint" />}>
                        {t('figures.unknownShort', { count: unknownRequests })}
                      </TooltipTrigger>
                      <TooltipContent className="max-w-72">
                        {t('figures.unknown', { count: unknownRequests })}
                      </TooltipContent>
                    </Tooltip>
                  </>
                )}
              </>
            )
          }
        />
        {pair ? (
          <CostPair
            spent={spent}
            changeOf={({ amount, currency }) => {
              const previous = previousCost(currency)
              if (previous === null) return null
              const shift = change(amount, previous)
              return shift === null ? t('figures.newCost') : changePercent(shift)
            }}
            against={
              compare.kind === 'since'
                ? t('figures.since', { date: dayText(compare.from) })
                : !before || compare.kind === 'none'
                  ? null
                  : compare.kind === 'sameTime'
                    ? t('figures.changesYesterday')
                    : t('figures.changesBefore', {
                        count: Math.round((compare.range.to - compare.range.from) / DAY_MS),
                      })
            }
            unpriced={unpriced}
            formatCount={formatCount}
            onCurrency={onCurrency}
          />
        ) : (
          <BarFigure
            icon={Coins01Icon}
            label={t('figures.cost')}
            selected={metric === 'cost'}
            onSelect={() => onMetricChange('cost')}
            value={
              total === null ? null : currency === DOLLARS ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="tabular-nums" />}>
                    {cost(total, currency)}
                  </TooltipTrigger>
                  <TooltipContent>{exactTurnCost(total)}</TooltipContent>
                </Tooltip>
              ) : (
                cost(total, currency)
              )
            }
            values={periods.cost.map((p) => p.total)}
            labels={labels}
            format={(value) => cost(value, currency)}
            versus={costChange}
            detail={
              total === null ? (
                used ? (
                  t('figures.noPrice')
                ) : (
                  t('figures.none')
                )
              ) : (
                <>
                  {requests > 0 && (
                    <Trans
                      t={t}
                      i18nKey={`figures.costPer.${requestKind}`}
                      values={{ value: cost(total / requests, currency) }}
                      components={{ b: <b /> }}
                    />
                  )}
                  {unpriced > 0 && (
                    <>
                      {requests > 0 && ' · '}
                      <Tooltip>
                        <TooltipTrigger render={<span className="k-u-fig__hint" />}>
                          {t('figures.unpricedShort', { tokens: formatCount(unpriced) })}
                        </TooltipTrigger>
                        <TooltipContent className="max-w-72">
                          {t('figures.unpriced', { tokens: formatCount(unpriced) })}
                        </TooltipContent>
                      </Tooltip>
                    </>
                  )}
                </>
              )
            }
          />
        )}
        <CompositionFigure
          icon={DatabaseIcon}
          wide={pair}
          label={pageText('usagePage.cacheRate')}
          value={cache.share === null ? null : percent(cache.share)}
          parts={facts.parts}
          versus={
            cacheText === null
              ? null
              : saved.length > 0
                ? {
                    text: cacheText,
                    line: <span className="k-u-fig__saved">{cacheText}</span>,
                    when: t('figures.savedAt'),
                  }
                : { text: cacheText, line: cacheText, when: null }
          }
          detail={
            cache.share === null ? (
              t('figures.none')
            ) : (
              <Trans
                t={t}
                i18nKey="figures.cacheParts"
                values={{
                  read: formatCount(facts.parts.cacheRead),
                  written: formatCount(facts.parts.cacheWrite),
                }}
                components={{ b: <b /> }}
              />
            )
          }
        />
      </section>
    </ThemePart>
  )
}

/** Each value against the highest of them, 0 to 1. */
function shares(values: readonly number[]): number[] {
  const top = Math.max(...values, 0)
  return values.map((value) => (top > 0 ? value / top : 0))
}

/** Amounts together longer than this are set smaller, so both fit beside each other. */
const PAIR_LENGTH = 12

/**
 * The cost in several currencies: the first two beside each other, each with its name and change,
 * then what the changes are against or, with more currencies, the other amounts.
 */
function CostPair({
  spent,
  changeOf,
  against,
  unpriced,
  formatCount,
  onCurrency,
}: {
  spent: readonly Amount[]
  changeOf: (spent: Amount) => string | null
  against: string | null
  unpriced: number
  formatCount: (value: number) => string
  onCurrency: (currency: string) => void
}) {
  const { t } = useTranslation('usage')
  const first = spent.slice(0, 2).map((item) => ({
    currency: item.currency,
    name: currencyName(item.currency),
    text: cost(item.amount, item.currency),
    change: changeOf(item),
  }))
  const others = costs(spent.slice(2), ' · ')
  const chars = first.reduce((sum, item) => sum + item.text.length, 0)
  return (
    <div className="k-u-card k-u-fig" data-wide="">
      <span className="k-u-fig__top">
        <span className="k-u-fig__name">
          <Icon icon={Coins01Icon} size={13} />
          {t('figures.cost')}
        </span>
        {against && (
          <span className="k-u-fig__cap">
            <span className="k-u-fig__vs">{against}</span>
          </span>
        )}
      </span>
      <div
        className="k-u-pair"
        data-long={chars > PAIR_LENGTH || undefined}
        style={{ '--chars': chars } as CSSProperties}
      >
        {first.map((item) => (
          <button
            key={item.currency}
            type="button"
            title={t('figures.showCurrency', { currency: item.name })}
            onClick={() => onCurrency(item.currency)}
          >
            <strong className="k-num">{item.text}</strong>
            <span>
              {item.name}
              {item.change && <b className="k-num"> {item.change}</b>}
            </span>
          </button>
        ))}
      </div>
      <span className="k-u-fig__line" title={others || undefined}>
        {others ? (
          <Trans
            t={t}
            i18nKey="figures.moreCosts"
            values={{ costs: others }}
            components={{ n: <span className="k-num" /> }}
          />
        ) : unpriced > 0 ? (
          <Tooltip>
            <TooltipTrigger render={<span className="k-u-fig__hint" />}>
              {t('figures.unpricedShort', { tokens: formatCount(unpriced) })}
            </TooltipTrigger>
            <TooltipContent className="max-w-72">
              {t('figures.unpriced', { tokens: formatCount(unpriced) })}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </span>
    </div>
  )
}

/** What a figure's top line says against the period before, and what its tooltip adds. */
interface Versus {
  line: ReactNode
  /** The same in words alone. */
  text: string
  /** The change alone, for a card too narrow for the whole line. */
  short?: string
  when: string | null
}

/** What is under the pointer, in place of the comparison. */
interface Reading {
  color?: string
  label: string
  /** The label for a narrow card. */
  short?: string
  value: string
}

interface FigureProps {
  icon: Parameters<typeof Icon>[0]['icon']
  label: string
  /** Takes a row of its own in a narrow pane, as the card beside it does. */
  wide?: boolean
  value: ReactNode
  versus: Versus | null
  detail: ReactNode
  selected?: boolean
  onSelect?: () => void
}

/** A figure's card: its name and the comparison, the value, a chart across the card, one line. */
function Figure({
  icon,
  label,
  wide = false,
  value,
  versus,
  reading,
  chart,
  detail,
  selected,
  onSelect,
}: FigureProps & { reading: Reading | null; chart: ReactNode }) {
  const line = versus && (
    <>
      <span data-long={versus.short !== undefined || undefined}>{versus.line}</span>
      {versus.short !== undefined && <b data-short="">{versus.short}</b>}
    </>
  )
  const inner = (
    <>
      <span className="k-u-fig__top">
        <span className="k-u-fig__name">
          <Icon icon={icon} size={13} />
          {label}
        </span>
        <span className="k-u-fig__cap" data-reading={reading !== null || undefined}>
          {versus?.when ? (
            <Tooltip>
              <TooltipTrigger render={<span className="k-u-fig__vs" />}>{line}</TooltipTrigger>
              <TooltipContent>{versus.when}</TooltipContent>
            </Tooltip>
          ) : (
            <span className="k-u-fig__vs">{line}</span>
          )}
          {reading && (
            <span aria-hidden className="k-u-fig__read">
              {reading.color && <i style={{ background: reading.color }} />}
              <span data-long={reading.short !== undefined || undefined}>{reading.label}</span>
              {reading.short !== undefined && <span data-short="">{reading.short}</span>}
              <b className="k-num">{reading.value}</b>
            </span>
          )}
        </span>
      </span>
      <strong className="k-u-fig__value k-num" data-none={value === null || undefined}>
        {value ?? '—'}
      </strong>
      <span className="k-u-fig__chart">{chart}</span>
      <span className="k-u-fig__line">{detail}</span>
    </>
  )
  if (onSelect) {
    return (
      <button
        type="button"
        className="k-u-card k-u-fig"
        data-wide={wide || undefined}
        aria-pressed={selected === true}
        onClick={onSelect}
      >
        {inner}
      </button>
    )
  }
  return (
    <div className="k-u-card k-u-fig" data-wide={wide || undefined}>
      {inner}
    </div>
  )
}

/** A figure over its bars, one a period, each read in the card's top line. */
function BarFigure({
  values,
  labels,
  format,
  ...figure
}: FigureProps & {
  values: readonly number[]
  labels: { short: readonly string[]; long: readonly string[] }
  format: (value: number) => string
}) {
  const { t } = useTranslation('usage')
  const bars = useBarReading(values.length)
  const { at } = bars
  return (
    <Figure
      {...figure}
      reading={
        at === null
          ? null
          : {
              label: labels.long[at]!,
              short: labels.short[at]!,
              value: values[at]! > 0 ? format(values[at]!) : t('figures.none'),
            }
      }
      chart={values.length > 0 && <Bars values={values} reading={bars} />}
    />
  )
}

/** What came from the cache, over what the tokens are made of: one bar of its kinds. */
function CompositionFigure({ parts, ...figure }: FigureProps & { parts: TokenParts }) {
  const { t } = useTranslation('usage')
  const tokenUnit = useTokenUnit()
  const [on, setOn] = useState<TokenPart | null>(null)
  const total = COMPOSITION.reduce((sum, part) => sum + parts[part], 0)
  const shown = COMPOSITION.filter((part) => parts[part] > 0)
  const read = on !== null && parts[on] > 0 ? on : null
  /** The kind nearest the pointer, since most are slivers beside the cache's. */
  const point = (event: PointerEvent<HTMLSpanElement>) => {
    const x = event.clientX
    let nearest: TokenPart | null = null
    let least = Infinity
    event.currentTarget.querySelectorAll('.k-u-mix > i').forEach((slice, i) => {
      const box = slice.getBoundingClientRect()
      const away = Math.max(box.left - x, x - box.right, 0)
      if (away < least) {
        least = away
        nearest = shown[i] ?? null
      }
    })
    setOn(nearest)
  }
  return (
    <Figure
      {...figure}
      reading={
        read === null
          ? null
          : {
              color: PART_COLOR[read],
              label: t(`figures.parts.${read}`),
              value: `${tokens(parts[read], tokenUnit)} · ${sharePercent(parts[read] / total)}`,
            }
      }
      chart={
        <span
          aria-hidden
          className="k-u-mixbox"
          data-reading={read !== null || undefined}
          onPointerMove={point}
          onPointerLeave={() => setOn(null)}
        >
          <span className="k-u-mix__key">
            {shown.map((part) => (
              <span key={part} data-on={part === read || undefined}>
                <i style={{ background: PART_COLOR[part] }} />
                {t(`figures.parts.${part}`)}
              </span>
            ))}
          </span>
          <span className="k-u-mix">
            {shown.map((part) => (
              <i
                key={part}
                data-on={part === read || undefined}
                style={{ flexGrow: parts[part] / total, background: PART_COLOR[part] }}
              />
            ))}
          </span>
        </span>
      }
    />
  )
}
