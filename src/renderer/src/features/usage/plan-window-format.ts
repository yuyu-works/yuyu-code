import type { TFunction } from 'i18next'
import type { QuotaWindowGroup } from '@shared/plan-quota'
import { countdown, planReset, planResetShort } from '@renderer/features/sidebar/plan-usage'
import { clockTime, monthDay, monthDayTime, planAmount } from '@renderer/lib/format'
import type { QuotaWindowItem } from './use-plan-quota'

const HOUR = 60 * 60_000
/** A time ahead in one or two units, rounded to the hour past one: "37m", "2h", "4d 12h". */
function roughly(ms: number): string {
  return (ms < HOUR ? countdown(ms) : countdown(Math.round(ms / HOUR) * HOUR)) ?? ''
}

function sameLocalDay(a: number, b: number): boolean {
  const da = new Date(a)
  const db = new Date(b)
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  )
}

/** A moment as its time today, else with its day. */
export const momentText = (at: number, now: number): string =>
  sameLocalDay(at, now) ? clockTime(at) : monthDayTime(at)

/** Exact reset timestamp with weekday in the active locale. */
export function resetWithWeekday(at: number, locale: string): string {
  if (locale.startsWith('zh')) {
    const wd = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(at)
    return `${monthDay(at)}（${wd}）${clockTime(at)}`
  }
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(at)
}

export function formatUnit(unit: string, t: TFunction<'usage'>): string {
  if (unit === 'credits') return t('limits.units.credits')
  if (unit === 'requests') return t('limits.units.premiumRequests')
  return unit
}

export function groupHeadingText(
  group: QuotaWindowGroup<QuotaWindowItem>,
  t: TFunction<'usage'>,
): string {
  if (group.kind === 'overage') return t('limits.extraUsage')
  if (group.kind === 'all') return t('quota.allModels')
  return group.name ?? t('quota.allModels')
}

export function formatRowStatus(
  item: QuotaWindowItem,
  now: number,
  t: TFunction<'usage'>,
): { text: string; tone: '' | 'idle' | 'warn' | 'bad' } {
  const { status } = item.analysis
  switch (status.kind) {
    case 'idle':
      return { text: t('limits.notStarted'), tone: 'idle' }
    case 'covered':
      return {
        text:
          status.coveredBy === 'resourcePack'
            ? t('quota.usingResourcePack')
            : status.coveredBy === 'credits'
              ? t('quota.usingCredits')
              : t('quota.usingExtraUsage'),
        tone: status.tone === 'neutral' ? '' : 'warn',
      }
    case 'amount': {
      const amt = item.ring.limit.amount!
      return {
        text: planAmount(amt.used, amt.total, amt.unit, formatUnit(amt.unit, t)),
        tone: status.tone === 'bad' ? 'bad' : '',
      }
    }
    case 'recover': {
      if (status.resetsAt !== null) {
        const time = planResetShort(status.resetsAt, now)
        if (time) return { text: t('limits.recoverIn', { time }), tone: 'bad' }
      }
      return { text: t('limits.reached'), tone: 'bad' }
    }
    case 'paceOut': {
      const time = roughly(status.outAt - now)
      return {
        text: time
          ? t('limits.outIn', { time })
          : (planReset(item.ring.limit.resetsAt!, now) ?? ''),
        tone: status.tone,
      }
    }
    case 'reset':
      return { text: planReset(status.resetsAt, now) ?? '', tone: '' }
    default:
      return { text: '', tone: '' }
  }
}
