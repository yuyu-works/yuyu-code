// The letter's amounts and times in words. All of them come with the letter.
import type { TFunction } from 'i18next'
import { currencySymbolPrefix } from '@shared/provider-model-display'
import { currentLocale } from '@renderer/lib/i18n'

const HOUR = 3_600_000
const DAY_HOURS = 24

/** An amount as a figure, its symbol apart: ["$", "12.00"]. */
export const figure = (amount: string, currency: string): [symbol: string, digits: string] => [
  currencySymbolPrefix(currency),
  Number(amount).toFixed(2),
]

export const shortFigure = (amount: string, currency: string): string =>
  figure(amount, currency).join('')

/** An amount as a letter says it, without cents it does not have: "12 yuan", "$12". */
export function spoken(t: TFunction<'yuyu'>, amount: string, currency: string): string {
  const digits = new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 2 }).format(
    Number(amount),
  )
  return currency === 'CNY'
    ? t('letter.yuan', { amount: digits })
    : `${currencySymbolPrefix(currency)}${digits}`
}

/** How long credit lasts: in days when they are whole. */
export const period = (t: TFunction<'yuyu'>, hours: number): string =>
  hours % DAY_HOURS === 0
    ? t('letter.days', { count: hours / DAY_HOURS })
    : t('letter.hours', { count: hours })

/** What is left of it, for the chip in the composer: days, then hours, then hardly any. */
export function left(t: TFunction<'yuyu'>, ms: number): string {
  const hours = ms / HOUR
  if (hours >= 36) return t('letter.days', { count: Math.round(hours / DAY_HOURS) })
  return hours >= 1 ? t('letter.hours', { count: Math.floor(hours) }) : t('letter.lastHour')
}

/** Chinese dates come without the spaces its text has around figures. */
const dated = (at: number, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(currentLocale(), options)
    .format(at)
    .replace(/(?<=\d)(?=\p{Script=Han})|(?<=\p{Script=Han})(?=\d)/gu, ' ')

const clock = (): Intl.DateTimeFormatOptions => ({
  hour: currentLocale().startsWith('zh') ? '2-digit' : 'numeric',
  minute: '2-digit',
})

export const longDate = (at: number): string => dated(at, { dateStyle: 'long' })

export const dayAndTime = (at: number): string =>
  dated(at, { month: 'long', day: 'numeric', ...clock() })

/** A time of night, from minutes counted on past midnight. */
export const nightTime = (minutes: number): string =>
  dated(new Date(2000, 0, 1, 0, minutes).getTime(), clock())

/** A year's count in full. */
export const total = (n: number): string => new Intl.NumberFormat(currentLocale()).format(n)
