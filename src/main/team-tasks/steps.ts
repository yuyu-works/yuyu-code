// What each thing a member does adds to a task: the step to sign, the text it points to, and the
// request that carries both.

import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { objectDigest } from '@shared/team-crypto/object'
import {
  sealTaskObject,
  signTaskEvent,
  TaskAction,
  taskEventHash,
  type TaskEvent,
} from '@shared/team-crypto/tasks'
import {
  fromBase64,
  generateUuidV4,
  TEAM_TASK_DEFAULT_PRIORITY,
  toBase64,
  uuidToBytes,
  type AssignTeamTaskInput,
  type CreateTeamTaskInput,
  type DeliverTeamTaskInput,
  type FinishManualTeamTaskInput,
  type ReconfirmTeamTaskInput,
  type ReviewTeamTaskInput,
  type TeamTaskErrorCode,
  type TeamTaskReason,
  type TeamTaskRef,
  type UpdateTeamTaskInput,
} from '@shared/teams'
import {
  encodeTaskPayload,
  type TaskPayloads,
  type TaskPayloadType,
} from '@shared/teams/task-payloads'
import type { TeamProjectScope } from '../teams/manager'
import { generationAfter, type TaskHistory } from './history'
import { projectPath, taskPath, type ServerTask, type TaskWrite } from './http'
import { hexId, type TaskStanding } from './view'

type Json = Record<string, unknown>

export interface StepPlan {
  action: number
  fields?: Partial<TaskEvent>
  text?: {
    [T in TaskPayloadType]: { type: T; id: string; version: number; value: TaskPayloads[T] }
  }[TaskPayloadType]
  method?: 'PUT'
  /** After the path of the task, or of the project's tasks for a new one. */
  route: string
  body(event: Json, object: Json | undefined): Json
}
type Planned = StepPlan | TeamTaskErrorCode

const people = (assigneeId?: string | null, reviewerId?: string | null) => ({
  ...(assigneeId ? { assigneeId } : {}),
  ...(reviewerId ? { reviewerId } : {}),
})
const signedPeople = (assigneeId?: string | null, reviewerId?: string | null) => ({
  ...(assigneeId ? { assignee: uuidToBytes(assigneeId) } : {}),
  ...(reviewerId ? { reviewer: uuidToBytes(reviewerId) } : {}),
})
const reasonText = (value: TeamTaskReason | undefined): StepPlan['text'] =>
  value && { type: 17, id: generateUuidV4(), version: 1, value }

export function planCreate(input: CreateTeamTaskInput, taskId: string): StepPlan {
  const { content, priority = TEAM_TASK_DEFAULT_PRIORITY, assigneeId, reviewerId } = input
  return {
    action: TaskAction.create,
    fields: { priority, ...signedPeople(assigneeId, reviewerId) },
    text: { type: 16, id: taskId, version: 1, value: content },
    route: '',
    body: (event, object) => ({
      ...{ id: taskId, priority },
      ...people(assigneeId, reviewerId),
      ...{ event, object },
    }),
  }
}

export function planUpdate(
  { content, priority, taskId, revision }: UpdateTeamTaskInput,
  { history }: TaskStanding,
): StepPlan {
  return {
    action: TaskAction.updateContent,
    fields: { ...(priority ? { priority } : {}) },
    text: { type: 16, id: taskId, version: history.content.version + 1, value: content },
    method: 'PUT',
    route: '/content',
    body: (event, object) => ({ expectedRevision: revision, event, object }),
  }
}

export function planAssign(
  { assigneeId, reviewerId, reason, confirmDuplicateRisk, revision }: AssignTeamTaskInput,
  { server: { status } }: TaskStanding,
): Planned {
  if (!assigneeId && (status === 'unclaimed' || reviewerId)) return 'invalid_input'
  if (status === 'lost' && !confirmDuplicateRisk) return 'duplicate_risk'
  // The server refuses a warning where there is nothing to warn of.
  const risky =
    confirmDuplicateRisk === true && ['lost', 'running', 'awaiting_approval'].includes(status)
  const { assign, reassign, release } = TaskAction
  const text = reasonText(reason)
  return {
    action: status === 'unclaimed' ? assign : assigneeId ? reassign : release,
    fields: {
      ...signedPeople(assigneeId, reviewerId),
      ...(risky ? { confirmDuplicateRisk: true } : {}),
    },
    ...(text ? { text } : {}),
    route: '/assign',
    body: (event, object) => ({
      expectedRevision: revision,
      ...people(assigneeId, reviewerId),
      ...(risky ? { confirmDuplicateRisk: true } : {}),
      event,
      reasonObject: object && { id: text!.id, ...object },
    }),
  }
}

export function planClaim(revision: number, { scope }: TaskStanding): StepPlan {
  return {
    action: TaskAction.claim,
    fields: signedPeople(scope.account.accountId),
    route: '/claim',
    body: (event) => ({ expectedRevision: revision, event }),
  }
}

export function planEnd(
  command: 'reject' | 'cancel',
  { revision, reason }: { revision: number; reason?: TeamTaskReason },
): StepPlan {
  const text = reasonText(reason)
  return {
    action: TaskAction[command],
    ...(text ? { text } : {}),
    route: `/${command}`,
    body: (event, object) => ({
      expectedRevision: revision,
      event,
      reasonObject: object && { id: text!.id, ...object },
    }),
  }
}

/** A lead's own word for what the task says and who has it, in place of those who gave theirs. */
export function planReconfirm(
  { reviewerId, revision }: ReconfirmTeamTaskInput,
  { history, server: { assigneeId } }: TaskStanding,
): Planned {
  // The lead saw whom the server names, and must not sign for somebody nobody gave it to.
  if (assigneeId && hexId(assigneeId) !== history.assignee) return 'service'
  return {
    action: TaskAction.reconfirm,
    fields: { contentDigest: history.content.digest, ...signedPeople(assigneeId, reviewerId) },
    route: '/reconfirm',
    body: (event) => ({ expectedRevision: revision, ...people(null, reviewerId), event }),
  }
}

export function planStartManual(revision: number, { server }: TaskStanding): StepPlan {
  const id = generateUuidV4()
  return {
    action: TaskAction.startManual,
    fields: { attempt: uuidToBytes(id) },
    route: '/attempts',
    body: (manualEvent) => ({
      ...{ id, mode: 'manual' },
      expectedRevision: revision,
      expectedAssignmentGen: server.assignmentGen,
      manualEvent,
    }),
  }
}

export function planFinishManual(
  { attemptId, revision }: FinishManualTeamTaskInput,
  { server }: TaskStanding,
): Planned {
  if (server.attempt?.attemptId !== attemptId) return 'attempt_ended'
  return {
    action: TaskAction.finishManual,
    fields: { attempt: uuidToBytes(attemptId) },
    route: `/attempts/${attemptId}/finish-manual`,
    body: (event) => ({ expectedRevision: revision, event }),
  }
}

export function planDeliver(
  { attemptId, revision, draft }: DeliverTeamTaskInput,
  { server: { attempt }, history }: TaskStanding,
): Planned {
  if (attempt?.attemptId !== attemptId) return 'attempt_ended'
  const id = generateUuidV4()
  const { summary, tests = null, unfinished = null, repositories = [] } = draft
  const value = {
    ...{ attemptNo: attempt.attemptNo, summary, tests, unfinished, repositories },
    manual: history.manualAttempts.has(hexId(attemptId)),
  }
  return {
    action: TaskAction.deliver,
    fields: { attempt: uuidToBytes(attemptId) },
    text: { type: 18, id, version: 1, value },
    route: '/deliveries',
    body: (event, object) => ({ id, attemptId, expectedRevision: revision, event, object }),
  }
}

export function planReview(
  { deliveryId, verdict, comment = null, revision }: ReviewTeamTaskInput,
  { history }: TaskStanding,
): Planned {
  if (hexId(deliveryId) !== history.openDelivery) return 'task_changed'
  const id = generateUuidV4()
  const accepted = verdict === 'accepted'
  return {
    action: accepted ? TaskAction.accept : TaskAction.return,
    fields: { delivery: uuidToBytes(deliveryId) },
    text: { type: 19, id, version: 1, value: { deliveryId, verdict, comment } },
    route: '/review',
    body: (event, object) => ({
      ...{ deliveryId, decision: accepted ? 'accept' : 'return' },
      ...{ expectedRevision: revision, event },
      reviewObject: { id, ...object },
    }),
  }
}

/** Signs a step at the newest heads, after the task's last one, and what it says with it. */
export function signStep(
  scope: TeamProjectScope,
  ref: TeamTaskRef,
  before: { history: TaskHistory; server: ServerTask } | null,
  plan: StepPlan,
  now: number,
): { write: TaskWrite; step: { seq: number; hash: string } } {
  const { newestTeam: team, newestProject: project } = scope.chains!
  const device = scope.device!
  const author = uuidToBytes(device.deviceId)
  const seed = fromBase64(device.seedB64)
  const key = fromBase64(scope.keys[String(project.epoch)]!)
  try {
    const { text } = plan
    const sealed =
      text &&
      sealTaskObject(
        { type: text.type, id: uuidToBytes(text.id), version: text.version },
        project,
        team,
        author,
        seed,
        key,
        encodeTaskPayload(text.type, text.value),
      )
    const last = before?.history.steps.at(-1)?.head
    const { instance, team: teamBytes, project: projectBytes } = project
    const { body, signature } = signTaskEvent(
      {
        ...{ instance, team: teamBytes, project: projectBytes! },
        task: uuidToBytes(ref.taskId),
        seq: (last?.[0] ?? 0) + 1,
        ...(last ? { previous: last[1] } : {}),
        action: plan.action,
        expectedRevision: before?.server.revision ?? 0,
        assignmentGen: before ? generationAfter(plan.action, before.server.assignmentGen) : 1,
        author,
        teamHead: team.head!,
        projectHead: project.head!,
        ...(text && sealed
          ? {
              object: {
                type: text.type,
                id: uuidToBytes(text.id),
                version: text.version,
                digest: objectDigest(sealed.body, sealed.ciphertext),
              },
            }
          : {}),
        time: Math.floor(now / 1000),
        ...plan.fields,
      },
      seed,
    )
    const event = { body: toBase64(body), signature: toBase64(signature) }
    const object = sealed && {
      header: toBase64(sealed.body),
      ciphertext: toBase64(sealed.ciphertext),
      signature: toBase64(sealed.signature),
    }
    const path = before ? taskPath(ref) : `${projectPath(ref.teamId, ref.projectId)}/tasks`
    return {
      write: {
        method: plan.method ?? 'POST',
        path: `${path}${plan.route}`,
        key: generateUuidV4(),
        body: JSON.stringify(plan.body(event, object)),
      },
      step: { seq: (last?.[0] ?? 0) + 1, hash: hex(taskEventHash(body)) },
    }
  } finally {
    seed.fill(0)
    key.fill(0)
  }
}
