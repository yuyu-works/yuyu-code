// Shared contract for team tasks: what the main process gives a window, what a window may ask for,
// and how a request can fail. The main process checks and decrypts every task before a window sees
// it, signs what the member does, and holds the lease of a run. Times are in ms since the epoch.

import type {
  TeamExecutionManifest,
  TeamExecutionSupport,
  TeamIsolatedRunSnapshot,
  TeamPermissionLevel,
  TeamToolConfirmationDecision,
  TeamWorktreeInspection,
} from '../team-isolation'
import type {
  LeaveMembershipInput,
  LeaveMembershipResult,
  LocalRepoBindingRecord,
  MembershipScope,
  TeamConnection,
  TeamResourceKind,
} from './types'

// ---------------------------------------------------------------------------------------------
// Values the server and the protocol define
// ---------------------------------------------------------------------------------------------

export const TEAM_TASK_STATUSES = [
  'unclaimed',
  'assigned',
  /** A run has the lease. */
  'running',
  /** The assignee works on it by hand, without a run. */
  'manual_active',
  /** The run waits for its member to allow or reject a tool. */
  'awaiting_approval',
  /** The work is over and its result has not been sent. */
  'pending_publish',
  'pending_review',
  /** Told to stop; the computer has not said that it did. */
  'stopping',
  /** The lease ran out, so nobody knows whether the run is still going. */
  'lost',
  'failed',
  'completed',
  'canceled',
] as const
export type TeamTaskStatus = (typeof TEAM_TASK_STATUSES)[number]

/** 1 comes first. A task that names none has 3. */
export const TEAM_TASK_PRIORITIES = [1, 2, 3, 4] as const
export type TeamTaskPriority = (typeof TEAM_TASK_PRIORITIES)[number]
export const TEAM_TASK_DEFAULT_PRIORITY: TeamTaskPriority = 3

/** The signed steps of a task. A step's number in the protocol is its place here, from 1. */
export const TEAM_TASK_ACTIONS = [
  'create',
  'update_content',
  'assign',
  'claim',
  'reject',
  'reassign',
  'cancel',
  'deliver',
  'accept',
  'return',
  'start_manual',
  'release',
  'reconfirm',
  'finish_manual',
] as const
export type TeamTaskAction = (typeof TEAM_TASK_ACTIONS)[number]

/** Why a task was turned down, taken away or canceled. The number is the place here, from 1. */
export const TEAM_TASK_REASON_CODES = [
  'busy',
  'scope_unclear',
  'repo_blocked',
  'reassigned',
  'canceled',
  'other',
] as const
export type TeamTaskReasonCode = (typeof TEAM_TASK_REASON_CODES)[number]

export type TeamTaskAttemptMode = 'agent' | 'manual'

export const TEAM_TASK_ATTEMPT_STATUSES = [
  'running',
  'awaiting_approval',
  'manual_active',
  'pending_publish',
  'published',
  'stopping',
  'stopped',
  'lost',
  'failed',
  'revoked',
] as const
export type TeamTaskAttemptStatus = (typeof TEAM_TASK_ATTEMPT_STATUSES)[number]

export const TEAM_TASK_STOP_REASONS = [
  'user_stop',
  'lead_cancel',
  'reassigned',
  'content_changed',
  'security_withdrawal',
  'member_revoked',
  'device_revoked',
  'account_disabled',
  'lease_expired',
  'reauth_expired',
  'adapter_error',
] as const
export type TeamTaskStopReason = (typeof TEAM_TASK_STOP_REASONS)[number]

export type TeamTaskDeliveryStatus = 'pending_review' | 'accepted' | 'returned'

/** What a run may do in its own worktree. Each command is asked about even with `commands`. */
export type TeamTaskPermission = Exclude<TeamPermissionLevel, 'none'>

/** Sizes in UTF-8 bytes. A text that is longer is refused before anything is sent. */
export const TEAM_TASK_LIMITS = {
  title: 200,
  description: 16_384,
  acceptance: 4_096,
  repositories: 16,
  reasonNote: 2_048,
  summary: 16_384,
  tests: 4_096,
  unfinished: 4_096,
  reviewComment: 4_096,
  pageSize: 100,
} as const

// ---------------------------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------------------------

export const TEAM_TASK_ERROR_CODES = [
  // This computer says no, and nothing was sent.
  /** Team tasks are off in this build, or the server has none. */
  'unsupported',
  'invalid_input',
  /** The system's keyring is locked or missing, so nothing can be signed or read. */
  'keyring_unavailable',
  'signed_out',
  /** Another account is signed in than when this began. */
  'account_changed',
  'offline',
  'not_found',
  /** Not in the team or the project (any more). */
  'no_access',
  /** This computer is not let in yet, or has not received the project's key. */
  'waiting_key',
  /** The project's keys are being renewed. */
  'rekey_pending',
  /** The team or the project is being restored. */
  'writes_paused',
  /** The history of the team or the project does not match what was verified here before. */
  'scope_locked',
  /** The same for the task alone; see its `lock`. */
  'task_locked',
  /** The member's role or the task's status does not allow it. */
  'not_allowed',
  /** Whoever wrote or gave out the task may no longer do so; a lead has to confirm it again. */
  'needs_reconfirm',
  /** The text names a path of this computer or holds a credential; see `deliveryProblems`. */
  'private_text',
  /** The preview is gone, or what it showed has changed. Ask for a new one. */
  'preview_outdated',
  'trash_failed',
  /** The preview lists problems that keep the task from running here. */
  'run_blocked',
  /** Another team task already runs on this computer. */
  'computer_busy',
  // The request went out and no answer came: it may have been taken or not.
  'unconfirmed',
  // The server says no.
  /** The task has changed since the window read it; see `current`. */
  'task_changed',
  'already_claimed',
  /** The last run may still be going. Ask again with `confirmDuplicateRisk`. */
  'duplicate_risk',
  /** The lease or the attempt is over. */
  'attempt_ended',
  /** The company wants the member to sign in again. */
  'reauth_required',
  'client_upgrade_required',
  /** The team has shut this computer out, which has to ask to be let in again. */
  'device_not_allowed',
  /** Waiting does not help, closing tasks may; see `quota`. */
  'quota_exceeded',
  'too_many_requests',
  'service',
] as const
export type TeamTaskErrorCode = (typeof TEAM_TASK_ERROR_CODES)[number]

export const TEAM_TASK_QUOTAS = [
  'events_per_task',
  'attempts_per_task',
  'deliveries_per_task',
  'open_tasks_per_person',
  'open_tasks_per_project',
  'open_tasks_per_team',
] as const
export type TeamTaskQuota = (typeof TEAM_TASK_QUOTAS)[number]

export interface TeamTaskFailure {
  ok: false
  code: TeamTaskErrorCode
  /** For the log and bug reports, not for the page. */
  message?: string
  /** With `task_changed` and `already_claimed`: how the task stands now. */
  current?: { status: TeamTaskStatus; revision: number }
  /** With `too_many_requests`: how long to wait. */
  retryAfterMs?: number
  /** With `quota_exceeded`, when the server says which one it was. */
  quota?: { name: TeamTaskQuota; limit: number }
  /** With `task_locked`. */
  lock?: TeamTaskLock
  /** With `run_blocked`. */
  problems?: TeamTaskRunProblem[]
  /** With `private_text`. */
  deliveryProblems?: TeamTaskDeliveryProblem[]
}

export type TeamTaskResult<T = void> = { ok: true; data: T } | TeamTaskFailure

// ---------------------------------------------------------------------------------------------
// Reading: list and detail
// ---------------------------------------------------------------------------------------------

export interface TeamTaskRef {
  teamId: string
  projectId: string
  taskId: string
}

export interface LocalTaskProject {
  teamId: string
  projectId: string
  myAccountId: string
}

/** A local attempt, addressed through the member's own run record. */
export interface LocalTaskAttempt extends LocalTaskProject {
  /** Retry only the local write, and only when the member asks. */
  retrySave?: boolean
  taskId: string
  attemptId: string
}

/** What was kept here when the server last showed a shorter history. Local paths only. */
export interface TeamTaskRecovery {
  taskId: string
  detectedAt: number
  localSteps: number
  serverSteps: number
  missingSteps: number
  recordPath: string
  /** A task can have a record here even if its code was never on this computer. */
  missingCopies?: Array<{ attemptId: string; attemptNo: number }>
  copies: Array<{ attemptId: string; attemptNo: number; path: string }>
}

export interface TeamTaskRecoveryList {
  rows: TeamTaskRecovery[]
  /** Files or copies we could not verify. An unreadable folder fails the whole inquiry. */
  unreadable: number
}

/** Only the running member can request this. It is never a task event or a delivery. */
export interface TeamTaskLocalResult {
  /** A new run tried to save an answer. Earlier runs simply have no file. */
  saveFailed?: true
  /** False only when the host has confirmed it no longer holds the original answer. */
  canRetrySave?: boolean
  reply: string | null
  /** Paths relative to the isolated copy at the end of the run. Null if unreadable. */
  changedFiles: string[] | null
  /** Earlier copies have no record of these. Neither list is part of a task event. */
  steps?: TeamTaskLocalStep[]
  tests?: TeamTaskTestResult[]
}

export interface TeamTaskLocalStep {
  requestId: string
  description: string
  action: 'tool_confirmation_allowed' | 'tool_confirmation_rejected' | 'tool_confirmation_timeout'
  at: number
}

export interface TeamTaskTestResult {
  command: string
  passed: boolean
}

export interface TeamTaskPerson {
  accountId: string
  /** Null while the server has given no name. An account's ID is never shown for one. */
  displayName: string | null
  isMe: boolean
}

/**
 * Whether the tasks of a project can be read and changed on this computer. A list without tasks
 * says that there are none only with `ready`. Whether the server can be reached is `connection`.
 */
export type TeamTaskAccess =
  | 'ready'
  /** The server does not have team tasks. */
  | 'unsupported'
  /** This computer is not let in yet, or has not received the project's key. */
  | 'waiting_key'
  /** The member is not in the project (any more). */
  | 'no_access'
  /** The project's keys are being renewed: reading works, changing waits. */
  | 'rekey_pending'
  /** The team or the project is being restored: reading works, changing waits. */
  | 'writes_paused'
  /** The history of the team or the project does not match; see the team's own `lockState`. */
  | 'locked'

export type TeamTaskLockReason =
  /** The server now shows other steps than those verified here before. */
  | 'fork'
  /** The server shows fewer steps than were verified here before. */
  | 'rollback'
  /** A step, its receipt, or the text it belongs to does not verify. */
  | 'invalid'
  /** What this computer kept about the task cannot be read. */
  | 'damaged'

/**
 * Why a task cannot be trusted on this computer. It stays readable as last verified, and nothing
 * can be done with it until `recheck` finds a history that continues the verified one.
 */
export interface TeamTaskLock {
  reason: TeamTaskLockReason
  /** The step it was found at. */
  seq: number | null
  detectedAt: number
}

export type TeamTaskReadState =
  | 'ready'
  /** Known from the server's list only, so there is no title yet. */
  | 'unread'
  /** Verified, but written with a key that this computer does not have. */
  | 'waiting_key'
  | 'locked'

export interface TeamTaskSummary extends TeamTaskRef {
  /** The number people call it by, such as #18. */
  shortNo: number
  read: TeamTaskReadState
  /** Null unless `read` is `ready`, or was before the task was locked. */
  title: string | null
  status: TeamTaskStatus
  priority: TeamTaskPriority
  creator: TeamTaskPerson
  assignee: TeamTaskPerson | null
  reviewer: TeamTaskPerson | null
  /** Changes with every step and every state of a run. Goes back with each command. */
  revision: number
  contentVersion: number
  attempt: TeamTaskAttempt | null
  latestDelivery: { deliveryId: string; deliveryNo: number; status: TeamTaskDeliveryStatus } | null
  /** An earlier run may still be going on somebody's computer. */
  stopUnconfirmed: boolean
  lock: TeamTaskLock | null
  /** Something the member did whose answer never came. */
  submission: TeamTaskSubmission | null
  createdAt: number
  updatedAt: number
}

export interface TeamTaskList {
  teamId: string
  projectId: string
  access: TeamTaskAccess
  connection: TeamConnection
  /** When the server last answered; null when it never has on this computer. */
  syncedAt: number | null
  tasks: TeamTaskSummary[]
  /** Goes back as `cursor` for the next page. */
  nextCursor: string | null
  /** Tasks the member created whose answer never came. They are not in `tasks`. */
  creating: TeamTaskSubmission[]
}

/**
 * A command that went out without an answer. It is never sent again on its own: this computer
 * looks for it in the task's steps when the server is back, and drops it once it is known to have
 * been taken or not. The member may send it again, which cannot do it twice.
 */
export interface TeamTaskSubmission extends TeamTaskRef {
  requestId: string
  command: TeamTaskCommand | 'create'
  state: 'sending' | 'unconfirmed'
  since: number
}

export interface TeamTaskRepository {
  repoId: string
  branch: string
  /** The full commit the work starts from. */
  baseCommit: string
}

/** What the task says. Encrypted for the project; the server never sees it. */
export interface TeamTaskContent {
  title: string
  description: string
  /** What counts as done. */
  acceptance: string | null
  /** A run needs exactly one. */
  repositories: TeamTaskRepository[]
  /** The most a run may do. The member can only choose less. */
  permission: TeamTaskPermission
  /** The version of the project's active resources the author worked with. */
  resourcesVersion: number | null
  relatedTaskId: string | null
}

export interface TeamTaskReason {
  code: TeamTaskReasonCode
  note: string | null
}

/** A verified step of the task, oldest first in `steps`. */
export interface TeamTaskStep {
  seq: number
  action: TeamTaskAction
  by: TeamTaskPerson
  /** When the server took it. */
  at: number
  assignee: TeamTaskPerson | null
  reviewer: TeamTaskPerson | null
  priority: TeamTaskPriority | null
  /** Null when none was given, or this computer cannot read it. */
  reason: TeamTaskReason | null
  attemptId: string | null
  deliveryId: string | null
}

export interface TeamTaskAttempt {
  attemptId: string
  attemptNo: number
  mode: TeamTaskAttemptMode
  by: TeamTaskPerson
  /** Others only learn who works on it, not on which of their computers. */
  place: 'this_computer' | 'my_other_computer' | 'other_member'
  status: TeamTaskAttemptStatus
  stopReason: TeamTaskStopReason | null
  startedAt: number | null
  endedAt: number | null
}

export interface TeamTaskDeliveredCommit {
  repoId: string
  branch: string
  commit: string
  /**
   * On a server the project's repository is registered with, and without credentials in it. Any
   * other that was delivered is null here.
   */
  pullRequestUrl: string | null
}

export interface TeamTaskDeliveryContent {
  summary: string
  tests: string | null
  unfinished: string | null
  repositories: TeamTaskDeliveredCommit[]
}

export interface TeamTaskReview {
  verdict: 'accepted' | 'returned'
  by: TeamTaskPerson
  at: number
  comment: string | null
}

export interface TeamTaskDelivery {
  deliveryId: string
  deliveryNo: number
  attemptId: string
  status: TeamTaskDeliveryStatus
  by: TeamTaskPerson
  at: number
  /** The member worked by hand. */
  manual: boolean
  /** Null while this computer cannot read it. */
  content: TeamTaskDeliveryContent | null
  review: TeamTaskReview | null
}

/** Whoever wrote, gave out or took the task has since lost the right to do so. */
export interface TeamTaskLostSource {
  seq: number
  action: TeamTaskAction
  by: TeamTaskPerson
}

/** What a member can do with a task. */
export const TEAM_TASK_COMMANDS = [
  'update_content',
  /** Give it to somebody, to somebody else, or back to nobody. */
  'assign',
  'claim',
  'reject',
  /** A lead stands in for somebody who lost the right to give out the task. */
  'reconfirm',
  'cancel',
  /** Run it on this computer. */
  'run',
  'start_manual',
  'finish_manual',
  /** Stop the run, on this computer or another of the member's. */
  'stop',
  'deliver',
  'review',
] as const
export type TeamTaskCommand = (typeof TEAM_TASK_COMMANDS)[number]

export interface TeamTaskDetail {
  access: TeamTaskAccess
  connection: TeamConnection
  /** When the server last answered about this task; null when it never has on this computer. */
  syncedAt: number | null
  task: TeamTaskSummary
  /** Null while this computer cannot read it. */
  content: TeamTaskContent | null
  steps: TeamTaskStep[]
  attempts: TeamTaskAttempt[]
  deliveries: TeamTaskDelivery[]
  /** With anything in it the task cannot run until a lead has confirmed it again. */
  lostSources: TeamTaskLostSource[]
  /** With `stopping`: what becomes of the task once the computer has stopped. */
  afterStop: {
    status: TeamTaskStatus
    assignee: TeamTaskPerson | null
    reviewer: TeamTaskPerson | null
  } | null
  /** What the member can do now. Empty while offline, locked or paused. */
  allowed: TeamTaskCommand[]
  assignedAt: number | null
  closedAt: number | null
}

export interface TeamTaskListInput {
  teamId: string
  projectId: string
  /** Only these; all of them when left out. */
  statuses?: TeamTaskStatus[]
  assigneeId?: string
  reviewerId?: string
  priority?: TeamTaskPriority
  cursor?: string
  /** At most and by default `TEAM_TASK_LIMITS.pageSize`. */
  limit?: number
}

// ---------------------------------------------------------------------------------------------
// Inbox and presence
// ---------------------------------------------------------------------------------------------

/** A task is listed once, under the first of these that applies. */
export const TEAM_TASK_INBOX_KINDS = [
  'stop_unconfirmed',
  'review_needed',
  'assigned_to_me',
  /** For leads: nobody has it, or its assignee has not begun for a day. */
  'unclaimed_lead_alert',
] as const
export type TeamTaskInboxKind = (typeof TEAM_TASK_INBOX_KINDS)[number]

export interface TeamTaskInboxItem extends TeamTaskRef {
  instanceId: string
  teamName: string
  /** Null while this computer cannot read it; `projectCode` always is there. */
  projectName: string | null
  projectCode: string
  shortNo: number
  title: string | null
  status: TeamTaskStatus
  priority: TeamTaskPriority
  kind: TeamTaskInboxKind
  updatedAt: number
}

export interface TeamTaskInbox {
  items: TeamTaskInboxItem[]
  /** Per server: `items` holds what it last said. */
  servers: Array<{
    instanceId: string
    connection: TeamConnection
    syncedAt: number | null
    updateRequired?: boolean
  }>
}

/** One line per member: which computers they have stays between them and the server. */
export interface TeamTaskPresence extends TeamTaskPerson {
  status: 'available' | 'busy' | 'unavailable'
  /** Whether one of their computers can run a task. Null with `unavailable`. */
  capability: 'isolated' | 'manual_only' | null
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

export interface TeamTaskCommandInput extends TeamTaskRef {
  /** The member shown when the window asked, checked again before signing. */
  myAccountId?: string
  /**
   * A new UUIDv4 for each thing the member does. A double click and another try after
   * `unconfirmed` give the same one, and it is done once.
   */
  requestId: string
  /** `revision` of the task as the window showed it. If it has changed since, nothing happens. */
  revision: number
}

export interface CreateTeamTaskInput {
  myAccountId?: string
  /** As in `TeamTaskCommandInput`. */
  requestId: string
  teamId: string
  projectId: string
  content: TeamTaskContent
  priority?: TeamTaskPriority
  /** Leads only, as is `reviewerId`. */
  assigneeId?: string | null
  reviewerId?: string | null
}

export interface UpdateTeamTaskInput extends TeamTaskCommandInput {
  content: TeamTaskContent
  priority?: TeamTaskPriority
}

export interface AssignTeamTaskInput extends TeamTaskCommandInput {
  /** Null puts it back for anyone to claim. */
  assigneeId: string | null
  /** Left out: the reviewer stays. A reviewer can be replaced but not taken away. */
  reviewerId?: string
  reason?: TeamTaskReason
  /** The lead has read that the last run may still be going. */
  confirmDuplicateRisk?: boolean
}

export interface RejectTeamTaskInput extends TeamTaskCommandInput {
  reason?: TeamTaskReason
}

export interface CancelTeamTaskInput extends TeamTaskCommandInput {
  reason?: TeamTaskReason
}

export interface ReconfirmTeamTaskInput extends TeamTaskCommandInput {
  reviewerId?: string
}

export interface TeamTaskDeliveryDraft {
  summary: string
  tests?: string | null
  unfinished?: string | null
  repositories?: TeamTaskDeliveredCommit[]
}

/** Something in a draft that stays on this computer. It has to go before the draft is sent. */
export interface TeamTaskDeliveryProblem {
  field: 'summary' | 'tests' | 'unfinished' | 'repositories'
  /** `link`: not on a server the project's repository is registered with, or with a credential. */
  kind: 'local_path' | 'credential' | 'link'
  /** Where it is in the field's text, or with `repositories` in the link of `index`. */
  start: number
  end: number
  index?: number
}

export interface DeliverTeamTaskInput extends TeamTaskCommandInput {
  attemptId: string
  draft: TeamTaskDeliveryDraft
}

export interface ReviewTeamTaskInput extends TeamTaskCommandInput {
  deliveryId: string
  verdict: 'accepted' | 'returned'
  comment?: string | null
}

export interface FinishManualTeamTaskInput extends TeamTaskCommandInput {
  attemptId: string
}

// ---------------------------------------------------------------------------------------------
// Running a task on this computer
// ---------------------------------------------------------------------------------------------

export interface PreviewTeamTaskRunInput extends TeamTaskRef {
  /** Left out: what the task asks for. */
  permission?: TeamTaskPermission
  /** One of this computer's own providers, used with the member's own key. */
  model?: { providerId: string; modelId: string }
}

/** Why a task cannot run here, most basic first. */
export const TEAM_TASK_RUN_PROBLEMS = [
  /** It is not this member's, or it is not waiting to be started. */
  'not_startable',
  'needs_reconfirm',
  /** `support` says why. The member can still do it by hand. */
  'manual_only',
  'computer_busy',
  /** The task names no repository, or more than one. */
  'repository_count',
  /** The project's repository has no folder on this computer; see `binding`. */
  'repository_unbound',
  /** The folder is of another repository, or its server is not allowed; see `binding`. */
  'repository_mismatch',
  'base_commit_missing',
  /** It has submodules, which a run would not get. The member can still do it by hand. */
  'repository_submodules',
  /** The project's active skills and prompts could not be read and verified just now. */
  'resources_unverified',
  'resource_withdrawn',
  'model_missing',
  'model_not_allowed',
  'permission_denied',
] as const
export type TeamTaskRunProblem = (typeof TEAM_TASK_RUN_PROBLEMS)[number]

export interface TeamTaskRunResource {
  resourceId: string
  scope: 'team' | 'project'
  kind: TeamResourceKind
  name: string
  /** The version the project has activated, which is the one a run loads. */
  version: number
  /** A later one that is published and not activated. */
  newerVersion: number | null
}

export interface TeamTaskModelChoice {
  providerId: string
  name: string
  /** Where the task and the code it needs go, such as `https://models.example.com`. */
  origin: string
  modelIds: string[]
  /** Null when it can be used. */
  unavailable: 'not_allowed' | 'no_key' | 'unsupported' | null
}

/** Everything the member confirms before a run starts. */
export interface TeamTaskRunPreview extends TeamTaskRef {
  /** Goes back to `startRun`, which only takes what was shown. */
  previewId: string
  revision: number
  problems: TeamTaskRunProblem[]
  support: TeamExecutionSupport
  /** What a run loads, where its requests go and what it may do. Null while that is unknown. */
  manifest: TeamExecutionManifest | null
  repository: (TeamTaskRepository & { binding: LocalRepoBindingRecord | null }) | null
  resources: TeamTaskRunResource[]
  models: TeamTaskModelChoice[]
  model: { providerId: string; modelId: string } | null
  /** `requested` is the task's, `chosen` the member's, `effective` what is left after all rules. */
  permission: {
    requested: TeamTaskPermission
    chosen: TeamTaskPermission
    effective: TeamPermissionLevel
  }
  expiresAt: number
}

export interface StartTeamTaskRunInput extends TeamTaskCommandInput {
  previewId: string
}

export type TeamTaskRunPhase =
  | 'starting'
  | 'running'
  /** `run.pendingConfirmations` holds what waits for an answer. */
  | 'awaiting_confirmation'
  /** The lease could not be renewed. No tool is allowed until it is, or the run is stopped. */
  | 'holding'
  | 'stopping'
  | 'stopped'
  /** The agent is done. The result waits for the member to check and send it. */
  | 'finished'
  | 'failed'

export interface TeamTaskLease {
  state: 'active' | 'retrying' | 'wrapping_up' | 'ended'
  /** When this computer stops the run unless the lease is renewed first. */
  stopsAt: number | null
  /** With `wrapping_up`: until when the member has to sign in to the company again. */
  graceEndsAt: number | null
}

/** A run of a team task on this computer. It is kept after its end until its worktree is removed. */
export interface TeamTaskRun extends TeamTaskRef {
  attemptId: string
  attemptNo: number
  /** Null until the isolated executor has it. */
  runId: string | null
  phase: TeamTaskRunPhase
  lease: TeamTaskLease
  /** Null before the start, and when the executor no longer knows the run. */
  run: TeamIsolatedRunSnapshot | null
  stopReason: TeamTaskStopReason | null
  /** False while the server has not heard that the run stopped. */
  stopConfirmed: boolean
  /** Local stop failed, possibly before the first executor snapshot. Cleared on app restart. */
  processesMayRemain?: true
  startedAt: number
  endedAt: number | null
}

export interface StopTeamTaskInput extends TeamTaskRef {
  attemptId: string
}

export interface AnswerTeamTaskConfirmationInput {
  runId: string
  /** `requestId` of the confirmation. */
  confirmationId: string
  decision: TeamToolConfirmationDecision
}

// ---------------------------------------------------------------------------------------------
// Between the window and the main process
// ---------------------------------------------------------------------------------------------

export interface ModelMember {
  teamId: string
  myAccountId: string
}

export interface ModelAddress {
  origin: string
  cidrs?: string[]
}
export interface ModelPolicy {
  policyVersion: number
  modelOrigins: ModelAddress[]
}
export interface OriginCheck {
  state: 'local' | 'private' | 'public' | 'unknown'
  suggested: string[]
}

/** Read again what is on the page. Also sent when a project opens or closes to this computer. */
export interface TeamTasksChange {
  policyChanged?: boolean
  teamId: string
  projectId: string
  /** Null when any task of the project may have changed. */
  taskIds: string[] | null
}

/** The account shown in the question. Only a signed-out server can have no account. */
export type TeamRemovalTarget =
  | (LeaveMembershipInput & { of: 'membership'; confirmedEmptyProjects: string[] })
  | { of: 'team'; teamId: string; instanceId: string; myAccountId: string }
  | { of: 'server'; instanceId: string; myAccountId: string | null }

export interface TeamTaskCopy {
  run: TeamTaskRun
  /** No copy yet while starting. A null inspection means the copy could not be read. */
  look?: { found: TeamWorktreeInspection | null }
}

export interface TeamDeletionReport {
  deleted: number
  kept: number
  unknown: number
  records: number
  trashFailed?: number
}

export type TeamRemovalOutcome =
  | { failure: 'changed' | 'notStopped' }
  | { answer: LeaveMembershipResult; report?: TeamDeletionReport }

/** Only the outcome survives the question, without team names, project IDs or paths. */
export interface TeamRemovalReceipt {
  previewId: string
  of: TeamRemovalTarget['of']
  status: 'done' | 'cleanupPending' | 'failed' | 'changed' | 'notStopped' | 'interrupted'
  report?: TeamDeletionReport
}

export interface TeamCopyFile {
  path: string
  bytes: number
  kind: 'text' | 'binary' | 'large'
  patch: string | null
}
export interface TeamCopyChanges {
  committed: TeamCopyFile[]
  pending: TeamCopyFile[]
  fileCount: number
  limited: boolean
  sensitive: boolean
  /** The exact bytes reviewed. Null when the complete patch would exceed a limit. */
  patch: ArrayBuffer | null
}
export interface InspectTaskCopy {
  runId: string
  /** A recovery read must not settle a run or forget a missing copy. */
  recovery?: LocalTaskProject & { taskId: string }
}
export type CopyRequest = Omit<LocalTaskAttempt, 'retrySave'>

/**
 * `window.kettu.teamTasks`, only on the desktop and only when team tasks are on. A command answers
 * with the task as it stands after it.
 */
export interface TeamTasksApi {
  copyChanges(input: CopyRequest): Promise<TeamTaskResult<TeamCopyChanges>>
  modelPolicy(
    input: ModelMember & { replace?: ModelPolicy },
  ): Promise<TeamTaskResult<ModelPolicy & { conflict?: true }>>
  inspectOrigin(input: ModelMember & { origin: string }): Promise<TeamTaskResult<OriginCheck>>
  /** Answers with what this computer has when the server cannot be reached. */
  list(input: TeamTaskListInput): Promise<TeamTaskResult<TeamTaskList>>
  get(input: TeamTaskRef): Promise<TeamTaskResult<TeamTaskDetail>>
  inbox(): Promise<TeamTaskResult<TeamTaskInbox>>
  presence(input: {
    teamId: string
    projectId: string
  }): Promise<TeamTaskResult<TeamTaskPresence[]>>

  create(input: CreateTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  updateContent(input: UpdateTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  assign(input: AssignTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  claim(input: TeamTaskCommandInput): Promise<TeamTaskResult<TeamTaskDetail>>
  reject(input: RejectTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  reconfirm(input: ReconfirmTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  cancel(input: CancelTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  startManual(input: TeamTaskCommandInput): Promise<TeamTaskResult<TeamTaskDetail>>
  finishManual(input: FinishManualTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  /** Finds what `deliver` would refuse, and sends nothing. */
  checkDelivery(
    input: TeamTaskRef & { draft: TeamTaskDeliveryDraft },
  ): Promise<TeamTaskResult<TeamTaskDeliveryProblem[]>>
  deliver(input: DeliverTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  review(input: ReviewTeamTaskInput): Promise<TeamTaskResult<TeamTaskDetail>>
  /** Reads a locked task from its first step again. The lock goes only if the history is right. */
  recheck(input: TeamTaskRef): Promise<TeamTaskResult<TeamTaskDetail>>

  /** Starts nothing and tells the server nothing. */
  previewRun(input: PreviewTeamTaskRunInput): Promise<TeamTaskResult<TeamTaskRunPreview>>
  startRun(input: StartTeamTaskRunInput): Promise<TeamTaskResult<TeamTaskRun>>
  /** The runs of this computer, newest first. */
  runs(): Promise<TeamTaskResult<TeamTaskRun[]>>
  /** Only this membership, including runs from earlier app sessions. */
  runsForLeave(input: MembershipScope): Promise<TeamTaskResult<TeamTaskRun[]>>
  previewRemoval(
    input: TeamRemovalTarget,
  ): Promise<TeamTaskResult<{ previewId: string; copies: TeamTaskCopy[] }>>
  finishRemoval(input: {
    previewId: string
    deletes: boolean
    acceptsLoss: boolean
  }): Promise<TeamTaskResult<TeamRemovalOutcome>>
  removalResults(): Promise<TeamTaskResult<TeamRemovalReceipt[]>>
  ackRemoval(input: { previewId: string }): Promise<TeamTaskResult>
  answerConfirmation(input: AnswerTeamTaskConfirmationInput): Promise<TeamTaskResult<void>>
  /** Always works for a run on this computer, with or without the server. */
  stop(input: StopTeamTaskInput): Promise<TeamTaskResult<void>>
  /** Older executors leave no result. */
  localResult(input: LocalTaskAttempt): Promise<TeamTaskResult<TeamTaskLocalResult | null>>
  /** Read only. Neither rechecks a lock nor resumes a run. */
  recoveryCopies(
    input: LocalTaskProject & { includeMissing?: boolean },
  ): Promise<TeamTaskResult<TeamTaskRecoveryList>>
  inspectWorktree(input: InspectTaskCopy): Promise<TeamTaskResult<TeamWorktreeInspection>>
  /** Shows a run's worktree in the file manager. */
  openWorktree(input: { runId: string }): Promise<TeamTaskResult<void>>
  /** Deletes the worktree of a run that is over, with the changes in it that were not pushed. */
  removeWorktree(input: {
    runId: string
    expectedDigest?: string
  }): Promise<TeamTaskResult<void | { recordPending: true }>>

  onChanged(listener: (change: TeamTasksChange) => void): () => void
  onRunChanged(listener: (run: TeamTaskRun) => void): () => void
}

export const TEAM_TASK_CHANNELS = {
  list: 'team-tasks:list',
  get: 'team-tasks:get',
  inbox: 'team-tasks:inbox',
  presence: 'team-tasks:presence',
  create: 'team-tasks:create',
  updateContent: 'team-tasks:update-content',
  assign: 'team-tasks:assign',
  claim: 'team-tasks:claim',
  reject: 'team-tasks:reject',
  reconfirm: 'team-tasks:reconfirm',
  cancel: 'team-tasks:cancel',
  startManual: 'team-tasks:start-manual',
  finishManual: 'team-tasks:finish-manual',
  checkDelivery: 'team-tasks:check-delivery',
  deliver: 'team-tasks:deliver',
  review: 'team-tasks:review',
  recheck: 'team-tasks:recheck',
  previewRun: 'team-tasks:preview-run',
  startRun: 'team-tasks:start-run',
  runs: 'team-tasks:runs',
  runsForLeave: 'team-tasks:runs-for-leave',
  previewRemoval: 'team-tasks:preview-removal',
  finishRemoval: 'team-tasks:finish-removal',
  removalResults: 'team-tasks:removal-results',
  ackRemoval: 'team-tasks:ack-removal',
  answerConfirmation: 'team-tasks:answer-confirmation',
  stop: 'team-tasks:stop',
  inspectWorktree: 'team-tasks:inspect-worktree',
  modelPolicy: 'team-tasks:model-policy',
  inspectOrigin: 'team-tasks:inspect-origin',
  copyChanges: 'team-tasks:copy-changes',
  localResult: 'team-tasks:local-result',
  recoveryCopies: 'team-tasks:recovery-copies',
  openWorktree: 'team-tasks:open-worktree',
  removeWorktree: 'team-tasks:remove-worktree',
} as const satisfies Record<TeamTaskMethod, `team-tasks:${string}`>

export type TeamTaskMethod = Exclude<keyof TeamTasksApi, 'onChanged' | 'onRunChanged'>

/** What each channel takes and answers with, for `IpcInvokeContract`. */
export type TeamTaskInvokeContract = {
  [M in TeamTaskMethod as (typeof TEAM_TASK_CHANNELS)[M]]: {
    args: Parameters<TeamTasksApi[M]>
    result: Awaited<ReturnType<TeamTasksApi[M]>>
  }
}

/** From the main process to every window of this computer. */
export interface TeamTaskEventContract {
  'team-tasks:changed': TeamTasksChange
  'team-tasks:run-changed': TeamTaskRun
}
