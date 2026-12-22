// What a day means to the pet: whose turn it is when it changes daily, and which holiday it dresses
// up for. A day is one of the computer's own calendar, so every window and computer agrees on it.
import { PETS, type Pet, type PetChoice } from '@shared/settings'

const DAY_MS = 86_400_000

/** The day a moment falls on where the computer is, counted from 1970-01-01. */
export const dayOf = (at: Date): number =>
  Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / DAY_MS

const dayIn = (year: number, [month, day]: MonthDay): number =>
  Date.UTC(year, month - 1, day) / DAY_MS

/** The first of 2027 is the first pet's day. */
const FIRST_DAY = dayIn(2027, [1, 1])

/** The pet a choice means on a day. `skipped` is how many turns the menu took that day. */
export function petOn(choice: PetChoice, day: number, skipped = 0): Pet {
  if (choice !== 'daily') return choice
  const turn = (day - FIRST_DAY + skipped) % PETS.length
  return PETS[(turn + PETS.length) % PETS.length]!
}

/**
 * What "Next pet" makes of a choice. The first pet follows the last. A daily one stays daily: it
 * takes one more turn that day, and the next day goes on as ever.
 */
export function nextTurn(
  choice: PetChoice,
  skipped: number,
): { choice: PetChoice; skipped: number } {
  if (choice === 'daily') return { choice, skipped: skipped + 1 }
  return { choice: PETS[(PETS.indexOf(choice) + 1) % PETS.length]!, skipped }
}

export type PetWear =
  | 'newyear'
  | 'spring'
  | 'lantern'
  | 'dragon'
  | 'qixi'
  | 'moon'
  | 'national'
  | 'valentine'
  | 'halloween'
  | 'xmas'

type MonthDay = readonly [month: number, day: number]
type LunarDay = 'eve' | 'spring' | 'lantern' | 'dragon' | 'qixi' | 'moon'
type HolidayId = PetWear | 'eve'

/** What a day dresses the pet in, and the greeting that goes with it. */
export interface PetHoliday {
  wear: PetWear
  greeting: HolidayId | 'moonNational'
}

/**
 * The lunar holidays, from the Hong Kong Observatory's Gregorian-Lunar Calendar Conversion Table
 * (https://www.hko.gov.hk/en/gts/time/conversion.htm). A table rather than `Intl`, whose Chinese
 * calendar puts the Lunar New Years of 2027 and 2030 a day off: their new moons fall minutes from
 * midnight in Beijing. A year that is not here has no lunar holidays.
 */
const LUNAR: Readonly<Record<number, Readonly<Record<LunarDay, MonthDay>>>> = {
  2027: {
    eve: [2, 5],
    spring: [2, 6],
    lantern: [2, 20],
    dragon: [6, 9],
    qixi: [8, 8],
    moon: [9, 15],
  },
  2028: {
    eve: [1, 25],
    spring: [1, 26],
    lantern: [2, 9],
    dragon: [5, 28],
    qixi: [8, 26],
    moon: [10, 3],
  },
  2029: {
    eve: [2, 12],
    spring: [2, 13],
    lantern: [2, 27],
    dragon: [6, 16],
    qixi: [8, 16],
    moon: [9, 22],
  },
  2030: {
    eve: [2, 2],
    spring: [2, 3],
    lantern: [2, 17],
    dragon: [6, 5],
    qixi: [8, 5],
    moon: [9, 12],
  },
  2031: {
    eve: [1, 22],
    spring: [1, 23],
    lantern: [2, 6],
    dragon: [6, 24],
    qixi: [8, 24],
    moon: [10, 1],
  },
}
export const LAST_LUNAR_YEAR = Math.max(...Object.keys(LUNAR).map(Number))

interface Holiday {
  id: HolidayId
  wear: PetWear
  /** Its first day: the same date every year, or one of the lunar table's. */
  starts: MonthDay | LunarDay
  /** How long it lasts, and the days before and after it that dress up too. */
  days?: number
  before?: number
  after?: number
  /** Kept when the interface is in Chinese, in any other language, or in all of them. */
  kept: 'chinese' | 'others' | 'all'
}

const HOLIDAYS: readonly Holiday[] = [
  { id: 'newyear', wear: 'newyear', starts: [1, 1], before: 1, after: 1, kept: 'all' },
  { id: 'eve', wear: 'spring', starts: 'eve', kept: 'chinese' },
  { id: 'spring', wear: 'spring', starts: 'spring', days: 6, kept: 'chinese' },
  { id: 'lantern', wear: 'lantern', starts: 'lantern', kept: 'chinese' },
  { id: 'dragon', wear: 'dragon', starts: 'dragon', before: 1, after: 1, kept: 'chinese' },
  { id: 'qixi', wear: 'qixi', starts: 'qixi', kept: 'chinese' },
  { id: 'moon', wear: 'moon', starts: 'moon', before: 1, after: 1, kept: 'chinese' },
  { id: 'national', wear: 'national', starts: [10, 1], days: 7, kept: 'chinese' },
  { id: 'valentine', wear: 'valentine', starts: [2, 14], kept: 'others' },
  { id: 'halloween', wear: 'halloween', starts: [10, 31], before: 2, kept: 'others' },
  { id: 'xmas', wear: 'xmas', starts: [12, 25], before: 1, after: 1, kept: 'others' },
]

/**
 * The holiday of a day, in an interface in Chinese or not. A holiday itself goes before the days
 * around another one, and of two on the same day the lunar one goes first.
 */
export function holidayOn(day: number, chinese: boolean): PetHoliday | null {
  const thisYear = new Date(day * DAY_MS).getUTCFullYear()
  let best: { holiday: Holiday; rank: number } | null = null
  let nationalDay = false
  for (const holiday of HOLIDAYS) {
    if (holiday.kept !== 'all' && (holiday.kept === 'chinese') !== chinese) continue
    const { id, starts, days = 1, before = 0, after = 0 } = holiday
    const lunar = typeof starts === 'string'
    // The days around New Year belong to the year before or after.
    for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
      const date = lunar ? LUNAR[year]?.[starts] : starts
      if (!date) continue
      const first = dayIn(year, date)
      const last = first + days - 1
      if (day < first - before || day > last + after) continue
      if (id === 'national' && day === first) nationalDay = true
      const rank = (day >= first && day <= last ? 2 : 0) + (lunar ? 1 : 0)
      if (!best || rank > best.rank) best = { holiday, rank }
    }
  }
  if (!best) return null
  const { id, wear } = best.holiday
  return { wear, greeting: id === 'moon' && nationalDay ? 'moonNational' : id }
}
