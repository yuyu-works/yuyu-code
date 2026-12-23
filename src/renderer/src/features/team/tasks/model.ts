// What a task is to the member who looks at it: whose turn it is, which group of the list it
// belongs to, and how far its ring has come. Pure, from what the shared contract gives.

import type {
  TeamPermissionLevel,
  TeamToolConfirmationRequest,
  TeamWorktreeInspection,
} from '@shared/team-isolation'
import type {
  TeamDetailSnapshot,
  TeamProjectSummary,
  TeamSummary,
  TeamTaskAccess,
  TeamTaskAttempt,
  TeamTaskDetail,
  TeamTaskList,
  TeamTaskPermission,
  TeamTaskPerson,
  TeamTaskRun,
  TeamTaskStep,
  TeamTaskSummary,
} from '@shared/teams'
import type { StepState, TaskSummary } from '@shared/workflow'

export type TaskFilter = 'all' | 'mine' | 'review'

/** The list's groups, in their order. What is over is below them, read when it is unfolded. */
export const TASK_GROUPS = ['needs', 'running', 'assigned', 'review', 'unclaimed', 'stuck'] as const
export type TaskGroup = (typeof TASK_GROUPS)[number]

/** What a task waits for this member to do. */
export type TaskTurn = 'take' | 'allow' | 'send' | 'review' | 'assign' | 'decide'

export function isClosed({ status }: Pick<TeamTaskSummary, 'status'>): boolean {
  return status === 'completed' || status === 'canceled'
}

export function isMine({ assignee }: Pick<TeamTaskSummary, 'assignee'>): boolean {
  return assignee?.isMe === true
}

/** Whether somebody's computer or hands are on it, so that taking it away stops something. */
export function isUnderWay({ status }: Pick<TeamTaskSummary, 'status'>): boolean {
  return ['running', 'manual_active', 'awaiting_approval', 'pending_publish'].includes(status)
}

/** The step that turned the task down, if nobody was given it since. */
export function lastDecline(detail: TeamTaskDetail | null | undefined): TeamTaskStep | null {
  if (detail?.task.status !== 'unclaimed') return null
  const last = detail.steps.findLast((s) => s.action !== 'update_content')
  return last?.action === 'reject' ? last : null
}

/** The step that gave the task to its assignee. */
export function lastGiven(detail: TeamTaskDetail | null | undefined): TeamTaskStep | null {
  const step = detail?.steps.findLast(({ action }) =>
    ['assign', 'reassign', 'claim', 'create', 'release'].includes(action),
  )
  return step?.assignee ? step : null
}

/** Null when it is somebody else's turn, or nobody's. `detail` tells a declined task from a new one. */
export function turnOf(
  task: TeamTaskSummary,
  lead: boolean,
  detail?: TeamTaskDetail | null,
): TaskTurn | null {
  const mine = isMine(task)
  switch (task.status) {
    case 'assigned':
      return mine ? 'take' : null
    case 'awaiting_approval':
      return mine ? 'allow' : null
    case 'pending_publish':
      return mine ? 'send' : null
    case 'pending_review':
      return (task.reviewer ? task.reviewer.isMe : lead) ? 'review' : null
    case 'unclaimed':
      return lead && lastDecline(detail) ? 'assign' : null
    case 'lost':
    case 'failed':
      return lead ? 'decide' : null
    default:
      return null
  }
}

/** The group of a task that is not over. */
export function groupOf(task: TeamTaskSummary, turn: TaskTurn | null): TaskGroup {
  if (turn) return 'needs'
  switch (task.status) {
    case 'unclaimed':
      return 'unclaimed'
    case 'assigned':
      return 'assigned'
    case 'pending_review':
      return 'review'
    case 'lost':
    case 'failed':
      return 'stuck'
    default:
      return 'running'
  }
}

export function matchesFilter(task: TeamTaskSummary, filter: TaskFilter, lead: boolean): boolean {
  if (filter === 'mine') return isMine(task)
  if (filter === 'review') return task.reviewer ? task.reviewer.isMe : lead
  return true
}

/** What is more urgent first, then what moved last. */
export function byUrgency(a: TeamTaskSummary, b: TeamTaskSummary): number {
  return a.priority - b.priority || b.updatedAt - a.updatedAt
}

type Ring = Pick<TaskSummary, 'steps' | 'status'>

/** A task's way as five segments: given out, taken, worked on, sent, accepted. */
export function taskRing(task: TeamTaskSummary, turn: TaskTurn | null): Ring {
  const at = (done: number, now: StepState | null): Ring => ({
    status: 'running',
    steps: Array.from({ length: 5 }, (_, i) => ({
      id: String(i),
      state: i < done ? 'done' : i === done && now ? now : 'waiting',
    })) as unknown as TaskSummary['steps'],
  })
  const mine = turn ? 'needs_you' : null
  switch (task.status) {
    case 'unclaimed':
      return at(0, mine)
    case 'assigned':
      return at(1, mine)
    case 'awaiting_approval':
      return at(2, mine ?? 'running')
    case 'pending_publish':
      return at(3, mine)
    case 'pending_review':
      return at(4, mine)
    case 'lost':
    case 'failed':
      return at(2, 'error')
    case 'completed':
      return at(5, null)
    case 'canceled':
      return { ...at(task.attempt ? 2 : 1, null), status: 'cancelled' }
    default:
      return at(2, 'running')
  }
}

/** The projects of a team whose tasks its member can see. */
export function taskProjects(projects: readonly TeamProjectSummary[]): TeamProjectSummary[] {
  return projects.filter((p) => p.myRole !== null)
}

/** What a list or a task was read with. */
export type ReadWith = Pick<TeamTaskList, 'access' | 'connection'>

/** What a page read itself says more than the team, which is read at other times. */
export function isAway(team: Pick<TeamSummary, 'connection'>, read?: ReadWith | null): boolean {
  const { connection } = read ?? team
  return connection === 'offline' || connection === 'signed-out'
}

type Pauses = Pick<TeamProjectSummary, 'rekeyPending' | 'writesPaused' | 'recovering'>

/**
 * How far a project is open. What a page read itself says more here, too: the team calls a project
 * paused also while its keys are renewed, and when it could not be read again.
 */
export function accessOf(project: Pauses, read?: ReadWith | null): TeamTaskAccess {
  if (read) return read.access
  if (project.rekeyPending && !project.recovering) return 'rekey_pending'
  return project.writesPaused ? 'writes_paused' : 'ready'
}

/** Whether everything in a project only shows for now, whoever looks at it. */
export function isViewOnly(
  team: Pick<TeamSummary, 'connection' | 'lockState'>,
  project: Pauses & Pick<TeamProjectSummary, 'lockState'>,
  read?: ReadWith | null,
): boolean {
  return (
    isAway(team, read) ||
    accessOf(project, read) !== 'ready' ||
    team.lockState.level !== 'none' ||
    project.lockState.level !== 'none'
  )
}

/** The attempt that goes on, or the last one. */
export function lastAttempt(detail: TeamTaskDetail): TeamTaskAttempt | null {
  return (
    detail.task.attempt ??
    detail.attempts.reduce<TeamTaskAttempt | null>(
      (last, one) => (last && last.attemptNo > one.attemptNo ? last : one),
      null,
    )
  )
}

export const PERMISSIONS = ['read', 'write', 'commands'] as const satisfies TeamTaskPermission[]

export function permissionOf(level: TeamPermissionLevel): TeamTaskPermission {
  return level === 'none' ? 'read' : level
}

export function isWithin(level: TeamTaskPermission, most: TeamTaskPermission): boolean {
  return PERMISSIONS.indexOf(level) <= PERMISSIONS.indexOf(most)
}

/**
 * Whether a run is over though nobody saw all of it stop. Only opening the app again settles that.
 * Until then its copy of the code cannot be deleted, and this computer takes no other task.
 */
export function mayGoOn({ endedAt, run }: TeamTaskRun): boolean {
  return endedAt !== null && run?.processesGone === false
}

/** The code that a result names. */
export interface ResultCode {
  branch: string
  commit: string
  /** What the member typed themselves. The rest goes with the copy of the code. */
  typed: { branch?: boolean; commit?: boolean }
}

/**
 * The code to send with a result. The member commits and pushes elsewhere while the page waits, so
 * it is what the copy has now. One that is gone or could not be looked at does not change it.
 */
export function codeNow<Code extends ResultCode>(
  code: Code,
  copy: TeamWorktreeInspection | null | undefined,
): Code {
  if (!copy?.exists) return code
  const { branch, baseCommit, headCommit } = copy
  // Where the copy started is no work of this task.
  const commit = headCommit === baseCommit ? '' : (headCommit ?? '')
  return {
    ...code,
    branch: code.typed.branch ? code.branch : branch,
    commit: code.typed.commit ? code.commit : commit,
  }
}

/** Whether a commit is named by its whole hash, of either length that git has. */
export function isFullCommit(commit: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit)
}

/** As much of a commit as people read out to each other. */
export function shortSha(commit: string): string {
  return commit.slice(0, 7)
}

/** The host of an address, such as `models.example.com:8443`. */
export function hostOf(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * The text without the sentence that holds `start` to `end`. A full stop inside a path or an
 * address does not end a sentence, only one before a space or a line's end does.
 */
export function withoutSentence(text: string, start: number, end: number): string {
  const ends = /[。！？!?；;]|\.(?=\s|$)|\n/g
  let from = 0
  let to = text.length
  for (const stop of text.matchAll(ends)) {
    const after = stop.index + 1
    if (after <= start) from = after
    else if (stop.index >= end) {
      to = stop[0] === '\n' ? stop.index : after
      break
    }
  }
  const before = text.slice(0, from)
  const rest = text.slice(to)
  return (/\s$|^$/.test(before) ? before + rest.trimStart() : before + rest).trim()
}

const SHELL = /(^|[\\/])(ba|z|da|k|fi)?sh(\.exe)?$/

/**
 * What a run wants to do. A command stays as the shell gets it. An older host sends only its words,
 * with the quotes taken off, so there only a word with a space in it gets them back: in quotes, `&&`
 * or `$(...)` would look harmless.
 */
export function commandText({
  command,
  executable,
  args = [],
  toolName,
  targetPaths,
  cwd,
}: TeamToolConfirmationRequest): string {
  if (command !== undefined) return command
  if (!executable) {
    const inside = `${cwd}/`
    const paths = targetPaths.map((p) => (p.startsWith(inside) ? p.slice(inside.length) : p))
    return [toolName, ...paths].join(' ')
  }
  const [flag, script, ...rest] = args
  if (SHELL.test(executable) && flag && /^-[a-z]*c$/.test(flag) && script && !rest.length) {
    return script
  }
  return [executable, ...args]
    .map((word) => (/\s|^$/.test(word) ? `'${word.replaceAll("'", `'\\''`)}'` : word))
    .join(' ')
}

/** Whom a project's tasks can go to. */
export function peopleOf(team: TeamDetailSnapshot, project: TeamProjectSummary): TeamTaskPerson[] {
  return project.members
    .filter((member) => !member.blocked)
    .map(({ accountId, displayName }) => ({
      accountId,
      displayName,
      isMe: accountId === team.summary.myAccountId,
    }))
}

/** Whether the page itself asks a lead whom to give the task to, so that its bar need not. */
export function asksWhom({ task }: TeamTaskDetail): boolean {
  return ['unclaimed', 'failed', 'lost'].includes(task.status)
}
