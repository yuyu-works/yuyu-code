import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentId } from '@shared/thread'
import { useTokenUnit } from '@renderer/hooks/use-token-unit'
import { cost, percent, tokens } from '@renderer/lib/format'
import { currentLocale } from '@renderer/lib/i18n'
import {
  addDays,
  namesYear,
  wholeMonth,
  type MetricKind,
  type TrendBar,
  type TrendUnit,
} from './model'
import { useUsageName } from './yuyu-names'

/** A chart can label dozens of days. Build at most two date formatters for the whole series. */
function dateLabel(locale: string, weekday = false) {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
  if (weekday) options.weekday = 'short'
  let plain: Intl.DateTimeFormat | undefined
  let dated: Intl.DateTimeFormat | undefined
  return (from: number, last = from) => {
    const year = new Date().getFullYear()
    const thisYear = new Date(from).getFullYear() === year && new Date(last).getFullYear() === year
    const format = thisYear
      ? (plain ??= new Intl.DateTimeFormat(locale, options))
      : (dated ??= new Intl.DateTimeFormat(locale, { ...options, year: 'numeric' }))
    return last === from ? format.format(from) : format.formatRange(from, last)
  }
}

/** "Sep 1 - Oct 22" for [from, to), or one day alone. */
export function useRangeText(): (from: number, to: number) => string {
  const { i18n } = useTranslation('usage')
  return useMemo(() => {
    const label = dateLabel(i18n.language)
    return (from: number, to: number) => label(from, addDays(to, -1))
  }, [i18n.language])
}

/** "Tue, Oct 13", with the year when it is not this one. */
export function dayText(day: number): string {
  return dateLabel(currentLocale(), true)(day)
}

/** "Dec 22, 8:14 PM", with the year when it is not this one. */
export function momentText(at: number): string {
  const thisYear = new Date(at).getFullYear() === new Date().getFullYear()
  return new Intl.DateTimeFormat(currentLocale(), {
    ...(thisYear ? {} : { year: 'numeric' }),
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(at)
}

/** An amount in the metric, compact, and in words for screen readers. */
export function useMetricText(kind: MetricKind, currency: string) {
  const { t } = useTranslation('usage')
  const usageAgentName = useUsageName()
  const tokenUnit = useTokenUnit()
  return useMemo(() => {
    const short = (value: number) =>
      kind === 'cost' ? cost(value, currency) : tokens(value, tokenUnit)
    const unit = (value: number): string => {
      const text = tokens(value, tokenUnit)
      if (kind === 'tokens') return t('units.tokens', { value: text })
      if (kind === 'cost') return cost(value, currency)
      return kind === 'requests'
        ? t(value === 1 ? 'units.request' : 'units.requests', { value: text })
        : t(value === 1 ? 'units.turn' : 'units.turns', { value: text })
    }
    const sentence = (date: string, value: number): string =>
      kind === 'tokens'
        ? t('trend.label', { date, tokens: tokens(value, tokenUnit) })
        : kind === 'cost'
          ? t('trend.labelCost', { date, cost: cost(value, currency) })
          : t('trend.labelCount', { date, value: unit(value) })
    const part = (agent: AgentId, value: number): string =>
      t(
        kind === 'tokens'
          ? 'trend.agent'
          : kind === 'cost'
            ? 'trend.agentCost'
            : 'trend.agentCount',
        {
          agent: usageAgentName(agent),
          tokens: tokens(value, tokenUnit),
          cost: cost(value, currency),
          value: unit(value),
        },
      )
    return { short, sentence, part }
  }, [kind, currency, t, tokenUnit, usageAgentName])
}

let percentages: { locale: string; whole: Intl.NumberFormat; change: Intl.NumberFormat } | undefined

function percentFormats() {
  const locale = currentLocale()
  if (!percentages || percentages.locale !== locale) {
    const options = { style: 'percent', maximumFractionDigits: 0 } as const
    percentages = {
      locale,
      whole: new Intl.NumberFormat(locale, options),
      change: new Intl.NumberFormat(locale, { ...options, signDisplay: 'exceptZero' }),
    }
  }
  return percentages
}

/** A share as a whole percentage: "21%". */
export function wholePercent(share: number): string {
  return percentFormats().whole.format(share)
}

/** A share as `percent` writes it, or "<0.1%" for a sliver that would read as none. */
export function sharePercent(share: number): string {
  const text = percent(share)
  return share > 0 && text === percent(0) ? `<${percent(0.001)}` : text
}

/** A share as a whole percentage, or "<1%" for a sliver that would read as none. */
export function shareWhole(share: number): string {
  const text = wholePercent(share)
  return share > 0 && text === wholePercent(0) ? `<${wholePercent(0.01)}` : text
}

/** A change as a signed whole percentage: "+23%", "−8%". */
export function changePercent(share: number): string {
  return percentFormats().change.format(share)
}

/**
 * Each period's labels: short for an axis, "3 PM" or "Nov 2", with the year where the periods
 * cross one; and long for a tooltip, the hour, the day, the week's days or the month.
 */
export function usePeriodText(
  unit: TrendUnit,
  bars: readonly Pick<TrendBar, 'from' | 'to'>[],
  zoned = false,
): { short: string[]; long: string[] } {
  const { t, i18n } = useTranslation('usage')
  return useMemo(() => {
    const froms = bars.map((bar) => bar.from)
    if (unit === 'hour') {
      const time = new Intl.DateTimeFormat(i18n.language, { hour: 'numeric' })
      const hour = new Intl.DateTimeFormat(i18n.language, {
        hour: 'numeric',
        minute: '2-digit',
        ...(zoned ? { timeZoneName: 'short' } : {}),
      })
      return {
        short: froms.map((from) => time.format(from)),
        // Not formatRange, which adds both dates to the day's last hour.
        long: bars.map(({ from, to }) =>
          t('trend.hour', { from: hour.format(from), to: hour.format(to) }),
        ),
      }
    }
    const date: Intl.DateTimeFormatOptions =
      unit === 'month' ? { month: 'short' } : { month: 'short', day: 'numeric' }
    const plain = new Intl.DateTimeFormat(i18n.language, date)
    const dated = new Intl.DateTimeFormat(i18n.language, { ...date, year: 'numeric' })
    const label = unit === 'day' ? dateLabel(currentLocale(), true) : dateLabel(i18n.language)
    return {
      short: froms.map((from, i) =>
        (namesYear(froms, i, i > 0 ? i - 1 : null) ? dated : plain).format(from),
      ),
      long: bars.map((bar) =>
        unit === 'day'
          ? label(bar.from)
          : unit === 'month' && wholeMonth(bar)
            ? dated.format(bar.from)
            : label(bar.from, addDays(bar.to, -1)),
      ),
    }
  }, [unit, bars, i18n.language, zoned, t])
}
