import { isDeepStrictEqual } from 'node:util'
import { revisedAt, type Routine, type RoutineView } from '@shared/routines'
import { withoutWait } from '@shared/routine-wait'
import { HostError } from '../errors'
import { tYuyu } from '../i18n'

// A one-time run advances the revision for clients, but does not invalidate a pending card.
const completedFrom = new WeakMap<Routine, number>()

export function completedOnce(routine: Routine, now: number): Routine {
  const next = { ...withoutWait(routine), enabled: false, updatedAt: revisedAt(routine, now) }
  completedFrom.set(next, routine.updatedAt)
  return next
}

export function matches(current: Routine, expected: Routine): boolean {
  return (
    current.id === expected.id &&
    current.createdAt === expected.createdAt &&
    (current.updatedAt === expected.updatedAt || completedFrom.get(current) === expected.updatedAt)
  )
}

export function assertConfirmed(current: Routine, expected?: Routine): void {
  if (expected && !matches(current, expected)) {
    throw new HostError('conflict', tYuyu('routineChangedSinceShown'))
  }
}

export function assertDeleteSessions(
  expected: RoutineView,
  shown: readonly string[] | undefined,
  current: readonly string[],
  live: string | null | undefined,
): void {
  if (
    expected.sessions !== current.length ||
    !isDeepStrictEqual(shown, current) ||
    (live && !current.includes(live))
  ) {
    throw new HostError('conflict', tYuyu('routineChangedSinceShown'))
  }
}
