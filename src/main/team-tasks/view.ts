// A task in the contract's words. Who did what, and what they wrote, comes from its verified steps.
// Its status and its runs are the server's word, which nobody signed.

import { bytesToHex as hex, hexToBytes } from '@noble/hashes/utils.js'
import { ProtocolError } from '@shared/team-crypto/cbor'
import { lead } from '@shared/team-crypto/chain'
import { TaskAction, TaskObject } from '@shared/team-crypto/tasks'
import {
  bytesToUuid,
  fromBase64,
  TEAM_TASK_ACTIONS,
  type TeamConnection,
  type TeamTaskAttempt,
  type TeamTaskCommand,
  type TeamTaskContent,
  type TeamTaskDelivery,
  type TeamTaskDetail,
  type TeamTaskPerson,
  type TeamTaskRef,
  type TeamTaskStatus,
  type TeamTaskStep,
  type TeamTaskSubmission,
  type TeamTaskSummary,
} from '@shared/teams'
import type { TeamProjectScope } from '../teams/manager'
import { linkAllowed } from './delivery-text'
import { lostSources, openObject, type TaskHistory, type TaskText } from './history'
import type { ServerAttempt, ServerRow, ServerTask } from './http'
import { objectOf, type SavedTask } from './storage'

/** An account's ID as the steps and the chains have it. */
export const hexId = (uuid: string) => uuid.replaceAll('-', '')
const uuidOf = (id: string) => bytesToUuid(hexToBytes(id))

/** The texts of a task by step: null where the key is missing, and no entry where it was not read. */
export type TaskTexts = ReadonlyMap<number, TaskText | null>

/** Opens what was read, or only what the task says now. `wrong`: a text is not what its step says. */
export function openTexts(
  { keys }: Pick<TeamProjectScope, 'keys'>,
  { stored, history }: Pick<SavedTask, 'stored' | 'history'>,
  contentOnly = false,
): { texts: TaskTexts; wrong: number | null } {
  const texts = new Map<number, TaskText | null>()
  let wrong: number | null = null
  const steps = history?.steps ?? []
  for (const step of contentOnly && history ? [steps[contentStep(history) - 1]!] : steps) {
    const [seq] = step.head
    const record = objectOf(stored.steps[seq - 1]!)
    if (!record) continue
    try {
      const text = openObject(history!, step, record, (epoch) => {
        const key = keys[String(epoch)]
        return key === undefined ? undefined : fromBase64(key)
      })
      texts.set(seq, text)
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error
      wrong ??= seq
    }
  }
  return { texts, wrong }
}

/** The step that wrote what the task says now. */
export function contentStep(history: TaskHistory): number {
  return history.steps.findLast((step) => step.event.object?.type === TaskObject.content)!.head[0]
}
function contentOf(history: TaskHistory | null, texts: TaskTexts): TeamTaskContent | null {
  const text = history && texts.get(contentStep(history))
  return text?.type === 16 ? text.value : null
}

const personIn =
  (scope: TeamProjectScope) =>
  (accountId: string): TeamTaskPerson => ({
    accountId,
    displayName: scope.names.get(accountId) ?? null,
    isMe: accountId === scope.account.accountId,
  })

function attemptOf(
  scope: TeamProjectScope,
  { accountId, deviceId, ...attempt }: ServerAttempt,
  assigneeId: string | null,
): TeamTaskAttempt | null {
  const owner = deviceId && scope.chains?.newestTeam.devices.get(hexId(deviceId))?.account
  const account = accountId ?? (owner ? uuidOf(owner) : assigneeId)
  if (!account) return null
  const by = personIn(scope)(account)
  const here = deviceId === scope.device?.deviceId ? 'this_computer' : 'my_other_computer'
  return { ...attempt, by, place: by.isMe ? here : 'other_member' }
}

export function summaryOf(
  scope: TeamProjectScope,
  ref: TeamTaskRef,
  saved: SavedTask | null,
  row: ServerRow | ServerTask,
  texts: TaskTexts,
  submission: TeamTaskSubmission | null,
): TeamTaskSummary {
  const { teamId, projectId, taskId } = ref
  const person = personIn(scope)
  const history = saved?.history ?? null
  const lock = saved?.stored.lock ?? null
  const text = history && texts.get(contentStep(history))
  const { shortNo, status, priority, assigneeId, reviewerId, revision, contentVersion } = row
  return {
    ...{ teamId, projectId, taskId, shortNo },
    read: lock ? 'locked' : text ? 'ready' : text === null && history ? 'waiting_key' : 'unread',
    title: contentOf(history, texts)?.title ?? null,
    ...{ status, priority },
    creator: person(history ? uuidOf(history.creator) : row.creatorId),
    assignee: assigneeId ? person(assigneeId) : null,
    reviewer: reviewerId ? person(reviewerId) : null,
    ...{ revision, contentVersion },
    attempt: row.attempt && attemptOf(scope, row.attempt, assigneeId),
    latestDelivery: row.delivery,
    stopUnconfirmed: status === 'lost' || (saved?.stored.server?.stopUnconfirmed ?? false),
    ...{ lock, submission, createdAt: row.createdAt, updatedAt: row.updatedAt },
  }
}

export interface TaskStanding {
  scope: TeamProjectScope
  connection: TeamConnection
  history: TaskHistory
  server: ServerTask
  /** What the task says, once this computer could read it. */
  content: TeamTaskContent | null
}

/** Whether the task's sources all still stand. Unknown, and so false, without both chains. */
export function sourcesStand({ scope, history }: Pick<TaskStanding, 'scope' | 'history'>): boolean {
  const { chains } = scope
  return !!chains && !lostSources(history, chains.newestTeam, chains.newestProject).length
}

/** What the member may do now, as the server will decide it and, for a run, stricter. */
export function allowedCommands(now: TaskStanding): TeamTaskCommand[] {
  const { scope, connection, history, server, content } = now
  if (scope.access !== 'ready' || connection !== 'online' || !scope.chains) return []
  const { newestTeam, newestProject } = scope.chains
  const me = hexId(scope.account.accountId)
  const leads = lead(newestProject, newestTeam, me)
  const { status, attempt } = server
  const at = (...statuses: TeamTaskStatus[]) => statuses.includes(status)
  // Only the member's own signed claim, or a lead's signed word, makes a task theirs.
  const mine = server.assigneeId === scope.account.accountId && history.assignee === me
  const here = mine && attempt?.deviceId === scope.device?.deviceId
  const startable = mine && at('assigned') && content !== null && sourcesStand(now)
  const rules: Record<TeamTaskCommand, boolean> = {
    update_content:
      (leads && at('unclaimed', 'assigned', 'pending_publish')) ||
      (history.creator === me && at('unclaimed')),
    assign: leads && !at('stopping', 'pending_review', 'completed', 'canceled') && content !== null,
    claim: at('unclaimed'),
    reject: mine && at('assigned', 'manual_active'),
    reconfirm: leads && at('unclaimed', 'assigned', 'pending_publish') && content !== null,
    cancel:
      leads && !at('completed', 'canceled') && !(status === 'stopping' && server.cancelRequested),
    run: startable,
    start_manual: startable,
    finish_manual: here && at('manual_active'),
    stop: mine && at('running', 'awaiting_approval'),
    deliver: here && at('pending_publish', 'manual_active'),
    review:
      (leads ||
        (history.reviewers.includes(me) && server.reviewerId === scope.account.accountId)) &&
      at('pending_review') &&
      history.openDelivery !== null,
  }
  return (Object.keys(rules) as TeamTaskCommand[]).filter((command) => rules[command])
}

/** The project's repository, as its signed record says. */
export function repositoryOf({ detail }: TeamProjectScope, projectId: string) {
  return detail?.projects.find((p) => p.projectId === projectId)?.repo
}

export function detailOf(
  scope: TeamProjectScope,
  connection: TeamConnection,
  ref: TeamTaskRef,
  saved: SavedTask & { stored: { server: ServerTask } },
  texts: TaskTexts,
  submission: TeamTaskSubmission | null,
): TeamTaskDetail {
  const { stored, history } = saved
  const { server, lock } = stored
  const person = personIn(scope)
  const by = (account: string) => person(uuidOf(account))
  const known = (id: Uint8Array | undefined) => (id ? by(hex(id)) : null)
  const content = contentOf(history, texts)
  const steps = (history?.steps ?? []).map(({ event, account, head: [seq] }): TeamTaskStep => {
    const text = texts.get(seq)
    const delivery = event.action === TaskAction.deliver ? event.object!.id : event.delivery
    return {
      seq,
      action: TEAM_TASK_ACTIONS[event.action - 1]!,
      by: by(account),
      at: stored.steps[seq - 1]!.at,
      assignee: known(event.assignee),
      reviewer: known(event.reviewer),
      priority: (event.priority ?? null) as TeamTaskStep['priority'],
      reason: text?.type === 17 ? text.value : null,
      attemptId: event.attempt ? bytesToUuid(event.attempt) : null,
      deliveryId: delivery ? bytesToUuid(delivery) : null,
    }
  })
  const registered = repositoryOf(scope, ref.projectId)?.canonicalUrl
  const deliveries: TeamTaskDelivery[] = []
  for (const { action, seq, at, attemptId, deliveryId, ...step } of steps) {
    const text = texts.get(seq)
    if (action === 'deliver') {
      const value = text?.type === 18 ? text.value : null
      deliveries.push({
        deliveryId: deliveryId!,
        deliveryNo: deliveries.length + 1,
        attemptId: attemptId!,
        status: 'pending_review',
        by: step.by,
        at,
        manual: history!.manualAttempts.has(hexId(attemptId!)),
        content: value && {
          summary: value.summary,
          tests: value.tests,
          unfinished: value.unfinished,
          repositories: value.repositories.map(({ pullRequestUrl: link, ...pushed }) => ({
            ...pushed,
            pullRequestUrl: link && linkAllowed(link, registered) ? link : null,
          })),
        },
        review: null,
      })
    } else if (action === 'accept' || action === 'return') {
      const reviewed = deliveries.at(-1)!
      const verdict = action === 'accept' ? 'accepted' : 'returned'
      const comment = text?.type === 19 ? text.value.comment : null
      deliveries[deliveries.length - 1] = {
        ...reviewed,
        status: verdict,
        review: { verdict, by: step.by, at, comment },
      }
    }
  }
  const { chains } = scope
  const lost =
    history && chains ? lostSources(history, chains.newestTeam, chains.newestProject) : []
  const { stopTarget, assigneeId, reviewerId, pendingAssigneeId, pendingReviewerId } = server
  const next = stopTarget === 'unclaimed' ? null : (pendingAssigneeId ?? assigneeId)
  const reviewer = pendingReviewerId ?? reviewerId
  return {
    access: scope.access,
    connection,
    syncedAt: stored.syncedAt,
    task: summaryOf(scope, ref, saved, server, texts, submission),
    content,
    steps,
    attempts: server.attempts.flatMap((a) => attemptOf(scope, a, assigneeId) ?? []),
    deliveries,
    lostSources: lost.map(({ head, event, account }) => ({
      seq: head[0],
      action: TEAM_TASK_ACTIONS[event.action - 1]!,
      by: by(account),
    })),
    afterStop:
      server.status === 'stopping' && stopTarget
        ? {
            status: stopTarget,
            assignee: next ? person(next) : null,
            reviewer: reviewer ? person(reviewer) : null,
          }
        : null,
    allowed:
      history && !lock ? allowedCommands({ scope, connection, history, server, content }) : [],
    assignedAt: server.assignedAt,
    closedAt: server.closedAt,
  }
}
