// What a window may ask of team tasks. Each input is built anew from the fields its method takes,
// each of which is checked, so that nothing else a page sends gets any further.

import {
  TEAM_TASK_LIMITS,
  TEAM_TASK_PRIORITIES,
  TEAM_TASK_REASON_CODES,
  TEAM_TASK_STATUSES,
  type TeamRemovalTarget,
  type TeamTaskCommandInput,
  type TeamTaskContent,
  type TeamTaskDeliveredCommit,
  type TeamTaskDeliveryDraft,
  type TeamTaskMethod,
  type TeamTaskReason,
  type TeamTaskRef,
  type TeamTaskRepository,
  type TeamTaskResult,
  type TeamTasksApi,
} from '@shared/teams'
import { TASK_PERMISSIONS } from '@shared/teams/task-payloads'
import type { TeamToolConfirmationDecision } from '@shared/team-isolation'
import { isUsableCidr, isUsableOrigin } from './model-origins'
import { fail } from './failures'
import type { TeamRemovals } from './removals'
import type { TeamTaskRunner } from './runner'
import type { TeamTasks } from './service'

class InvalidInput extends Error {}

/** Takes a value over, or throws `InvalidInput` with where it is. */
type Read<T> = (value: unknown, at: string) => T

const when =
  <T>(is: (value: unknown) => boolean): Read<T> =>
  (value, at) => {
    if (!is(value)) throw new InvalidInput(at)
    return value as T
  }
const matching = (pattern: RegExp) =>
  when<string>((value) => typeof value === 'string' && pattern.test(value))
const oneOf = <T>(values: readonly T[]) => when<T>((value) => values.includes(value as T))
const integer = (from: number, to = Number.MAX_SAFE_INTEGER) =>
  when<number>(
    (value) => Number.isSafeInteger(value) && Number(value) >= from && Number(value) <= to,
  )
/** The length is in UTF-8 bytes, as in `TEAM_TASK_LIMITS`. */
const text = (longest: number, shortest = 0) =>
  when<string>((value) => {
    if (typeof value !== 'string' || value.length < shortest || value.length > longest) return false
    return Buffer.byteLength(value) <= longest
  })
const nullable =
  <T>(read: Read<T>): Read<T | null> =>
  (value, at) =>
    value === null ? null : read(value, at)
const optional =
  <T>(read: Read<T>): Read<T | undefined> =>
  (value, at) =>
    value === undefined ? undefined : read(value, at)
const listOf =
  <T>(read: Read<T>, longest: number): Read<T[]> =>
  (value, at) => {
    if (!Array.isArray(value) || value.length > longest) throw new InvalidInput(at)
    return Array.from(value, (item, i) => read(item, `${at}[${i}]`))
  }
const record =
  <T extends object>(fields: { [K in keyof T]-?: Read<T[K]> }): Read<T> =>
  (value, at) => {
    if (typeof value !== 'object' || value === null) throw new InvalidInput(at)
    const read = {} as T
    for (const key of Object.keys(fields) as Array<keyof T & string>) {
      const field = fields[key]((value as T)[key], `${at}.${key}`)
      if (field !== undefined) read[key] = field
    }
    return read
  }

const HEX = '[0-9a-f]'
const id = matching(new RegExp(`^${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12}$`))
/** One that this side or the window has made. The server takes no others from a client. */
const newId = matching(new RegExp(`^${HEX}{8}-${HEX}{4}-4${HEX}{3}-[89ab]${HEX}{3}-${HEX}{12}$`))
const commit = matching(new RegExp(`^(${HEX}{40}|${HEX}{64})$`))
const branch = text(256, 1)
const flag = when<boolean>((value) => typeof value === 'boolean')
const priority = oneOf(TEAM_TASK_PRIORITIES)

const project = { teamId: id, projectId: id }
const ref = { ...project, taskId: id }
const command = { ...ref, myAccountId: optional(id), requestId: newId, revision: integer(1) }

const permission = oneOf(TASK_PERMISSIONS)
const content = record<TeamTaskContent>({
  title: text(TEAM_TASK_LIMITS.title, 1),
  description: text(TEAM_TASK_LIMITS.description),
  acceptance: nullable(text(TEAM_TASK_LIMITS.acceptance)),
  repositories: listOf(
    record<TeamTaskRepository>({ repoId: id, branch, baseCommit: commit }),
    TEAM_TASK_LIMITS.repositories,
  ),
  permission,
  resourcesVersion: nullable(integer(1)),
  relatedTaskId: nullable(id),
})
const reason = optional(
  record<TeamTaskReason>({
    code: oneOf(TEAM_TASK_REASON_CODES),
    note: nullable(text(TEAM_TASK_LIMITS.reasonNote)),
  }),
)
const draft = record<TeamTaskDeliveryDraft>({
  summary: text(TEAM_TASK_LIMITS.summary),
  tests: optional(nullable(text(TEAM_TASK_LIMITS.tests))),
  unfinished: optional(nullable(text(TEAM_TASK_LIMITS.unfinished))),
  repositories: optional(
    listOf(
      record<TeamTaskDeliveredCommit>({
        ...{ repoId: id, branch, commit },
        pullRequestUrl: nullable(text(2_048, 1)),
      }),
      TEAM_TASK_LIMITS.repositories,
    ),
  ),
})
const run = { runId: newId }

const account = { instanceId: text(128, 1), myAccountId: id }
const membership = { ...account, teamId: id, projectId: nullable(id) }
const removal: Read<TeamRemovalTarget> = (value, at) => {
  const { of } = record({ of: oneOf(['membership', 'team', 'server'] as const) })(value, at)
  if (of === 'server') {
    const server = record({ ...account, myAccountId: nullable(id) })(value, at)
    return { of, ...server }
  }
  if (of === 'team') return { of, ...record({ ...account, teamId: id })(value, at) }
  const leave = record({
    ...membership,
    confirmedEmptyProjects: listOf(id, Number.MAX_SAFE_INTEGER),
  })(value, at)
  const ids = leave.confirmedEmptyProjects
  if (ids.length !== new Set(ids).size) throw new InvalidInput(`${at}.confirmedEmptyProjects`)
  return { of, ...leave }
}

type Input<M extends TeamTaskMethod> = Parameters<TeamTasksApi[M]>[0]
/** Null for a method without an input. */
export const TEAM_TASK_INPUTS: {
  readonly [M in TeamTaskMethod]: Parameters<TeamTasksApi[M]> extends [] ? null : Read<Input<M>>
} = {
  list: record({
    ...project,
    statuses: optional(listOf(oneOf(TEAM_TASK_STATUSES), TEAM_TASK_STATUSES.length)),
    assigneeId: optional(id),
    reviewerId: optional(id),
    priority: optional(priority),
    cursor: optional(text(1_024, 1)),
    limit: optional(integer(1, TEAM_TASK_LIMITS.pageSize)),
  }),
  get: record<TeamTaskRef>(ref),
  inbox: null,
  presence: record(project),

  create: record({
    ...{ ...project, myAccountId: optional(id), requestId: newId, content },
    priority: optional(priority),
    assigneeId: optional(nullable(id)),
    reviewerId: optional(nullable(id)),
  }),
  updateContent: record({ ...command, content, priority: optional(priority) }),
  assign: record({
    ...{ ...command, assigneeId: nullable(id), reviewerId: optional(id), reason },
    confirmDuplicateRisk: optional(flag),
  }),
  claim: record<TeamTaskCommandInput>(command),
  reject: record({ ...command, reason }),
  reconfirm: record({ ...command, reviewerId: optional(id) }),
  cancel: record({ ...command, reason }),
  startManual: record<TeamTaskCommandInput>(command),
  finishManual: record({ ...command, attemptId: newId }),
  checkDelivery: record({ ...ref, draft }),
  deliver: record({ ...command, attemptId: newId, draft }),
  review: record({
    ...{ ...command, deliveryId: newId, verdict: oneOf(['accepted', 'returned'] as const) },
    comment: optional(nullable(text(TEAM_TASK_LIMITS.reviewComment))),
  }),
  recheck: record<TeamTaskRef>(ref),

  previewRun: record({
    ...ref,
    permission: optional(permission),
    model: optional(record({ providerId: text(128, 1), modelId: text(256, 1) })),
  }),
  startRun: record({ ...command, previewId: newId }),
  runs: null,
  runsForLeave: record(membership),
  previewRemoval: removal,
  finishRemoval: record({ previewId: newId, deletes: flag, acceptsLoss: flag }),
  removalResults: null,
  ackRemoval: record({ previewId: newId }),
  answerConfirmation: record({
    ...{ ...run, confirmationId: text(128, 1) },
    decision: oneOf<TeamToolConfirmationDecision>(['allow_once', 'reject_once']),
  }),
  stop: record({ ...ref, attemptId: newId }),
  copyChanges: record({ ...ref, attemptId: newId, myAccountId: id }),
  localResult: record({ ...ref, attemptId: newId, myAccountId: id, retrySave: optional(flag) }),
  modelPolicy: record({
    teamId: id,
    myAccountId: id,
    replace: optional(
      record({
        policyVersion: integer(1),
        modelOrigins: listOf(
          record({
            origin: when<string>((value) => isUsableOrigin(value)),
            cidrs: optional(
              listOf(
                when<string>((value) => isUsableCidr(value)),
                32,
              ),
            ),
          }),
          32,
        ),
      }),
    ),
  }),
  inspectOrigin: record({ teamId: id, myAccountId: id, origin: text(2048, 1) }),
  recoveryCopies: record({ ...project, myAccountId: id, includeMissing: optional(flag) }),
  inspectWorktree: record({ ...run, recovery: optional(record({ ...ref, myAccountId: id })) }),
  openWorktree: record(run),
  removeWorktree: record({ ...run, expectedDigest: optional(matching(/^[0-9a-f]{64}$/)) }),
}

/** The two halves of team tasks as the one API that a window has. */
export type TeamTaskCalls = Pick<TeamTasksApi, TeamTaskMethod>
export function teamTaskCalls(
  tasks: TeamTasks,
  runner: TeamTaskRunner,
  removals: TeamRemovals,
): TeamTaskCalls {
  return {
    list: (input) => tasks.list(input),
    get: (input) => tasks.get(input),
    inbox: () => tasks.inbox(),
    presence: (input) => tasks.presence(input),
    create: (input) => tasks.create(input),
    updateContent: (input) => tasks.updateContent(input),
    assign: (input) => tasks.assign(input),
    claim: (input) => tasks.claim(input),
    reject: (input) => tasks.reject(input),
    reconfirm: (input) => tasks.reconfirm(input),
    cancel: (input) => tasks.cancel(input),
    startManual: (input) => tasks.startManual(input),
    finishManual: (input) => tasks.finishManual(input),
    checkDelivery: (input) => tasks.checkDelivery(input),
    deliver: (input) => tasks.deliver(input),
    review: (input) => tasks.review(input),
    recheck: (input) => tasks.recheck(input),
    previewRun: (input) => runner.preview(input),
    startRun: (input) => removals.start(input.teamId, () => runner.start(input)),
    runs: () => runner.runs(),
    runsForLeave: (input) => runner.runs(input),
    previewRemoval: (input) => removals.previewRemoval(input),
    finishRemoval: (input) => removals.finishRemoval(input),
    removalResults: () => removals.removalResults(),
    ackRemoval: (input) => removals.ackRemoval(input),
    answerConfirmation: (input) => runner.answerConfirmation(input),
    stop: (input) => runner.stop(input),
    copyChanges: (input) => runner.copyChanges(input),
    localResult: (input) => runner.localResult(input),
    modelPolicy: (input) => tasks.modelPolicy(input),
    inspectOrigin: (input) => tasks.inspectOrigin(input),
    recoveryCopies: (input) => runner.recoveryCopies(input),
    inspectWorktree: (input) => runner.inspectWorktree(input),
    openWorktree: (input) => runner.openWorktree(input),
    removeWorktree: (input) => runner.removeWorktree(input),
  }
}

/** Does what a window asks for, if all of it is as it should be. */
export async function callTeamTasks<M extends TeamTaskMethod>(
  calls: TeamTaskCalls,
  method: M,
  raw: unknown,
): Promise<Awaited<ReturnType<TeamTasksApi[M]>>> {
  const read = TEAM_TASK_INPUTS[method] as Read<Input<M>> | null
  const call = calls[method] as (input?: Input<M>) => Promise<TeamTaskResult<unknown>>
  type Answer = Awaited<ReturnType<TeamTasksApi[M]>>
  let input: Input<M> | undefined
  try {
    input = read?.(raw, 'input')
  } catch (error) {
    if (!(error instanceof InvalidInput)) throw error
    return fail('invalid_input', error.message) as Answer
  }
  return (await call(input)) as Answer
}
