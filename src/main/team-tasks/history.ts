// The signed steps of one task, replayed. The server puts them in order and passes them on, so each
// is checked against the team and the project as they were at the heads it names, and against the
// steps before it.

import { equalBytes } from '@noble/ciphers/utils.js'
import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { check, ProtocolError } from '@shared/team-crypto/cbor'
import { lead, type State } from '@shared/team-crypto/chain'
import type { Head, Signed } from '@shared/team-crypto/suite'
import {
  openTaskObject,
  parseTaskEvent,
  receiveTaskEvent,
  TaskAction,
  TaskObject,
  taskAuthorStillValid,
  taskEventHash,
  verifyTaskObject,
  type TaskEvent,
} from '@shared/team-crypto/tasks'
import { decodeTaskPayload, type TaskPayloads } from '@shared/teams/task-payloads'

/** The verified states of a team and one of its projects, by sequence number. */
export interface ScopeStates {
  team: ReadonlyMap<number, State>
  project: ReadonlyMap<number, State>
}

export interface TaskStep {
  event: TaskEvent
  head: Head
  /** Whose device signed it, in hex like the IDs below. */
  account: string
}

/** What the steps of a task add up to. */
export interface TaskHistory {
  steps: readonly TaskStep[]
  /** The server is at least this far: runs and the server's own changes move both on unsigned. */
  revision: number
  generation: number
  creator: string
  assignee: string | null
  /** Who may be the reviewer: one named while a run is being stopped only takes over after it. */
  reviewers: readonly string[]
  content: { version: number; digest: Uint8Array }
  /** Sent and not reviewed. */
  openDelivery: string | null
  deliveries: ReadonlySet<string>
  /** Attempts by hand and whose they are. The server alone knows of those of an agent. */
  manualAttempts: ReadonlyMap<string, string>
  accepted: boolean
}

const raisesGeneration = new Set<number>([
  TaskAction.updateContent,
  TaskAction.assign,
  TaskAction.claim,
  TaskAction.reassign,
  TaskAction.return,
  TaskAction.release,
  TaskAction.reconfirm,
])
/** The assignment's generation once this step is taken. */
export function generationAfter(action: number, now: number): number {
  return raisesGeneration.has(action) ? now + 1 : now
}

/** Adds a step whose signature is known to be good. `leads`: its author led the project then. */
function follow(before: TaskHistory | null, step: TaskStep, leads: boolean): TaskHistory {
  const { event, account } = step
  const assignee = event.assignee ? hex(event.assignee) : null
  const reviewer = event.reviewer ? hex(event.reviewer) : null
  const content = event.object && { version: event.object.version, digest: event.object.digest }
  if (!before) {
    check(event.action === TaskAction.create && content, 'chain_conflict')
    return {
      steps: [step],
      revision: 1,
      generation: 1,
      creator: account,
      assignee,
      reviewers: reviewer ? [reviewer] : [],
      content,
      openDelivery: null,
      deliveries: new Set(),
      manualAttempts: new Map(),
      accepted: false,
    }
  }
  const last = before.steps.at(-1)!
  check(
    !before.accepted &&
      event.teamHead[0] >= last.event.teamHead[0] &&
      event.projectHead[0] >= last.event.projectHead[0] &&
      event.expectedRevision >= before.revision &&
      event.assignmentGen >= generationAfter(event.action, before.generation),
    'chain_conflict',
  )
  const after: TaskHistory = {
    ...before,
    steps: [...before.steps, step],
    revision: event.expectedRevision + 1,
    generation: event.assignmentGen,
  }
  const attempt = event.attempt && hex(event.attempt)
  switch (event.action) {
    case TaskAction.updateContent:
      check(content && content.version === before.content.version + 1, 'chain_conflict')
      check(leads || account === before.creator, 'commit_forbidden')
      return { ...after, content }
    case TaskAction.assign:
      return { ...after, assignee, reviewers: reviewer ? [reviewer] : before.reviewers }
    case TaskAction.claim:
      return { ...after, assignee }
    case TaskAction.reassign:
      return {
        ...after,
        assignee,
        reviewers: reviewer ? [...before.reviewers, reviewer] : before.reviewers,
      }
    case TaskAction.reject:
      check(account === before.assignee, 'commit_forbidden')
      return { ...after, assignee: null }
    case TaskAction.release:
      return { ...after, assignee: null }
    case TaskAction.reconfirm:
      check(
        equalBytes(event.contentDigest!, before.content.digest) &&
          (!assignee || assignee === before.assignee),
        'chain_conflict',
      )
      return { ...after, assignee, reviewers: reviewer ? [reviewer] : before.reviewers }
    case TaskAction.startManual:
      check(account === before.assignee, 'commit_forbidden')
      check(!before.manualAttempts.has(attempt!), 'chain_conflict')
      return { ...after, manualAttempts: new Map(before.manualAttempts).set(attempt!, account) }
    case TaskAction.finishManual:
      check(before.manualAttempts.get(attempt!) === account, 'commit_forbidden')
      return after
    case TaskAction.deliver: {
      const id = hex(event.object!.id)
      check(account === before.assignee, 'commit_forbidden')
      check(!before.deliveries.has(id), 'chain_conflict')
      return { ...after, openDelivery: id, deliveries: new Set(before.deliveries).add(id) }
    }
    case TaskAction.accept:
    case TaskAction.return:
      check(before.openDelivery === hex(event.delivery!), 'chain_conflict')
      check(leads || before.reviewers.includes(account), 'commit_forbidden')
      return { ...after, openDelivery: null, accepted: event.action === TaskAction.accept }
    default:
      return after
  }
}

function statesAt(scope: ScopeStates, event: TaskEvent) {
  const team = scope.team.get(event.teamHead[0])
  const project = scope.project.get(event.projectHead[0])
  // Not wrong: the chains have moved on since they were read.
  if (!team || !project) throw new ProtocolError('sync_required')
  return { team, project }
}

/** Checks one more step and its receipt. Throws `sync_required` when a chain has to be read on. */
export function receiveStep(
  scope: ScopeStates,
  task: Uint8Array,
  before: TaskHistory | null,
  record: Signed,
  receipt: Uint8Array,
  receiptKeys: Uint8Array[],
): TaskHistory {
  const named = parseTaskEvent(record.body)
  check(equalBytes(named.task, task), 'chain_conflict')
  const { team, project } = statesAt(scope, named)
  const previous = before?.steps.at(-1)?.head
  const { event, device, head } = receiveTaskEvent(
    project,
    team,
    record,
    previous,
    receipt,
    receiptKeys,
  )
  const { account } = device
  return follow(before, { event, head, account }, lead(project, team, account))
}

/** Rebuilds the history of steps that were verified before, without their signatures. */
export function resumeHistory(
  task: Uint8Array,
  steps: ReadonlyArray<{ body: Uint8Array; account: string }>,
): TaskHistory | null {
  let history: TaskHistory | null = null
  for (const { body, account } of steps) {
    const event = parseTaskEvent(body)
    const last: Head | undefined = history?.steps.at(-1)?.head
    check(
      equalBytes(event.task, task) &&
        event.seq === (last?.[0] ?? 0) + 1 &&
        (!last || equalBytes(event.previous!, last[1])),
      'chain_conflict',
    )
    history = follow(history, { event, head: [event.seq, taskEventHash(body)], account }, true)
  }
  return history
}

/**
 * The steps that let the task be worked on whose authors could not take them now: who wrote what it
 * says, who gave it out, and who made it. A lead's `reconfirm` stands in for all of them.
 */
export function lostSources(history: TaskHistory, team: State, project: State): TaskStep[] {
  const latest = (wanted: (event: TaskEvent) => boolean) =>
    history.steps.findLast((step) => wanted(step.event))
  const { create, updateContent, assign, claim, reassign, reconfirm } = TaskAction
  const sources = new Set([
    latest(({ action }) => action === create || action === reconfirm),
    latest(({ action }) => [create, updateContent, reconfirm].some((a) => a === action)),
    history.assignee
      ? latest(
          ({ action, assignee }) =>
            !!assignee && [create, assign, claim, reassign, reconfirm].some((a) => a === action),
        )
      : undefined,
  ])
  return [...sources]
    .filter((step) => step !== undefined)
    .filter((step) => !taskAuthorStillValid(project, team, step.event, history.creator))
    .sort((a, b) => a.head[0] - b.head[0])
}

/** The encrypted text a step points to, as the server passes it on. */
export interface TaskObjectRecord {
  header: Uint8Array
  ciphertext: Uint8Array
  signature: Uint8Array
}
export type TaskText = {
  [T in keyof TaskPayloads]: { type: T; value: TaskPayloads[T] }
}[keyof TaskPayloads]

/** Checks the text of a verified step before it is saved. */
export function receiveObject(scope: ScopeStates, step: TaskStep, record: TaskObjectRecord): void {
  const { team, project } = statesAt(scope, step.event)
  const { header, ciphertext, signature } = record
  verifyTaskObject(project, team, step.event, { body: header, signature }, ciphertext)
}

/**
 * Opens a text that was checked, and compares what it says of itself with its step. Null while this
 * computer does not have its key.
 */
export function openObject(
  history: TaskHistory,
  step: TaskStep,
  record: Pick<TaskObjectRecord, 'header' | 'ciphertext'>,
  keyOf: (epoch: number) => Uint8Array | undefined,
): TaskText | null {
  const { event } = step
  const plain = openTaskObject(record.header, record.ciphertext, keyOf)
  if (!plain) return null
  switch (event.object!.type) {
    case TaskObject.content:
      return { type: 16, value: decodeTaskPayload(16, plain) }
    case TaskObject.reason:
      return { type: 17, value: decodeTaskPayload(17, plain) }
    case TaskObject.delivery: {
      const value = decodeTaskPayload(18, plain)
      check(value.manual === history.manualAttempts.has(hex(event.attempt!)), 'invalid_object')
      return { type: 18, value }
    }
    default: {
      const value = decodeTaskPayload(19, plain)
      check(
        value.deliveryId.replaceAll('-', '') === hex(event.delivery!) &&
          (value.verdict === 'accepted') === (event.action === TaskAction.accept),
        'invalid_object',
      )
      return { type: 19, value }
    }
  }
}
