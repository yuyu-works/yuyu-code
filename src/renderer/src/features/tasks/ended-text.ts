import { clockTime, daysBefore, monthDayTime } from '@renderer/lib/format'
import { i18n } from '@renderer/lib/i18n'

const JUST_NOW = 60_000

/** A moment of a workflow as its card, its page and its record say it: "just now", "Today 8:45". */
export function endedText(at: number, now = Date.now()): string {
  if (now - at < JUST_NOW) return i18n.t('common:time.justNow')
  return dayTime(at, now)
}

/** The clock time with its day: "Today 8:45", "Yesterday 13:52", "Dec 26, 8:45 PM". */
export function dayTime(at: number, now = Date.now()): string {
  const days = daysBefore(at, now)
  if (days > 1) return monthDayTime(at)
  return i18n.t(days === 1 ? 'tasks:return.yesterday' : 'tasks:return.today', {
    time: clockTime(at),
  })
}
