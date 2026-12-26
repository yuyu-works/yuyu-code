// The server's routes for team tasks, and what they answer. The steps of a task prove themselves;
// everything else here is the server's word, so its shape is checked before anything is made of it:
// an ID ends up in a file name, a status in a window.

import type { Signed } from '@shared/team-crypto/suite'
import {
  TEAM_TASK_ATTEMPT_STATUSES,
  TEAM_TASK_INBOX_KINDS,
  TEAM_TASK_PRIORITIES,
  TEAM_TASK_STATUSES,
  TEAM_TASK_STOP_REASONS,
  type TeamTaskAttemptMode,
  type TeamTaskAttemptStatus,
  type TeamTaskDeliveryStatus,
  type TeamTaskInboxItem,
  type TeamTaskPresence,
  type TeamTaskPriority,
  type TeamTaskRef,
  type TeamTaskStatus,
  type TeamTaskStopReason,
} from '@shared/teams'
import { TeamHttpClient, type TeamHttpResult } from '../teams/http'
import type { TeamListVersions, TeamTransportContext } from '../teams/manager'
import type { TaskObjectRecord } from './history'

export interface ServerAttempt {
  attemptId: string
  attemptNo: number
  mode: TeamTaskAttemptMode
  /** Null in a list, where only the device is given. */
  accountId: string | null
  deviceId: string | null
  status: TeamTaskAttemptStatus
  stopReason: TeamTaskStopReason | null
  startedAt: number | null
  endedAt: number | null
}

export interface ServerDelivery {
  deliveryId: string
  deliveryNo: number
  status: TeamTaskDeliveryStatus
}

/** A task as a list shows it. */
export interface ServerRow {
  taskId: string
  shortNo: number
  status: TeamTaskStatus
  priority: TeamTaskPriority
  creatorId: string
  assigneeId: string | null
  reviewerId: string | null
  contentVersion: number
  assignmentGen: number
  revision: number
  createdAt: number
  updatedAt: number
  attempt: ServerAttempt | null
  delivery: ServerDelivery | null
}

/** A task as its own route shows it. */
export interface ServerTask extends ServerRow {
  stopUnconfirmed: boolean
  cancelRequested: boolean
  pendingAssigneeId: string | null
  pendingReviewerId: string | null
  stopTarget: TeamTaskStatus | null
  assignedAt: number | null
  closedAt: number | null
  attempts: ServerAttempt[]
  deliveries: ServerDelivery[]
}

export interface ServerStep extends Signed {
  receipt: Uint8Array
  at: number
}

export interface ServerDetail {
  task: ServerTask
  content: TaskObjectRecord & { version: number }
  steps: ServerStep[]
}

export interface ServerLease {
  expiresAt: number | null
  reauthRequired: boolean
  graceEndsAt: number | null
  /** Which versions of the project's lists are the newest, for the run to notice another one. */
  latest: TeamListVersions
}

/** A run that the server lets this computer begin. */
export interface ServerStart {
  attemptNo: number
  leaseGen: number
  leaseExpiresAt: number
}

/** What a team sees of one of its computers. */
export interface DeviceStanding {
  state: 'available' | 'busy'
  capability: 'isolated' | 'manual_only'
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const MODES = ['agent', 'manual'] as const
const DELIVERY_STATUSES = ['pending_review', 'accepted', 'returned'] as const
const PRESENCE = ['available', 'busy', 'unavailable'] as const
const CAPABILITIES = ['isolated', 'manual_only'] as const

class UnexpectedAnswer extends Error {}

type Json = Record<string, unknown>
function json(value: unknown): Json {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Json
  throw new UnexpectedAnswer('object')
}
function id(value: unknown): string {
  if (typeof value === 'string' && UUID.test(value)) return value
  throw new UnexpectedAnswer('id')
}
function int(value: unknown, min = 0): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min) return value
  throw new UnexpectedAnswer('number')
}
function time(value: unknown): number {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  if (Number.isFinite(ms)) return ms
  throw new UnexpectedAnswer('time')
}
function text(value: unknown): string {
  if (typeof value === 'string') return value
  throw new UnexpectedAnswer('text')
}
function binary(value: unknown): Uint8Array {
  if (typeof value === 'string' && BASE64.test(value)) return Buffer.from(value, 'base64')
  throw new UnexpectedAnswer('base64')
}
function oneOf<T extends string | number>(values: readonly T[], value: unknown): T {
  if ((values as readonly unknown[]).includes(value)) return value as T
  throw new UnexpectedAnswer('value')
}
function optional<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === undefined || value === null ? null : read(value)
}
/** The server may write an empty list as null. */
function list<T>(value: unknown, read: (value: unknown) => T): T[] {
  if (value === null) return []
  if (Array.isArray(value)) return value.map(read)
  throw new UnexpectedAnswer('list')
}
const status = (value: unknown) => oneOf(TEAM_TASK_STATUSES, value)

function readAttempt(value: unknown): ServerAttempt {
  const v = json(value)
  return {
    attemptId: id(v.id),
    attemptNo: int(v.attemptNo, 1),
    mode: oneOf(MODES, v.mode),
    accountId: optional(v.assigneeId, id),
    deviceId: optional(v.deviceId, id),
    status: oneOf(TEAM_TASK_ATTEMPT_STATUSES, v.status),
    stopReason: optional(v.stopReason, (r) => oneOf(TEAM_TASK_STOP_REASONS, r)),
    startedAt: optional(v.startedAt, time),
    endedAt: optional(v.endedAt, time),
  }
}

function readDelivery(value: unknown): ServerDelivery {
  const v = json(value)
  return {
    deliveryId: id(v.id),
    deliveryNo: int(v.deliveryNo, 1),
    status: oneOf(DELIVERY_STATUSES, v.status),
  }
}

function readRow(value: unknown): ServerRow {
  const v = json(value)
  return {
    taskId: id(v.id),
    shortNo: int(v.shortNo, 1),
    status: status(v.status),
    priority: oneOf(TEAM_TASK_PRIORITIES, v.priority),
    creatorId: id(v.creatorId),
    assigneeId: optional(v.assigneeId, id),
    reviewerId: optional(v.reviewerId, id),
    contentVersion: int(v.contentVersion, 1),
    assignmentGen: int(v.assignmentGen, 1),
    revision: int(v.revision, 1),
    createdAt: time(v.createdAt),
    updatedAt: time(v.updatedAt),
    attempt: optional(v.activeAttempt, readAttempt),
    delivery: optional(v.latestDelivery, readDelivery),
  }
}

function readTask(task: unknown, attempts: unknown, deliveries: unknown): ServerTask {
  const v = json(task)
  const active = optional(v.activeAttemptId, id)
  const tries = list(attempts, readAttempt)
  const sent = list(deliveries, readDelivery)
  return {
    ...readRow(v),
    attempt: tries.find((a) => a.attemptId === active) ?? null,
    delivery: sent.at(-1) ?? null,
    stopUnconfirmed: v.stopUnconfirmed === true,
    cancelRequested: v.cancelRequested === true,
    pendingAssigneeId: optional(v.pendingAssigneeId, id),
    pendingReviewerId: optional(v.pendingReviewerId, id),
    stopTarget: optional(v.stopTargetStatus, status),
    assignedAt: optional(v.assignedAt, time),
    closedAt: optional(v.closedAt, time),
    attempts: tries,
    deliveries: sent,
  }
}

function readObject(value: unknown): TaskObjectRecord & { version: number } {
  const v = json(value)
  return {
    version: int(v.version, 1),
    header: binary(v.header),
    ciphertext: binary(v.ciphertext),
    signature: binary(v.signature),
  }
}

function readDetail(value: Json): ServerDetail {
  return {
    task: readTask(value.task, value.attempts, value.deliveries),
    content: readObject(value.content),
    steps: list(value.events, (event) => {
      const v = json(event)
      return {
        body: binary(v.body),
        signature: binary(v.signature),
        receipt: binary(v.receipt),
        at: time(v.createdAt),
      }
    }),
  }
}

function readLease(value: Json): ServerLease {
  const withdrawals = optional(value.latestWithdrawalDigests, json) ?? {}
  const version = (list: unknown) => optional(list, (v) => int(json(v).version, 1)) ?? 0
  return {
    expiresAt: optional(value.leaseExpiresAt, time),
    reauthRequired: value.reauthRequired === true,
    graceEndsAt: optional(value.graceEndsAt, time),
    latest: {
      activations: int(value.latestActivationVersion),
      teamWithdrawals: version(withdrawals.team),
      projectWithdrawals: version(withdrawals.project),
    },
  }
}

export interface TaskPage {
  rows: ServerRow[]
  nextCursor: string | null
}
export interface TaskFilter {
  statuses?: TeamTaskStatus[]
  assigneeId?: string
  reviewerId?: string
  priority?: TeamTaskPriority
  cursor?: string
  limit?: number
}
export type InboxRow = Omit<TeamTaskInboxItem, 'instanceId' | 'projectName' | 'title'> & {
  revision: number
}
export type PresenceRow = Pick<TeamTaskPresence, 'accountId' | 'status' | 'capability'>
export interface PollAnswer {
  cursor: number
  reset: boolean
  changes: Array<{ projectId: string; taskId: string }>
}

/** A write as it is sent, and sent again: the server knows it by its key and its bytes. */
export interface TaskWrite {
  method: 'POST' | 'PUT'
  path: string
  key: string
  body: string
}

export const projectPath = (teamId: string, projectId: string) =>
  `/api/v1/teams/${teamId}/projects/${projectId}`
export const taskPath = (ref: TeamTaskRef) =>
  `${projectPath(ref.teamId, ref.projectId)}/tasks/${ref.taskId}`

const POLL_WAIT_SECONDS = 50

export class TaskHttpClient extends TeamHttpClient {
  /** The shared client keeps only the JSON error. A gateway may send just Retry-After. */
  static forTitles({ origin, bearer, fetcher }: TeamTransportContext): TaskHttpClient {
    return new TaskHttpClient(origin, bearer, async (url, init) => {
      const response = await fetcher(url, init)
      if (response.status !== 429) return response
      const header = response.headers.get('Retry-After')
      const seconds = Number(header)
      if (!header || !Number.isSafeInteger(seconds) || seconds <= 0) return response
      return Response.json({ error: 'rate_limited', retryAfter: seconds }, { status: 429 })
    })
  }

  private async ask<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body: unknown,
    read: (value: Json) => T,
    extra?: { headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<TeamHttpResult<T>> {
    const res = await this.request<Json>(method, path, body, {}, extra)
    if (!res.ok) return res
    try {
      return { ...res, data: read(res.data) }
    } catch (error) {
      if (!(error instanceof UnexpectedAnswer)) throw error
      const message = `Unexpected answer: ${error.message}`
      return {
        ok: false,
        status: res.status,
        errorCode: 'bad_answer',
        fromServer: false,
        message,
      }
    }
  }

  queryTasks(
    teamId: string,
    projectId: string,
    filter: TaskFilter,
  ): Promise<TeamHttpResult<TaskPage>> {
    return this.ask('POST', `${projectPath(teamId, projectId)}/tasks/query`, filter, (v) => ({
      rows: list(v.tasks, readRow),
      nextCursor: optional(v.nextCursor, text),
    }))
  }

  getTask(ref: TeamTaskRef): Promise<TeamHttpResult<ServerDetail>> {
    return this.ask('GET', taskPath(ref), undefined, readDetail)
  }

  readTasks(teamId: string, projectId: string, taskIds: string[]) {
    const tasks = taskIds.map((taskId) => ({ projectId, taskId }))
    return this.ask('POST', `/api/v1/teams/${teamId}/tasks/read`, { tasks }, (answer) => {
      const found = new Map<string, ServerDetail>()
      // Missing tasks have no placeholder. A malformed item must not hide the others either.
      for (const item of list(answer.tasks, (value) => value)) {
        try {
          const value = json(item)
          const taskId = id(json(value.task).id)
          if (value.projectId === projectId && taskIds.includes(taskId)) {
            found.set(taskId, readDetail(value))
          }
        } catch (error) {
          if (!(error instanceof UnexpectedAnswer)) throw error
        }
      }
      return found
    })
  }

  /** The text that a step points to. */
  getObject(ref: TeamTaskRef, seq: number): Promise<TeamHttpResult<TaskObjectRecord>> {
    return this.ask('GET', `${taskPath(ref)}/events/${seq}/object`, undefined, readObject)
  }

  write(write: TaskWrite): Promise<TeamHttpResult<Json>> {
    const headers = { 'idempotency-key': write.key }
    return this.ask(write.method, write.path, write.body, json, { headers })
  }

  startAttempt({ method, path, body, key }: TaskWrite): Promise<TeamHttpResult<ServerStart>> {
    const read = (v: Json) => ({
      attemptNo: int(v.attemptNo, 1),
      leaseGen: int(v.leaseGen, 1),
      leaseExpiresAt: time(v.leaseExpiresAt),
    })
    return this.ask(method, path, body, read, { headers: { 'idempotency-key': key } })
  }

  /** Only the member's own session, and the computer's proof that it is the one that runs it. */
  renewLease(path: string, body: string, proof: Record<string, string>, timeoutMs: number) {
    return this.ask('POST', path, body, readLease, { headers: proof, timeoutMs })
  }

  /** The same for reports, whose answers say no more than that they were taken. */
  report(path: string, body: string, proof: Record<string, string> = {}) {
    return this.ask('POST', path, body, json, { headers: proof })
  }

  poll(teamId: string, cursor: number, signal: AbortSignal): Promise<TeamHttpResult<PollAnswer>> {
    return this.ask(
      'POST',
      `/api/v1/teams/${teamId}/poll`,
      { cursor, waitSeconds: POLL_WAIT_SECONDS },
      (v) => ({
        cursor: int(v.cursor),
        reset: v.reset === true,
        changes: list(v.changes, (change) => {
          const c = json(change)
          return { projectId: id(c.projectId), taskId: id(c.taskId) }
        }),
      }),
      { signal, timeoutMs: (POLL_WAIT_SECONDS + 15) * 1000 },
    )
  }

  inbox(limit: number): Promise<TeamHttpResult<InboxRow[]>> {
    return this.ask('POST', '/api/v1/teams/inbox', { limit }, (answer) =>
      list(answer.items, (item) => {
        const v = json(item)
        return {
          teamId: id(v.teamId),
          teamName: text(v.teamName),
          projectId: id(v.projectId),
          projectCode: text(v.projectCode),
          taskId: id(v.taskId),
          shortNo: int(v.shortNo, 1),
          status: status(v.status),
          priority: oneOf(TEAM_TASK_PRIORITIES, v.priority),
          kind: oneOf(TEAM_TASK_INBOX_KINDS, v.kind),
          revision: optional(v.revision, (n) => int(n, 1)) ?? 1,
          updatedAt: time(v.updatedAt),
        }
      }),
    )
  }

  readPresence(teamId: string, projectId: string): Promise<TeamHttpResult<PresenceRow[]>> {
    return this.ask('GET', `${projectPath(teamId, projectId)}/presence`, undefined, (answer) =>
      list(answer.members, (member) => {
        const v = json(member)
        return {
          accountId: id(v.accountId),
          status: oneOf(PRESENCE, v.status),
          capability: optional(v.capability, (c) => oneOf(CAPABILITIES, c)),
        }
      }),
    )
  }

  sendPresence(
    teamId: string,
    deviceId: string,
    body: DeviceStanding,
  ): Promise<TeamHttpResult<Json>> {
    return this.ask('POST', `/api/v1/teams/${teamId}/devices/${deviceId}/presence`, body, json)
  }
}
