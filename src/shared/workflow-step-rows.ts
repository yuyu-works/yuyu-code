import { isProjectPinned, type PinnableSession } from './session-pin'
import type { AgentId } from './thread'
import type {
  StepRoundSessionRef,
  TaskDeliverable,
  TaskStepSummary,
  TaskSummary,
  TaskView,
} from './workflow'

/** A sidebar step row under a workflow task, preserving earlier round sessions after retries/reviews. */
export interface WorkflowStepRow {
  /** Stable sidebar key: the round's session ID, or `${taskId}/${stepId}` for a sessionless step. */
  id: string
  step: TaskStepSummary
  sessionId: string | null
  agentId: AgentId | null
  hostId?: string | null
  hostName?: string | null
  projectPath?: string | null
  /** 1-based round number shown only when a step has multiple distinct round sessions. */
  roundNumber: number | null
  /** True for the step's active/latest row; false for preserved historical round rows. */
  isLatestRound: boolean
}

/**
 * Deduplicates round sessions for a step in chronological order while keeping every distinct
 * historical `sessionId` accessible after approval loops, send-backs, or retries.
 */
export function collectStepRoundSessions(
  rounds: readonly {
    id: string
    n: number
    sessionId: string | null
    by?: { agentId: AgentId } | null
    hostId?: string | null
    hostName?: string | null
    projectPath?: string | null
    generatedTitle?: string | null
    titleLocked?: boolean
  }[],
): StepRoundSessionRef[] {
  const bySession = new Map<string, StepRoundSessionRef>()
  for (const round of rounds) {
    if (!round.sessionId) continue
    const ref: StepRoundSessionRef = {
      roundId: round.id,
      n: round.n,
      sessionId: round.sessionId,
      agentId: round.by?.agentId ?? null,
      ...(round.hostId ? { hostId: round.hostId } : {}),
      ...(round.hostName ? { hostName: round.hostName } : {}),
      ...(round.projectPath !== undefined ? { projectPath: round.projectPath } : {}),
      ...(round.generatedTitle !== undefined ? { generatedTitle: round.generatedTitle } : {}),
      ...(round.titleLocked ? { titleLocked: true } : {}),
    }
    // Preserve first-seen chronological order while updating metadata if the same session was reused.
    bySession.set(round.sessionId, ref)
  }
  return [...bySession.values()]
}

/**
 * Builds the sidebar rows for a task's started steps.
 * - Single-session steps render one row identically to before.
 * - Multi-round steps that spawned distinct sessions preserve every historical round session
 *   so approving/retrying never hides an earlier step conversation the user worked in.
 */
export function buildWorkflowStepRows(task: TaskSummary): WorkflowStepRow[] {
  const started = task.steps
    .filter((step) => step.rounds > 0 && step.startedAt !== null)
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))

  const rows: WorkflowStepRow[] = []
  for (const step of started) {
    const history = step.roundSessions?.filter((ref) => Boolean(ref.sessionId)) ?? []
    if (history.length <= 1) {
      const only = history[0]
      const sessionId = step.sessionId ?? only?.sessionId ?? null
      rows.push({
        id: sessionId ?? `${task.id}/${step.id}`,
        step,
        sessionId,
        agentId: step.agentId ?? only?.agentId ?? null,
        ...((step.hostId ?? only?.hostId) ? { hostId: step.hostId ?? only?.hostId } : {}),
        ...((step.hostName ?? only?.hostName) ? { hostName: step.hostName ?? only?.hostName } : {}),
        ...(step.projectPath !== undefined
          ? { projectPath: step.projectPath }
          : only?.projectPath !== undefined
            ? { projectPath: only.projectPath }
            : {}),
        roundNumber: null,
        isLatestRound: true,
      })
      continue
    }
    history.forEach((ref, index) => {
      const isLatest = index === history.length - 1
      rows.push({
        id: ref.sessionId,
        step,
        sessionId: ref.sessionId,
        agentId: ref.agentId ?? (isLatest ? step.agentId : null),
        ...(ref.hostId ? { hostId: ref.hostId } : {}),
        ...(ref.hostName ? { hostName: ref.hostName } : {}),
        ...(ref.projectPath !== undefined ? { projectPath: ref.projectPath } : {}),
        roundNumber: ref.n,
        isLatestRound: isLatest,
      })
    })
  }
  return rows
}

/** Collects every unique non-null session ID referenced by a task's steps (including prior rounds). */
export function allTaskStepSessionIds(task: TaskSummary): string[] {
  const ids = new Set<string>()
  for (const step of task.steps) {
    if (step.roundSessions) {
      for (const ref of step.roundSessions) {
        if (ref.sessionId) ids.add(ref.sessionId)
      }
    }
    if (step.sessionId) ids.add(step.sessionId)
  }
  return [...ids]
}

/** A task that ended while the conversation it came from was in the archive, out of its reach. */
function waitsToReturn(task: TaskSummary, archivedAt: number | null | undefined): boolean {
  return task.status === 'done' && archivedAt != null && (task.endedAt ?? 0) > archivedAt
}

/**
 * The latest task started from this session that goes with it: one that runs, or, with the session
 * archived, one whose result waits until the session is taken out.
 */
export function taskFrom(
  summaries: Record<string, TaskSummary>,
  sessionId: string,
  archivedAt?: number | null,
): TaskSummary | undefined {
  let found: TaskSummary | undefined
  for (const task of Object.values(summaries)) {
    if (task.archivedAt != null || task.from?.sessionId !== sessionId) continue
    if (task.status !== 'running' && !waitsToReturn(task, archivedAt)) continue
    if (
      !found ||
      (task.status === found.status ? task.createdAt > found.createdAt : task.status === 'running')
    )
      found = task
  }
  return found
}

/**
 * Whether a task's row has moved into its project's record: it was stopped, or its result went back
 * to the conversation it came from. Recomputed from what the host says now; old tasks are never
 * moved or renamed.
 */
export function workflowInHistory(
  task: TaskSummary,
  source: { id: string; archivedAt?: number | null } | undefined,
): boolean {
  if (task.status === 'cancelled' || task.status === 'dropped') return true
  return (
    task.status === 'done' &&
    task.endedAt != null &&
    !!source &&
    task.from?.sessionId === source.id &&
    !waitsToReturn(task, source.archivedAt)
  )
}

export function quickStop(task: TaskSummary, outputs: readonly TaskDeliverable[] | undefined) {
  return (
    task.status === 'running' &&
    (task.at ?? 1) === 1 &&
    outputs?.length === 0 &&
    !task.steps.some((step) => step.state === 'done' || step.rounds > 1) &&
    !task.needKinds?.includes('review')
  )
}

/** Preserve the base order of conversations. Runs without a visible source stay where sorted. */
export function placeWorkflows<
  T extends {
    id: string
    projectPinned?: boolean
    node?: { summary: PinnableSession }
  },
>(rows: T[], tasks: readonly TaskSummary[]): T[] {
  if (!tasks.length) return rows
  const byId = new Map(rows.map((row) => [row.id, row]))
  const after = new Map<string, T[]>()
  const moved = new Set<string>()
  for (const task of tasks) {
    const id = task.from?.sessionId
    const row = byId.get(task.id)
    if (!id || id === task.id || !row || !byId.has(id) || task.status !== 'running') continue
    // Reveal uses sortable rows, while the sidebar has the session itself.
    const source = byId.get(id)!
    if (
      isProjectPinned(task) &&
      !(source.projectPinned ?? (source.node && isProjectPinned(source.node.summary)))
    )
      continue
    const group = after.get(id) ?? []
    group.push(row)
    after.set(id, group)
    moved.add(task.id)
  }
  return moved.size
    ? rows.flatMap((row) => (moved.has(row.id) ? [] : [row, ...(after.get(row.id) ?? [])]))
    : rows
}

// A step created on another computer has no local SessionTaskRef. Match only remote step session
// IDs from the task store, sharing one lookup across headers and open composers per snapshot.
const remoteSteps = new WeakMap<object, Map<string, unknown>>()

export function remoteStepTask<T extends Partial<Pick<TaskSummary, 'steps'>>>(
  summaries: Readonly<Record<string, T>>,
  sessionId: string,
): T | undefined {
  let index = remoteSteps.get(summaries) as Map<string, T> | undefined
  if (!index) {
    index = new Map()
    for (const task of Object.values(summaries)) {
      if (!task.steps) continue
      for (const step of task.steps) {
        if (step.roundSessions) {
          for (const ref of step.roundSessions) {
            if (
              (ref.hostId || (ref.sessionId === step.sessionId && step.hostId)) &&
              ref.sessionId
            ) {
              index.set(ref.sessionId, task)
            }
          }
        }
        if (step.hostId && step.sessionId) index.set(step.sessionId, task)
      }
    }
    remoteSteps.set(summaries, index)
  }
  return index.get(sessionId)
}

/**
 * Resolves the 1-based round number for a step session from the loaded task view or the summary's
 * per-round session history. Returns null when the round cannot be identified reliably.
 */
export function stepSessionRoundNumber(
  task: Pick<TaskSummary, 'steps' | 'updatedAt'> | undefined,
  view: Pick<TaskView, 'rounds' | 'updatedAt'> | undefined,
  sessionId: string,
): number | null {
  const fromView = view?.rounds.findLast((round) => round.sessionId === sessionId)?.n ?? null
  let fromSummary: number | null = null
  if (task) {
    for (const step of task.steps) {
      for (const ref of step.roundSessions ?? []) {
        if (ref.sessionId === sessionId) fromSummary = ref.n
      }
    }
  }
  if (
    fromView !== null &&
    (!task || fromSummary === null || (view && view.updatedAt >= task.updatedAt))
  ) {
    return fromView
  }
  return fromSummary ?? fromView
}
