// When an agent's subscription renews or ends, and whether its vendor refused it as stopped. The
// rules are pure: the time, and how a time becomes a day, come from the caller.

import { localDay } from './remote/relay-report'

/**
 * Where a day comes from: `exact` is in the vendor's sign-in, `estimated` follows from the day the
 * subscription began, and `user` is the one the user set.
 */
export type SubscriptionSource = 'exact' | 'estimated' | 'user'

export interface SubscriptionDate {
  /** The day it renews or ends, `YYYY-MM-DD` where the agent runs. */
  day: string
  source: SubscriptionSource
  /** When the vendor last checked an exact day, or when the user set theirs. */
  checkedAt?: number
  /** The day the vendor last checked, set once that is too long ago to show the day without it. */
  asOf?: string
}

/**
 * The subscription of the account an agent is on. A day that has passed does not stop it: only a
 * request the vendor refused for it does.
 */
export interface AgentSubscription {
  /** Absent while nothing tells the day and the user set none. */
  date?: SubscriptionDate
  /** Whether it renews by itself on that day. */
  renews: boolean
  /** `renews` is what the user chose, not what `date.source` suggests. */
  renewsSet?: true
  /** The vendor refuses requests since the plan ended or a payment is due; `at` is when it began. */
  stopped?: { at: number }
  /** The agent's routines that are on and its Bots, which stop with it; absent until counted. */
  routines?: number
  bots?: number
}

/** What whoever starts work on the agent should know: it has stopped, or ends within a week. */
export type SubscriptionNotice = { stoppedAt: number } | { endsOn: string }

/** What the user says of it: null goes back to what is known without them. */
export interface SubscriptionChange {
  day?: string | null
  renews?: boolean | null
}

/** What is known of the days, each absent while unknown. */
export interface SubscriptionFacts {
  /** The end of the paid time in the vendor's sign-in, and when the vendor last checked it. */
  exact?: { until: number; checkedAt?: number }
  /** When the subscription began, for a vendor that tells no end. */
  began?: number
  /** The day the user set, and when. */
  user?: { day: string; at: number }
}

const DAY_MS = 24 * 60 * 60 * 1000
/** After this long without a check, an exact day says when the vendor last checked it. */
const STALE_AFTER_MS = 14 * DAY_MS
/** How many days ahead an end is near. */
const NEAR_DAYS = 7

type Parts = [year: number, month: number, day: number]

const partsOf = (day: string): Parts => day.split('-').map(Number) as Parts

const utc = (day: string): number => {
  const [year, month, date] = partsOf(day)
  return Date.UTC(year, month - 1, date)
}

/** Whether `value` is a day of the calendar written `YYYY-MM-DD`. */
export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const at = utc(value)
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value
}

/** The same day `months` later, or the last one of a month that is shorter. */
function monthsLater(day: string, months: number): string {
  const [year, month, date] = partsOf(day)
  const last = new Date(Date.UTC(year, month + months, 0)).getUTCDate()
  const at = Date.UTC(year, month - 1 + months, Math.min(date, last))
  return new Date(at).toISOString().slice(0, 10)
}

/**
 * The next monthly renewal from `today` on, of a subscription that began on `began`. Counted from
 * that day each time: from one renewal to the next, the 31st would stay the 28th after a February.
 */
export function nextRenewal(began: string, today: string): string {
  const [year, month] = partsOf(began)
  const [thisYear, thisMonth] = partsOf(today)
  const months = Math.max(1, (thisYear - year) * 12 + thisMonth - month)
  const day = monthsLater(began, months)
  return day >= today ? day : monthsLater(began, months + 1)
}

/** The day to show on the computer that knows `facts`. */
export function subscriptionDate(
  facts: SubscriptionFacts,
  now: number,
  dayOf: (at: number) => string = localDay,
): SubscriptionDate | undefined {
  const { exact, user, began } = facts
  // The user corrects what is known until then, so a later check by the vendor counts again.
  if (user && !(exact?.checkedAt !== undefined && exact.checkedAt > user.at)) {
    return { day: user.day, source: 'user', checkedAt: user.at }
  }
  if (exact) {
    const { until, checkedAt } = exact
    return {
      day: dayOf(until),
      source: 'exact',
      ...(checkedAt === undefined ? {} : { checkedAt }),
      ...(checkedAt !== undefined && now - checkedAt > STALE_AFTER_MS
        ? { asOf: dayOf(checkedAt) }
        : {}),
    }
  }
  if (began === undefined) return undefined
  return { day: nextRenewal(dayOf(began), dayOf(now)), source: 'estimated' }
}

/** Whether it renews by itself: what the user chose, else only an estimated day is a renewal. */
export function renewsByItself(date: SubscriptionDate | undefined, chosen?: boolean): boolean {
  return chosen ?? date?.source === 'estimated'
}

const RANK: Record<SubscriptionSource, number> = { exact: 0, user: 1, estimated: 2 }

/**
 * The day and renewal of one account that several computers are on: an exact day before one the
 * user set, before an estimate, and of two alike the one checked last. What the user chose for the
 * renewal holds on whichever computer they chose it.
 */
export function acrossComputers(
  known: readonly AgentSubscription[],
): Pick<AgentSubscription, 'date' | 'renews'> | undefined {
  const [best] = [...known].sort((a, b) => {
    if (!a.date || !b.date) return Number(!a.date) - Number(!b.date)
    return (
      RANK[a.date.source] - RANK[b.date.source] || (b.date.checkedAt ?? 0) - (a.date.checkedAt ?? 0)
    )
  })
  if (!best) return undefined
  const chosen = best.renewsSet ? best : known.find((item) => item.renewsSet)
  return { ...(best.date ? { date: best.date } : {}), renews: (chosen ?? best).renews }
}

/** Whether it ends within a week without renewing. A day already past says nothing by itself. */
export function endsSoon(subscription: AgentSubscription, today: string): boolean {
  const { date, renews, stopped } = subscription
  if (!date || renews || stopped) return false
  const left = (utc(date.day) - utc(today)) / DAY_MS
  return left >= 0 && left <= NEAR_DAYS
}
