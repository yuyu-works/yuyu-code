// When a workflow task that ended goes to the archive on its own: whole, along with its steps'
// sessions, once it was left without activity for the days the user chose for sessions.

import { RECENTLY_OPENED_MS, type IdleArchiveHold } from '../sessions/idle-archive'
import type { TaskRecord } from './model'

/** What the engine asks the host before such a task goes, and has it do then. */
export interface TaskIdleDeps {
  /** What holds the task itself, such as a card of its own that still waits. */
  taskHold(task: Pick<TaskRecord, 'id' | 'projectPath'>): IdleArchiveHold | null
  /** What holds a step's session and what is under it: `gone` when there is none to archive. */
  stepHold(sessionId: string, idleMs: number): IdleArchiveHold | null
  /** The same for what takes a look elsewhere: its terminals, and worktrees not `seen` yet. */
  stepWorkHold(sessionId: string, seen: Set<string>): Promise<IdleArchiveHold | null>
  archiveStep(sessionId: string): Promise<void>
  restoreStep(sessionId: string): Promise<void>
}

/** Why a task stays, as far as its own record tells; null when nothing in it holds it. */
export function idleTaskHold(
  task: TaskRecord,
  now: number,
  idleMs: number,
): IdleArchiveHold | null {
  if (task.archivedAt !== null) return 'gone'
  // One that waits for someone, or that an error stopped, has not ended either.
  if (task.status === 'running') return 'in-use'
  const active = Math.max(task.updatedAt, task.endedAt ?? 0)
  const restored = task.unarchivedAt ?? 0
  const opened = task.viewedAt ?? 0
  // A time ahead of the clock means the clock was changed, so no age can be told from it.
  if (!(active > 0) || Math.max(active, restored, opened) > now) return 'time'
  if (now - Math.max(active, restored) < idleMs) return 'active'
  if (now - opened < RECENTLY_OPENED_MS) return 'opened'
  if (task.pinnedAt !== null) return 'pinned'
  if (task.unread) return 'attention'
  // A step's session on another computer can be neither looked at nor archived from here.
  return task.rounds.some((round) => round.hostId && round.sessionId) ? 'remote' : null
}
