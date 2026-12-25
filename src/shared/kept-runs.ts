// Sync serialization and merge rules for how many runs a routine keeps.
// Older versions refuse values outside `KeptRunSessions`, so "all" is carried alongside 200.

import {
  keepsFewerRuns,
  keptRunFields,
  keptRunsOf,
  type KeptRunFields,
  type KeptRuns,
  type KeptRunSessions,
  type Routine,
} from './routines'

/** The number stored and synced beside the mark for all. */
const KEPT_RUNS_WITH_ALL: KeptRunSessions = 200

type KeptFields = KeptRunFields & Pick<Routine, 'syncedKeptRunSessions'>

/** A routine with `kept` in effect and nothing waiting, chosen where the fields were `before`'s. */
function withKeptRuns<T extends KeptFields>(
  routine: T,
  kept: KeptRuns,
  before: Pick<KeptFields, 'keepAllRunSessions'> = routine,
): T {
  const next = { ...routine }
  delete next.keepAllRunSessions
  delete next.syncedKeptRunSessions
  return { ...next, ...keptRunFields(kept, before) }
}

/**
 * The choice as it syncs. The mark says no as well beside the number that goes with it, since an
 * older version sends the routine back without it.
 */
export function syncedKeptRuns(routine: KeptFields): {
  keptRunSessions: KeptRunSessions
  keepAllRunSessions?: boolean
} {
  const waiting = routine.syncedKeptRunSessions
  const keptRunSessions = waiting ?? routine.keptRunSessions
  return {
    keptRunSessions,
    ...(keptRunSessions === KEPT_RUNS_WITH_ALL
      ? { keepAllRunSessions: waiting === undefined && routine.keepAllRunSessions === true }
      : {}),
  }
}

/**
 * Takes the choice of another computer. More runs apply at once; fewer would delete sessions here,
 * so that number waits until the user agrees to it on this computer.
 */
export function receiveKeptRuns<T extends KeptFields>(
  routine: T,
  synced: { keptRunSessions: KeptRunSessions; keepAllRunSessions?: boolean },
): T {
  const current = keptRunsOf(routine)
  const unmarked =
    synced.keptRunSessions === KEPT_RUNS_WITH_ALL && synced.keepAllRunSessions === undefined
  const kept: KeptRuns =
    synced.keepAllRunSessions === true || (unmarked && current === 'all')
      ? 'all'
      : synced.keptRunSessions
  if (kept === 'all' || !keepsFewerRuns(kept, current)) return withKeptRuns(routine, kept)
  return { ...withKeptRuns(routine, current), syncedKeptRunSessions: kept }
}
