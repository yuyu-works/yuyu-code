import { describe, expect, it } from 'vitest'
import { PETS } from '@shared/settings'
import { dayOf, holidayOn, LAST_LUNAR_YEAR, nextTurn, petOn } from './days'

const day = (date: string, shift = 0) => {
  const [year, month, at] = date.split('-').map(Number) as [number, number, number]
  return dayOf(new Date(year, month - 1, at + shift, 12))
}
const chinese = (date: string, shift = 0) => holidayOn(day(date, shift), true)
const others = (date: string, shift = 0) => holidayOn(day(date, shift), false)

describe('The holidays the pet dresses up for', () => {
  const LUNAR = [
    ['eve', 'spring', 1, ['2027-2-5', '2028-1-25', '2029-2-12', '2030-2-2', '2031-1-22']],
    ['spring', 'spring', 6, ['2027-2-6', '2028-1-26', '2029-2-13', '2030-2-3', '2031-1-23']],
    ['lantern', 'lantern', 1, ['2027-2-20', '2028-2-9', '2029-2-27', '2030-2-17', '2031-2-6']],
    ['dragon', 'dragon', 1, ['2027-6-9', '2028-5-28', '2029-6-16', '2030-6-5', '2031-6-24']],
    ['qixi', 'qixi', 1, ['2027-8-8', '2028-8-26', '2029-8-16', '2030-8-5', '2031-8-24']],
    ['moon', 'moon', 1, ['2027-9-15', '2028-10-3', '2029-9-22', '2030-9-12']],
  ] as const
  /** Which days around it dress up as well. */
  const AROUND = new Set(['dragon', 'moon'])

  it.each(LUNAR)('keeps %s on its lunar date in Chinese', (greeting, wear, days, dates) => {
    for (const date of dates) {
      const its = { wear, greeting }
      for (let n = 0; n < days; n += 1) expect(chinese(date, n)).toEqual(its)
      expect(others(date)).toBeNull()
      // The days around Mid-Autumn 2028 are National Day's, and the eve leads into the festival.
      if (date === '2028-10-3') continue
      const before = greeting === 'spring' ? { wear, greeting: 'eve' } : null
      expect(chinese(date, -1)).toEqual(AROUND.has(greeting) ? its : before)
      const after = greeting === 'eve' ? { wear, greeting: 'spring' } : null
      expect(chinese(date, days)).toEqual(AROUND.has(greeting) ? its : after)
      if (!AROUND.has(greeting)) continue
      expect(chinese(date, -2)).toBeNull()
      expect(chinese(date, days + 1)).toBeNull()
    }
  })

  it.each([
    ['national', true, '10-1', 0, 6],
    ['valentine', false, '2-14', 0, 0],
    ['halloween', false, '10-31', -2, 0],
    ['xmas', false, '12-25', -1, 1],
  ] as const)('keeps %s on the same date every year', (id, inChinese, date, from, to) => {
    for (const year of [2026, 2027, 2040]) {
      const on = (shift: number, zh = inChinese) => holidayOn(day(`${year}-${date}`, shift), zh)
      for (let n = from; n <= to; n += 1) expect(on(n)).toEqual({ wear: id, greeting: id })
      expect(on(from - 1)).toBeNull()
      expect(on(to + 1)).toBeNull()
      expect(on(0, !inChinese)).toBeNull()
    }
  })

  it('keeps New Year in every language, across the turn of the year', () => {
    const newyear = { wear: 'newyear', greeting: 'newyear' }
    for (const on of [chinese, others]) {
      expect(on('2026-12-30')).toBeNull()
      expect(on('2026-12-31')).toEqual(newyear)
      expect(on('2027-1-1')).toEqual(newyear)
      expect(on('2027-1-2')).toEqual(newyear)
      expect(on('2027-1-3')).toBeNull()
    }
  })

  it('puts Mid-Autumn before the National Day holiday it falls in', () => {
    const national = { wear: 'national', greeting: 'national' }
    expect(chinese('2028-10-2')).toEqual(national)
    expect(chinese('2028-10-3')).toEqual({ wear: 'moon', greeting: 'moon' })
    expect(chinese('2028-10-4')).toEqual(national)
  })

  it('greets both when Mid-Autumn is National Day itself', () => {
    expect(chinese('2031-9-29')).toBeNull()
    expect(chinese('2031-9-30')).toEqual({ wear: 'moon', greeting: 'moon' })
    expect(chinese('2031-10-1')).toEqual({ wear: 'moon', greeting: 'moonNational' })
    expect(chinese('2031-10-2')).toEqual({ wear: 'national', greeting: 'national' })
  })

  it('goes on with the solar ones after the lunar table ends', () => {
    expect(chinese(`${LAST_LUNAR_YEAR + 1}-10-1`)?.wear).toBe('national')
    for (let n = 3; n < 250; n += 1) expect(chinese(`${LAST_LUNAR_YEAR + 1}-1-1`, n)).toBeNull()
  })

  it('has the lunar dates of the years ahead', () => {
    // Red from a year before the table's last one: add the years after it to LUNAR in days.ts, from
    // the table its comment names. The second of two months with the same number is a leap month.
    expect(new Date().getFullYear()).toBeLessThan(LAST_LUNAR_YEAR - 1)
  })
})

describe('A different pet each day', () => {
  it('stays the same all day and takes turns in order', () => {
    expect(dayOf(new Date(2027, 0, 1, 0, 0, 1))).toBe(dayOf(new Date(2027, 0, 1, 23, 59, 59)))
    for (const start of ['2027-1-1', '2027-1-9', '2034-12-25']) {
      const turns = PETS.map((_, n) => petOn('daily', day(start, n)))
      expect(new Set(turns).size).toBe(PETS.length)
      expect(petOn('daily', day(start, PETS.length))).toBe(turns[0])
    }
    expect(PETS.map((_, n) => petOn('daily', day('2027-1-1', n)))).toEqual(PETS)
  })

  it('counts back before 2027, across the turn of the year', () => {
    expect(petOn('daily', day('2026-12-31'))).toBe('pearl')
    expect(petOn('daily', day('2026-12-24'))).toBe('yu')
    expect(petOn('daily', day('2026-12-23'))).toBe('pearl')
    expect(petOn('daily', day('2028-1-1'))).toBe(PETS[365 % PETS.length])
  })
})

describe('The next pet', () => {
  it('goes round in order, the first after the last', () => {
    let choice = nextTurn('yu', 0).choice
    const seen = [choice]
    while (choice !== 'yu' && seen.length < 20) {
      choice = nextTurn(choice, 0).choice
      seen.push(choice)
    }
    expect(seen).toEqual([...PETS.slice(1), 'yu'])
  })

  it('leaves the setting be while the pet changes daily, and only changes today', () => {
    const today = day('2027-1-1')
    let turn = { choice: 'daily' as const as 'daily' | (typeof PETS)[number], skipped: 0 }
    for (const pet of ['axo', 'seal', 'bird'] as const) {
      turn = nextTurn(turn.choice, turn.skipped)
      expect(turn.choice).toBe('daily')
      expect(petOn(turn.choice, today, turn.skipped)).toBe(pet)
    }
    expect(petOn(turn.choice, today + 1)).toBe('axo')
  })
})
