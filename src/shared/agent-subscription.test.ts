import { describe, expect, it } from 'vitest'
import {
  acrossComputers,
  endsSoon,
  isCalendarDay,
  nextRenewal,
  renewsByItself,
  subscriptionDate,
  type AgentSubscription,
  type SubscriptionDate,
} from './agent-subscription'

const at = (time: string): number => Date.parse(time)
const NOW = at('2026-12-26T10:00:00+08:00')
/** The day of a time on a computer eight hours ahead of UTC, whatever zone the test runs in. */
const dayOf = (ms: number): string => new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)

describe('subscriptionDate', () => {
  it("takes the vendor's own day as it is, in the computer's time zone", () => {
    const until = at('2027-01-17T20:00:00Z')
    const checkedAt = at('2026-12-26T01:52:00+08:00')
    expect(subscriptionDate({ exact: { until, checkedAt } }, NOW, dayOf)).toEqual({
      day: '2027-01-18',
      source: 'exact',
      checkedAt,
    })
    // When it was checked is unknown, which is not the same as just now or long ago.
    expect(subscriptionDate({ exact: { until } }, NOW, dayOf)).toEqual({
      day: '2027-01-18',
      source: 'exact',
    })
  })

  it('says as of which day once the last check is over 14 days ago', () => {
    const until = at('2027-01-18T00:00:00+08:00')
    const checked = (time: string) =>
      subscriptionDate({ exact: { until, checkedAt: at(time) } }, NOW, dayOf)?.asOf
    expect(checked('2026-12-12T10:00:00+08:00')).toBeUndefined()
    expect(checked('2026-12-12T09:59:59+08:00')).toBe('2026-12-12')
  })

  it('keeps an exact day that has passed', () => {
    const until = at('2026-12-01T00:00:00+08:00')
    expect(subscriptionDate({ exact: { until } }, NOW, dayOf)?.day).toBe('2026-12-01')
  })

  it('estimates the next monthly renewal, and moves on once one has passed', () => {
    const began = at('2026-08-09T09:30:00+08:00')
    const on = (time: string) => subscriptionDate({ began }, at(time), dayOf)
    expect(on('2026-12-26T10:00:00+08:00')).toEqual({ day: '2027-01-09', source: 'estimated' })
    expect(on('2027-01-09T23:59:00+08:00')?.day).toBe('2027-01-09')
    expect(on('2027-01-10T00:00:00+08:00')?.day).toBe('2027-02-09')
  })

  it("shows the user's day for any vendor until the vendor checks its own again", () => {
    const user = { day: '2027-02-03', at: NOW }
    const shown = { day: '2027-02-03', source: 'user', checkedAt: NOW }
    const until = at('2027-01-18T00:00:00+08:00')
    expect(subscriptionDate({ user }, NOW, dayOf)).toEqual(shown)
    expect(subscriptionDate({ user, began: NOW }, NOW, dayOf)).toEqual(shown)
    expect(subscriptionDate({ user, exact: { until } }, NOW, dayOf)).toEqual(shown)
    expect(subscriptionDate({ user, exact: { until, checkedAt: NOW - 1 } }, NOW, dayOf)).toEqual(
      shown,
    )
    expect(
      subscriptionDate({ user, exact: { until, checkedAt: NOW + 1 } }, NOW, dayOf),
    ).toMatchObject({ day: '2027-01-18', source: 'exact' })
  })

  it('has no day while nothing tells one', () => {
    expect(subscriptionDate({}, NOW, dayOf)).toBeUndefined()
  })
})

describe('nextRenewal', () => {
  it('counts from the day it began, through short months and leap years', () => {
    const from31st = (today: string) => nextRenewal('2026-12-31', today)
    expect(from31st('2027-01-15')).toBe('2027-01-31')
    expect(from31st('2027-02-01')).toBe('2027-02-28')
    // The 31st again, not the 28th the month before gave.
    expect(from31st('2027-03-01')).toBe('2027-03-31')
    expect(from31st('2027-04-01')).toBe('2027-04-30')
    expect(from31st('2028-02-01')).toBe('2028-02-29')
    expect(from31st('2028-03-01')).toBe('2028-03-31')
    expect(nextRenewal('2028-02-29', '2029-02-01')).toBe('2029-02-28')
    expect(nextRenewal('2028-02-29', '2029-03-01')).toBe('2029-03-29')
  })

  it('is a month after the first day, never that day itself', () => {
    expect(nextRenewal('2026-12-26', '2026-12-26')).toBe('2027-01-26')
    expect(nextRenewal('2026-12-27', '2026-12-26')).toBe('2027-01-27')
  })
})

describe('isCalendarDay', () => {
  it('takes only days that exist, past ones too', () => {
    for (const day of ['2020-01-01', '2028-02-29', '2027-12-31']) {
      expect(isCalendarDay(day), day).toBe(true)
    }
    for (const day of [
      '2027-02-29',
      '2027-13-01',
      '2027-00-10',
      '2027-1-9',
      '2027-01-09T00:00:00Z',
      ' 2027-01-09',
      '0050-01-01',
      '',
      20270109,
      null,
    ]) {
      expect(isCalendarDay(day), String(day)).toBe(false)
    }
  })
})

describe('renewsByItself', () => {
  it('takes an estimate for a renewal and the others for an end, unless the user says so', () => {
    const date = (source: SubscriptionDate['source']) => ({ day: '2027-01-09', source })
    expect(renewsByItself(date('estimated'))).toBe(true)
    expect(renewsByItself(date('exact'))).toBe(false)
    expect(renewsByItself(date('user'))).toBe(false)
    expect(renewsByItself(undefined)).toBe(false)
    expect(renewsByItself(date('estimated'), false)).toBe(false)
    expect(renewsByItself(date('exact'), true)).toBe(true)
  })
})

describe('acrossComputers', () => {
  const known = (
    source: SubscriptionDate['source'],
    day: string,
    more: { checkedAt?: number; renews?: boolean } = {},
  ): AgentSubscription => ({
    date: {
      day,
      source,
      ...(more.checkedAt === undefined ? {} : { checkedAt: more.checkedAt }),
    },
    renews: more.renews ?? source === 'estimated',
    ...(more.renews === undefined ? {} : { renewsSet: true }),
  })

  it("prefers the vendor's day, then the user's, then an estimate", () => {
    const exact = known('exact', '2027-01-18', { checkedAt: NOW - 1000 })
    const user = known('user', '2027-01-20', { checkedAt: NOW })
    const estimated = known('estimated', '2027-01-09')
    const dayless: AgentSubscription = { renews: false }
    for (const all of [
      [exact, user, estimated, dayless],
      [dayless, estimated, user, exact],
    ]) {
      expect(acrossComputers(all)).toEqual({ date: exact.date, renews: false })
      const without = all.filter((item) => item !== exact)
      expect(acrossComputers(without)).toEqual({ date: user.date, renews: false })
      const guesses = without.filter((item) => item !== user)
      expect(acrossComputers(guesses)).toEqual({ date: estimated.date, renews: true })
    }
    expect(acrossComputers([dayless])).toEqual({ renews: false })
    expect(acrossComputers([])).toBeUndefined()
  })

  it('takes the one checked last of two alike', () => {
    const old = known('exact', '2027-01-18', { checkedAt: NOW - 1000 })
    const renewed = known('exact', '2027-02-18', { checkedAt: NOW })
    const unchecked = known('exact', '2026-11-18')
    expect(acrossComputers([unchecked, old, renewed])?.date?.day).toBe('2027-02-18')
    expect(acrossComputers([renewed, old, unchecked])?.date?.day).toBe('2027-02-18')
  })

  it('keeps what the user chose for the renewal, wherever they chose it', () => {
    const exact = known('exact', '2027-01-18')
    const told = known('estimated', '2027-01-09', { renews: true })
    expect(acrossComputers([exact, told])).toEqual({ date: exact.date, renews: true })
    const toldHere = known('exact', '2027-01-18', { renews: false })
    expect(acrossComputers([told, toldHere])?.renews).toBe(false)
  })
})

describe('endsSoon', () => {
  const ends = (day: string, more: Partial<AgentSubscription> = {}): boolean =>
    endsSoon({ date: { day, source: 'exact' }, renews: false, ...more }, '2026-12-26')

  it('is from seven days before to the day itself', () => {
    expect(ends('2027-01-03')).toBe(false)
    expect(ends('2027-01-02')).toBe(true)
    expect(ends('2026-12-26')).toBe(true)
    // The day passed and nothing was refused: it may have renewed since.
    expect(ends('2026-12-25')).toBe(false)
  })

  it('is not said of one that renews, has stopped or has no day', () => {
    expect(ends('2026-12-28', { renews: true })).toBe(false)
    expect(ends('2026-12-28', { stopped: { at: NOW } })).toBe(false)
    expect(endsSoon({ renews: false }, '2026-12-26')).toBe(false)
  })
})
