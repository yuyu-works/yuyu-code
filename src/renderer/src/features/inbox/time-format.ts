// Short, human-readable timestamps for Inbox rows, message headers, Later times, and Earlier entries.

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

type FormatKind = 'clock' | 'wk' | 'md' | 'ymd'

const FORMAT_OPTIONS: Record<FormatKind, Intl.DateTimeFormatOptions> = {
  clock: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' },
  wk: { weekday: 'short', timeZone: 'UTC' },
  md: { month: 'short', day: 'numeric', timeZone: 'UTC' },
  ymd: { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' },
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

/**
 * Formats local wall-clock parts through a timezone-free UTC formatter by shifting the timestamp
 * by the current local offset, so cached formatters stay accurate across runtime timezone changes.
 */
function formatLocalPart(date: Date, locale: string, kind: FormatKind): string {
  const key = `${kind}:${locale}`
  let dtf = formatterCache.get(key)
  if (!dtf) {
    if (formatterCache.size >= 64) formatterCache.clear()
    dtf = new Intl.DateTimeFormat(locale, FORMAT_OPTIONS[kind])
    formatterCache.set(key, dtf)
  }
  return dtf.format(date.getTime() - date.getTimezoneOffset() * 60_000)
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

export function formatInboxClock(at: number, locale: string): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  return formatLocalPart(new Date(at), locale, 'clock')
}

/**
 * Compact timestamp for Inbox / Overview list rows:
 * - Within 1 hour: `2 分钟` / `2 min`
 * - Earlier today: `03:00` (2-digit hour)
 * - Yesterday: `昨天` / `Yesterday`
 * - 2-6 days ago: short weekday (`周五` / `Fri`)
 * - Older: short month + day (with year if different)
 */
export function formatInboxTime(at: number, locale: string, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const isZh = locale.toLowerCase().startsWith('zh')
  const diffMs = now - at
  // Tolerate small future skew (e.g. brand-new live events arriving between 60s `useNow` ticks).
  if (diffMs > -5 * 60_000 && diffMs < HOUR_MS) {
    const mins = Math.max(1, Math.floor(Math.max(0, diffMs) / 60_000))
    return isZh ? `${mins} 分钟` : `${mins} min`
  }
  const date = new Date(at)
  const nowDate = new Date(now)
  const todayStart = startOfDay(nowDate)
  const dayStart = startOfDay(date)
  if (dayStart === todayStart) return formatLocalPart(date, locale, 'clock')
  const diffDays = Math.round((todayStart - dayStart) / DAY_MS)
  if (diffDays === 1) return isZh ? '昨天' : 'Yesterday'
  if (diffDays > 1 && diffDays < 7) {
    return formatLocalPart(date, locale, 'wk')
  }
  const sameYear = date.getFullYear() === nowDate.getFullYear()
  return formatLocalPart(date, locale, sameYear ? 'md' : 'ymd')
}

/**
 * Full timestamp shown above the reading pane H1:
 * - Within 1 hour: `2 分钟前` / `2 min ago`
 * - Earlier today: `今天 03:00` / `Today 03:00`
 * - Yesterday: `昨天 03:00` / `Yesterday 03:00`
 * - 2-6 days ago: `周五 03:00` / `Fri 03:00`
 * - Older: `Dec 20, 03:00` / `12月20日 03:00`
 */
export function formatInboxDetailTime(at: number, locale: string, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const isZh = locale.toLowerCase().startsWith('zh')
  const diffMs = now - at
  if (diffMs > -5 * 60_000 && diffMs < HOUR_MS) {
    const mins = Math.max(1, Math.floor(Math.max(0, diffMs) / 60_000))
    return isZh ? `${mins} 分钟前` : `${mins} min ago`
  }
  const date = new Date(at)
  const nowDate = new Date(now)
  const clock = formatLocalPart(date, locale, 'clock')
  const todayStart = startOfDay(nowDate)
  const dayStart = startOfDay(date)
  if (dayStart === todayStart) return isZh ? `今天 ${clock}` : `Today ${clock}`
  const diffDays = Math.round((todayStart - dayStart) / DAY_MS)
  if (diffDays === 1) return isZh ? `昨天 ${clock}` : `Yesterday ${clock}`
  if (diffDays > 1 && diffDays < 7) {
    const day = formatLocalPart(date, locale, 'wk')
    return `${day} ${clock}`
  }
  const sameYear = date.getFullYear() === nowDate.getFullYear()
  const md = formatLocalPart(date, locale, sameYear ? 'md' : 'ymd')
  return isZh ? `${md} ${clock}` : `${md}, ${clock}`
}

/** Day + clock timestamp for routine run rows (`03:00`, `昨天 03:00`, `周五 03:00`). */
export function formatRoutineRunTime(at: number, locale: string, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const date = new Date(at)
  const clock = formatLocalPart(date, locale, 'clock')
  const todayStart = startOfDay(new Date(now))
  const dayStart = startOfDay(date)
  if (dayStart === todayStart) return clock
  const diffDays = Math.round((todayStart - dayStart) / DAY_MS)
  const isZh = locale.toLowerCase().startsWith('zh')
  if (diffDays === 1) return isZh ? `昨天 ${clock}` : `Yesterday ${clock}`
  if (diffDays > 1 && diffDays < 7) {
    const day = formatLocalPart(date, locale, 'wk')
    return `${day} ${clock}`
  }
  const md = formatLocalPart(date, locale, 'md')
  return `${md} ${clock}`
}

/** Future target time for snoozed rows and undo notices: `20:00`, `Tomorrow 9:00`, `Mon 9:00`. */
export function formatLaterTime(at: number, locale: string, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const date = new Date(at)
  const clock = formatLocalPart(date, locale, 'clock')
  const todayStart = startOfDay(new Date(now))
  const dayStart = startOfDay(date)
  const diffDays = Math.round((dayStart - todayStart) / DAY_MS)
  const isZh = locale.toLowerCase().startsWith('zh')
  if (diffDays === 0) return clock
  if (diffDays === 1) return isZh ? `明天 ${clock}` : `Tomorrow ${clock}`
  if (diffDays > 1 && diffDays < 7) {
    const day = formatLocalPart(date, locale, 'wk')
    return `${day} ${clock}`
  }
  const md = formatLocalPart(date, locale, 'md')
  return `${md} ${clock}`
}

/** Compact timestamp for Earlier rows: `9:29` today, `Yesterday 21:10`, `Fri 18:04`, `Dec 20`. */
export function formatEarlierTime(at: number, locale: string, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const date = new Date(at)
  const todayStart = startOfDay(new Date(now))
  const dayStart = startOfDay(date)
  if (dayStart === todayStart) return formatLocalPart(date, locale, 'clock')
  const diffDays = Math.round((todayStart - dayStart) / DAY_MS)
  const isZh = locale.toLowerCase().startsWith('zh')
  if (diffDays === 1) {
    return `${isZh ? '昨天' : 'Yesterday'} ${formatLocalPart(date, locale, 'clock')}`
  }
  if (diffDays > 1 && diffDays < 7) {
    const day = formatLocalPart(date, locale, 'wk')
    return `${day} ${formatLocalPart(date, locale, 'clock')}`
  }
  return formatLocalPart(date, locale, 'md')
}

/** Human-friendly duration for the message header: `4 s`, `6 min`, `1 h 12 min`. */
export function formatInboxDuration(ms: number, locale: string): string {
  const isZh = locale.toLowerCase().startsWith('zh')
  const totalSeconds = Math.max(1, Math.round(ms / 1_000))
  if (totalSeconds < 60) {
    return isZh ? `${totalSeconds} 秒` : `${totalSeconds} s`
  }
  const totalMinutes = Math.round(totalSeconds / 60)
  if (totalMinutes < 60) {
    return isZh ? `${totalMinutes} 分钟` : `${totalMinutes} min`
  }
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  if (mins === 0) return isZh ? `${hours} 小时` : `${hours} h`
  return isZh ? `${hours} 小时 ${mins} 分钟` : `${hours} h ${mins} min`
}
