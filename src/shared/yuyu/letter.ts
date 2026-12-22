// The letter New session's pet brings at a year's end: a few words, with credit from YUYU.API that
// only requests from Yuyu Code spend. YUYU.API alone says whether there is a letter, what it holds
// and how long it stays; this app has no date, amount or limit of its own. The host asks with the
// key its user stored, and tells clients what it learned and never the key. Those who have no key
// there yet hear of it from the signed list of providers.

const LETTER_ID = /^letter-(\d{4})$/

/** The year a letter is about, or null for one this version does not know how to draw. */
export function letterYear(id: unknown): number | null {
  const year = typeof id === 'string' ? LETTER_ID.exec(id)?.[1] : undefined
  return year ? Number(year) : null
}

/** `available` may be taken, `claimed` was, and of `soldOut` only the words are left. */
export type LetterStatus = 'available' | 'claimed' | 'soldOut'

export interface Letter {
  id: string
  status: LetterStatus
  /** The credit it holds, as a decimal such as "12.50" in `currency`. */
  amount: string
  currency: string
  /** How long the credit lasts from when it is taken. */
  validHours: number
  /** When the letter goes, in epoch milliseconds. */
  endsAt: number
  /** When the credit taken with it lapses; null until then. */
  expiresAt: number | null
}

/** A letter as the signed list of providers tells of it, there from `startsAt` until `endsAt`. */
export interface ListedLetter extends Omit<Letter, 'status' | 'expiresAt'> {
  startsAt: number
}

/** Credit a letter left with an account, until it is spent or lapses. */
export interface LetterCredit {
  remaining: string
  currency: string
  expiresAt: number
}

export interface LetterState {
  /** Null when there is none and as long as nobody could say. */
  letter: Letter | null
  /** Whether a provider here can take it; otherwise its user connects YUYU.API first. */
  connected: boolean
  /** Its user read it, so one that is taken or sold out waits in the pet's menu. */
  read: boolean
  /** Its user asked for it not to show. */
  hidden: boolean
  /** What is left to spend, by the provider that spends it. */
  credits: Readonly<Record<string, LetterCredit>>
}

/**
 * How taking a letter went. `unavailable`: not for this key, as a team's. `limited`: YUYU.API holds
 * it back for now. `signIn`: no provider's key is good for it. `busy`: asked too often. `offline`:
 * nobody answered, and it may be tried again.
 */
export type LetterOutcome =
  'claimed' | 'soldOut' | 'ended' | 'unavailable' | 'limited' | 'signIn' | 'busy' | 'offline'

export interface LetterClaim {
  outcome: LetterOutcome
  state: LetterState
}

export const LETTER_MARKS = ['read', 'hidden', 'shown'] as const
export type LetterMark = (typeof LETTER_MARKS)[number]

/** A year of its user's own turns on this computer, counted there and sent nowhere. */
export interface LetterYear {
  sessions: number
  turns: number
  /** The latest a turn ended, in minutes since midnight; a night belongs to the day before it. */
  latest: number
}
