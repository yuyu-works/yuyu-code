import type { BotGrantLevel, BotSessionRef } from '@shared/bots'
import type { RoutineWaitReason } from '@shared/routine-wait'
import type { PermissionScope, Routine, RoutineHold, RoutineRun, Schedule } from '@shared/routines'
import type { AgentId } from '@shared/thread'
import type { SavedRoutineTurn } from './subsessions'

/** A run in flight: its record, the clock of its time limit, and how it is being stopped. */
export interface LiveRun {
  run: RoutineRun
  /** The Bot and result chat belong to this run, even if the next run is reassigned. */
  startedRoutine?: Routine
  expected?: Routine
  /** The turn that asked for this run alone, when it was not the owner's own. */
  hold: RoutineHold | null
  /** Snapshot of the schedule that spawned this run, for one-off completion matching. */
  schedule?: Schedule
  /** Routine schedule generation when this run launched. */
  scheduleGeneration?: number
  /** The time of the run its one-time routine owed at the launch, which this one takes over. */
  owed: number | null
  /** It took that run over, so the routine is done once it ends. */
  tookOwed?: boolean
  /** Which limit of its Bot kept it from starting. */
  botLimit?: RoutineWaitReason
  /** Aborted when the run is cancelled, timed out, or discarded before its first prompt runs. */
  abort?: AbortController
  /** The actual project permission, after applying the Bot grant. */
  botFullAccess?: boolean
  /** Optional stricter Bot guardrail time limit (minutes) applied alongside the routine's limit. */
  botTimeLimitMinutes?: number | null
  /** Pending Bot ledger metadata captured before createRun so sessionCreated can record immediately. */
  botRecordPending?: {
    botId: string
    routine: Routine
    projectPath: string
    scope: PermissionScope
    level?: BotGrantLevel
    agentId: AgentId
    model: string | null
    effort: string | null
    workspace: boolean
    worktree: boolean
    bot: BotSessionRef
  }
  /** Promise for an in-flight or completed early recordRun call. */
  botRecordPromise?: Promise<void>
  /** Releases this run's per-Bot start lock early if startup times out or tears down. */
  releaseBotStartLock?: () => void
  /** Set when the run timed out while still in `starting`, so a late session is removed. */
  timedOutWhileStarting?: boolean
  /** True after a turn ended while `report: true` child sessions remain active. */
  waitingChildren?: boolean
  /** Retry the queued report when an execution slot next becomes available. */
  wakeReport?: () => void
  /** Accumulated turn data from prior turns while waiting for child sessions to finish. */
  lastTurn?: SavedRoutineTurn | null
  workingSince: number | null
  timer: ReturnType<typeof setTimeout> | null
  intent: 'timed_out' | 'cancelled' | null
  /** Its session is being created, which only the start itself can settle. */
  creating?: Promise<unknown>
  /** The routine it ran for, once a delete from another computer took that away. */
  deletedElsewhere?: Routine
  /** It ended, maybe before its start was over, and its record has its session. */
  ended?: boolean
}
