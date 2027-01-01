// Pure helper functions shared by `RoutinesManager`.

import { nextRuns } from '@shared/schedule'
import {
  keepsFewerRuns,
  keptRunFields,
  keptRunsAsked,
  keptRunsOf,
  ROUTINE_NAME_CHARS,
  ROUTINE_NAME_FROM_PROMPT,
  type KeptRunFields,
  type KeptRuns,
  type KeptRunSessions,
  type Routine,
  type RoutineRun,
  type RoutineView,
  type RunStatus,
} from '@shared/routines'
import type { AgentId } from '@shared/thread'
import type { LimitPause, SchedulerRoutine } from './scheduler'

/** What the scheduler needs to know of a routine. */
export function schedulerRoutine(
  routine: Routine,
  agentId: AgentId,
  model: string | null,
): SchedulerRoutine {
  return {
    id: routine.id,
    agentId,
    model,
    schedule: routine.trigger.schedule,
    enabled: routine.enabled,
    checkedThrough: routine.checkedThrough,
  }
}

export function pauseView({ agentId, limit }: LimitPause): NonNullable<RoutineView['pause']> {
  return {
    agentId,
    window: limit.window,
    // A reached window says so, whatever use it reported last.
    usedPercent: limit.state === 'reached' ? null : limit.usedPercent,
    resetsAt: limit.resetsAt,
  }
}

// Pi has no mode menu to switch; Kettu enforces its routine scope via Kettu's Pi extension
// `tool_call` hook (`SessionOptions.enforcePermissions`).
export function isWorking(run: RoutineRun): boolean {
  return run.status === 'starting' || run.status === 'running' || run.status === 'waiting'
}

/** The run as it ends `now`, never before it started: the computer's clock may have gone back. */
export function endedRun(run: RoutineRun, status: RunStatus, now: number): RoutineRun {
  return { ...run, status, endedAt: run.startedAt === null ? now : Math.max(run.startedAt, now) }
}

export function isDone(routine: Routine, last: RoutineRun | null, timeZone: string): boolean {
  return (
    routine.trigger.schedule.kind === 'once' &&
    last?.endedAt != null &&
    nextRuns(routine.trigger.schedule, routine.checkedThrough, { count: 1, timeZone }).length === 0
  )
}

/** The user's name, or the prompt's first line cut to 60 characters. */
export function routineName(name: string, prompt: string): string {
  const trimmed = name.trim()
  if (trimmed !== '') return Array.from(trimmed).slice(0, ROUTINE_NAME_CHARS).join('')
  const line =
    prompt
      .split('\n')
      .map((part) => part.trim())
      .find((part) => part !== '') ?? ''
  const chars = Array.from(line)
  return chars.length > ROUTINE_NAME_FROM_PROMPT
    ? chars.slice(0, ROUTINE_NAME_FROM_PROMPT).join('').trimEnd()
    : line
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The routine with another choice of kept runs, made where the fields were those of `before`. */
export function withKeptRuns(
  routine: Routine,
  kept: KeptRuns,
  before: KeptRunFields = routine,
): Routine {
  const next: Routine & { waitingKeptRunSessions?: KeptRunSessions } = { ...routine }
  delete next.keepAllRunSessions
  delete next.syncedKeptRunSessions
  delete next.waitingKeptRunSessions
  return { ...next, ...keptRunFields(kept, before) }
}

/** The routine as the other computers go by it: with the number the user is still asked about. */
export function asSynced(routine: Routine): Routine {
  const waiting = routine.syncedKeptRunSessions
  return waiting === undefined ? routine : withKeptRuns(routine, waiting)
}

/** The routine after another computer's choice, of which fewer runs wait for the user to agree. */
export function withSyncedKeptRuns(
  routine: Routine,
  asked: KeptRunFields,
  hasSessions: boolean,
): Routine {
  const kept = keptRunsAsked(asSynced(routine), asked)
  if (kept === null) return routine
  if (hasSessions && kept !== 'all' && keepsFewerRuns(kept, keptRunsOf(routine))) {
    return { ...routine, syncedKeptRunSessions: kept }
  }
  // In the fields it came in, or the computers would send each other their own way to say it.
  return withKeptRuns(routine, kept, asked)
}
