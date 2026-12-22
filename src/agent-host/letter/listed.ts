// The letter as the signed list of providers tells of it, for those who have no key yet to ask
// YUYU.API with. Every app fetches that list anyway, so the letter costs no request of its own.
// tools/yuyu/providers-list.mjs checks a letter with this file on Node.js alone: import nothing
// here that needs a package.

import { letterYear, type Letter, type ListedLetter } from '@shared/yuyu/letter'

const MAX_HOURS = 24 * 366
const AMOUNT = /^\d{1,7}(?:\.\d{1,2})?$/
const CURRENCY = /^[A-Z]{3}$/
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/

export type Fields = Record<string, unknown>

export function fieldsOf(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null
}

export function readAmount(value: unknown): string | null {
  return typeof value === 'string' && AMOUNT.test(value) ? value : null
}

/** What a letter holds, which the interface and the list write the same way. */
export function readContents(
  o: Fields,
): Pick<Letter, 'id' | 'amount' | 'currency' | 'validHours'> | null {
  const { id, currency, validHours } = o
  const amount = readAmount(o.amount)
  if (
    typeof id !== 'string' ||
    letterYear(id) === null ||
    amount === null ||
    typeof currency !== 'string' ||
    !CURRENCY.test(currency) ||
    !Number.isInteger(validHours) ||
    (validHours as number) < 1 ||
    (validHours as number) > MAX_HOURS
  ) {
    return null
  }
  return { id, amount, currency, validHours: validHours as number }
}

function readUtc(value: unknown): number | null {
  if (typeof value !== 'string' || !UTC.test(value)) return null
  const at = Date.parse(value)
  // Date.parse takes February 30 for March 2.
  const exists = Number.isFinite(at) && new Date(at).toISOString().startsWith(value.slice(0, 19))
  return exists ? at : null
}

/** A letter that is whole and has a time to be there; null for anything else. */
export function readListedLetter(value: unknown): ListedLetter | null {
  const o = fieldsOf(value)
  const contents = o && readContents(o)
  if (!contents) return null
  const startsAt = readUtc(o.startsAt)
  const endsAt = readUtc(o.endsAt)
  if (startsAt === null || endsAt === null || endsAt <= startsAt) return null
  return { ...contents, startsAt, endsAt }
}
