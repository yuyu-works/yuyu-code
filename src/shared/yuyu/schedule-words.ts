// A schedule the way a person says it: "Every 30 minutes", "Weekdays", "Mon, Wed". A list shows the
// next run's time beside these words, so they leave the time out unless it is asked for.

import type { Locale } from '../locale'
import type { Schedule } from '../routines'
import { DAY, parseCron } from '../schedule'

const HOUR_MINUTES = 60
const DAY_HOURS = 24
/** Minutes of an hour that still read at a glance when written out; more is a custom schedule. */
const MAX_LISTED_MINUTES = 4

/** What a schedule comes to, whichever way it was written. */
export type PlainSchedule =
  | { kind: 'once' }
  | { kind: 'minutes'; every: number }
  | { kind: 'hours'; every: number }
  /** Runs at these minutes of every hour, which are not evenly spaced. */
  | { kind: 'hourly'; at: number[] }
  /** Runs at one time on these weekdays, Monday first, 0 being Sunday. */
  | { kind: 'days'; days: number[]; hour: number; minute: number }
  | { kind: 'custom' }

const WEEK = [1, 2, 3, 4, 5, 6, 0]
const MONTH_DAYS = Array.from({ length: 31 }, (_, i) => i + 1)
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)

const has = (values: readonly number[], all: readonly number[]): boolean =>
  all.every((value) => values.includes(value))

/** The step of values that come round evenly, across the end of the cycle too: 30 for 5 and 35. */
function evenStep(values: readonly number[], cycle: number): number | null {
  const step = cycle / values.length
  return values.every((value, i) => i === 0 || value - values[i - 1]! === step) &&
    Number.isInteger(step)
    ? step
    : null
}

function daysAt(days: readonly number[], hour: number, minute: number): PlainSchedule {
  const named = WEEK.filter((day) => days.includes(day))
  if (named.length === 0 || !Number.isInteger(hour) || !Number.isInteger(minute)) {
    return { kind: 'custom' }
  }
  return { kind: 'days', days: named, hour, minute }
}

function plainCron(expression: string): PlainSchedule {
  const cron = parseCron(expression)
  if ('reason' in cron) return { kind: 'custom' }
  const { minutes, hours } = cron
  if (!has(cron.months, MONTHS) || !has(cron.daysOfMonth, MONTH_DAYS)) return { kind: 'custom' }
  // With both day fields written out, a day needs to match only one of them, and one is every day.
  const days = cron.domStar || cron.dowStar ? cron.daysOfWeek : WEEK
  if (hours.length === 1 && minutes.length === 1) return daysAt(days, hours[0]!, minutes[0]!)
  if (!has(days, WEEK)) return { kind: 'custom' }

  if (hours.length < DAY_HOURS) {
    const every = minutes.length === 1 ? evenStep(hours, DAY_HOURS) : null
    return every === null ? { kind: 'custom' } : { kind: 'hours', every }
  }
  if (minutes.length === 1) return { kind: 'hours', every: 1 }
  const every = evenStep(minutes, HOUR_MINUTES)
  if (every !== null) return { kind: 'minutes', every }
  return minutes.length <= MAX_LISTED_MINUTES ? { kind: 'hourly', at: minutes } : { kind: 'custom' }
}

export function plainSchedule(schedule: Schedule): PlainSchedule {
  switch (schedule.kind) {
    case 'once':
      return { kind: 'once' }
    case 'every':
      return schedule.minutes % HOUR_MINUTES === 0
        ? { kind: 'hours', every: schedule.minutes / HOUR_MINUTES }
        : { kind: 'minutes', every: schedule.minutes }
    case 'weekly': {
      const [hour = NaN, minute = NaN] = schedule.time.split(':').map(Number)
      return daysAt(schedule.days, hour, minute)
    }
    case 'cron':
      return plainCron(schedule.expression)
  }
}

/** How each language names a weekday on its own and in a list: "Monday" but "Mon, Wed". */
const DAY_NAMES: Record<Locale, { alone: 'long' | 'narrow'; listed: 'short' | 'narrow' }> = {
  en: { alone: 'long', listed: 'short' },
  'zh-CN': { alone: 'narrow', listed: 'narrow' },
}

const SUNDAY = new Date(2024, 0, 7).getTime()

function makeFormats(locale: Locale) {
  const names = DAY_NAMES[locale]
  return {
    alone: new Intl.DateTimeFormat(locale, { weekday: names.alone }),
    listed: new Intl.DateTimeFormat(locale, { weekday: names.listed }),
    date: new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' }),
    clock: new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }),
  }
}

const formats = new Map<Locale, ReturnType<typeof makeFormats>>()

function formatsOf(locale: Locale): ReturnType<typeof makeFormats> {
  let made = formats.get(locale)
  if (!made) formats.set(locale, (made = makeFormats(locale)))
  return made
}

export interface PlainWordOptions {
  /** Adds the time of day it runs at, where it has one: "Weekdays at 9:00 AM". */
  withTime?: boolean
  /** Within a sentence, where they start small unless a date or a weekday comes first. */
  inText?: boolean
}

/** A schedule in plain words, translated by `t` from the routines catalog. */
export function plainScheduleWords(
  schedule: Schedule,
  t: (key: string, params?: Record<string, string | number>) => string,
  locale: Locale,
  { withTime = false, inText = false }: PlainWordOptions = {},
): string {
  const { alone, listed, date, clock } = formatsOf(locale)
  const begin = (words: string): string =>
    inText ? words.charAt(0).toLowerCase() + words.slice(1) : words
  const list = (items: string[]): string => items.reduce((a, b) => t('plain.list', { a, b }))
  const plain = plainSchedule(schedule)
  switch (plain.kind) {
    case 'once': {
      const at = withTime && schedule.kind === 'once' ? new Date(schedule.at) : null
      if (!at || Number.isNaN(at.getTime())) return begin(t('plain.once'))
      return t('plain.onceAt', { date: date.format(at), time: clock.format(at) })
    }
    case 'minutes':
      return begin(t('plain.everyMinutes', { count: plain.every }))
    case 'hours':
      return begin(
        plain.every === 1 ? t('plain.everyHour') : t('plain.everyHours', { count: plain.every }),
      )
    case 'hourly':
      return begin(
        t('plain.hourly', {
          minutes: list(plain.at.map((minute) => t('plain.minute', { minute }))),
        }),
      )
    case 'days': {
      const { days } = plain
      const name = (format: Intl.DateTimeFormat) => (day: number) =>
        format.format(SUNDAY + day * DAY)
      const words =
        days.length === WEEK.length
          ? begin(t('plain.daily'))
          : days.join() === '1,2,3,4,5'
            ? begin(t('plain.weekdays'))
            : days.length === 1
              ? begin(t('plain.weeklyOn', { day: name(alone)(days[0]!) }))
              : t('plain.weekly', { days: list(days.map(name(listed))) })
      if (!withTime) return words
      const time = clock.format(new Date(2000, 0, 1, plain.hour, plain.minute))
      return t('plain.at', { schedule: words, time })
    }
    case 'custom':
      return begin(t('plain.custom'))
  }
}
