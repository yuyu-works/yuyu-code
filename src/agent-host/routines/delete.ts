// Bounded session cleanup and deactivation helpers for routine deletion.

import { revisedAt, RUNS_PAGE, type Routine, type RoutineRun } from '@shared/routines'
import { withoutWait } from '@shared/routine-wait'
import { mapLimit } from '../map-limit'
import { raceAbort } from '../race-abort'
import type { LogFn } from '../storage'
import type { ThreadStore } from '../threads/store'
import { messageOf } from './helpers'
import type { RoutineSessions } from './hooks'
import type { LiveRun } from './live-run'

/** Bounded concurrency for cleaning up historical run sessions during routine deletion. */
export const DELETE_SESSION_CONCURRENCY = 4

/** Returns a disabled copy of `routine` with pending wait cleared, or null if already inactive. */
export function disableRoutineForDelete(routine: Routine, now: number): Routine | null {
  if (!routine.enabled && !routine.waiting) return null
  return {
    ...withoutWait(routine),
    enabled: false,
    updatedAt: revisedAt(routine, now),
  }
}

export interface DeletableLiveRun {
  run: Pick<RoutineRun, 'routineId' | 'status' | 'sessionId'>
  abort?: AbortController
  deletedElsewhere?: Routine
  releaseBotStartLock?: () => void
  intent: 'timed_out' | 'cancelled' | null
}

/** Dequeues queued runs and aborts pre-session starting runs belonging to `routineId`. */
export function haltPendingRunsForDelete<T extends DeletableLiveRun>(
  runs: Map<string, T>,
  routineId: string,
  actions: { dequeue: (runId: string) => void; stopClock: (live: T) => void },
): void {
  for (const [runId, live] of [...runs]) {
    if (live.run.routineId !== routineId) continue
    if (live.run.status === 'queued') {
      actions.dequeue(runId)
      actions.stopClock(live)
      runs.delete(runId)
    } else if (live.run.status === 'starting' && !live.run.sessionId) {
      live.intent = 'cancelled'
      live.abort?.abort()
      live.releaseBotStartLock?.()
      actions.stopClock(live)
    }
  }
}

/** Best-effort clears unseen ended/failed runs for routines that were just turned off. */
export async function clearUnseenForDisabledRoutines(
  threads: ThreadStore | null,
  routineIds: readonly string[],
): Promise<void> {
  if (!threads || routineIds.length === 0) return
  await Promise.allSettled(
    routineIds.map(async (routineId) => threads.routine('markSeen', { routineId, unopened: true })),
  )
}

/** Stop the first prompt and wait for the published start that this deletion owns. */
export async function stopForSync(
  live: LiveRun,
  sessions: RoutineSessions,
  log: LogFn,
): Promise<void> {
  const { sessionId } = live.run
  if (!sessionId) return live.abort?.abort()
  const creating = live.creating
  const stopping = sessions.stop?.(sessionId)?.catch((error: unknown) => {
    log('warn', `Could not stop the run's turn: ${messageOf(error)}`)
  })
  if (!creating) return stopping
  // Keep the original startup clock running until both operations settle.
  await raceAbort(Promise.all([stopping, creating.catch(() => {})]), live.abort?.signal)
}

/** Aborts and clears all live/queued run entries and session mappings belonging to `routineId`. */
export function clearRunsForDelete<T extends DeletableLiveRun>(
  runs: Map<string, T>,
  bySession: Map<string, string>,
  queued: string[],
  routineId: string,
  stopClock: (live: T) => void,
): void {
  for (const [runId, live] of [...runs]) {
    if (live.run.routineId !== routineId) continue
    if (!live.deletedElsewhere) live.abort?.abort()
    live.releaseBotStartLock?.()
    stopClock(live)
    runs.delete(runId)
    if (live.run.sessionId && bySession.get(live.run.sessionId) === runId) {
      bySession.delete(live.run.sessionId)
    }
  }
  queued.splice(0, queued.length, ...queued.filter((runId) => runs.has(runId)))
}

type RunSession = Pick<RoutineRun, 'sessionId'> &
  Partial<Pick<RoutineRun, 'status' | 'endedAt' | 'seen' | 'unopened'>>

interface RunSessionSource {
  readPage: (
    before: number | null,
    limit: number,
  ) => Promise<{ runs: RunSession[]; older: number | null }>
  liveSessionIds: () => string[]
}

/** Collect stored and live sessions in the same order for local and synced deletions. */
export async function collectRunSessions({ readPage, liveSessionIds }: RunSessionSource) {
  const collected = new Map<string, 'inspect' | 'keep'>()
  let before: number | null = null
  for (;;) {
    const page = await readPage(before, RUNS_PAGE)
    for (const { sessionId, status, endedAt, seen, unopened } of page.runs) {
      if (!sessionId) continue
      // A session ID alone still needs inspection. An explicit null means the run hasn't ended.
      if (
        (seen && !unopened) ||
        endedAt === null ||
        (status !== undefined && status !== 'succeeded')
      ) {
        collected.set(sessionId, 'keep')
      } else if (!collected.has(sessionId)) collected.set(sessionId, 'inspect')
    }
    if (page.older === null) break
    before = page.older
  }
  for (const sessionId of liveSessionIds()) collected.set(sessionId, 'keep')
  return collected
}

/** Paginates stored runs and deletes all run sessions of a routine with bounded concurrency. */
export async function deleteRoutineSessions(
  params: RunSessionSource & {
    sessions: Pick<RoutineSessions, 'has' | 'delete'>
    onError: (error: unknown) => void
  },
): Promise<void> {
  const { liveSessionIds, sessions, onError } = params
  const collected = await collectRunSessions(params)

  const runBatch = async (ids: readonly string[]): Promise<void> => {
    const present = ids.filter((sessionId) => sessions.has(sessionId))
    if (present.length === 0) return
    await mapLimit(present, DELETE_SESSION_CONCURRENCY, async (sessionId) => {
      if (!sessions.has(sessionId)) return
      await sessions.delete(sessionId).catch(onError)
    })
  }

  await runBatch([...collected.keys()])
  const stragglers = liveSessionIds().filter((sessionId) => !collected.has(sessionId))
  if (stragglers.length > 0) await runBatch(stragglers)
}
