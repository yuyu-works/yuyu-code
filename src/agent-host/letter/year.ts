// The year in the letter: its user's own turns on this computer, from the usage record kept here.

import type { LetterYear } from '@shared/yuyu/letter'
import type { OwnTurn } from '../usage/protocol'

/** Too little to look back on is not shown. */
const MIN_DAYS = 7
const MIN_SESSIONS = 10
const DAY_MINUTES = 24 * 60
/** Before this time a night still belongs to the day before it. */
const NIGHT_ENDS = 5 * 60

export const yearStart = (year: number): number => new Date(year, 0, 1).getTime()

/** Looks back on the turns of the sessions `theirs` says the user ran, in local time. */
export function lookBack(
  turns: readonly OwnTurn[],
  theirs: (sessionId: string) => boolean,
): LetterYear | null {
  const sessions = new Set<string>()
  const days = new Set<string>()
  let count = 0
  let latest = 0
  for (const { sessionId, at } of turns) {
    if (!theirs(sessionId)) continue
    const time = new Date(at)
    sessions.add(sessionId)
    days.add(time.toDateString())
    count++
    const minutes = time.getHours() * 60 + time.getMinutes()
    latest = Math.max(latest, (minutes - NIGHT_ENDS + DAY_MINUTES) % DAY_MINUTES)
  }
  if (days.size < MIN_DAYS || sessions.size < MIN_SESSIONS) return null
  return { sessions: sessions.size, turns: count, latest: (latest + NIGHT_ENDS) % DAY_MINUTES }
}
