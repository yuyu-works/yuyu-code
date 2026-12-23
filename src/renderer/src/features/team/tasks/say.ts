// What a task says of itself: in its row of the list, in its page's bar, and on the page as how it
// stands now.

import type {
  TeamDetailSnapshot,
  TeamTaskCommand,
  TeamTaskDelivery,
  TeamTaskDetail,
  TeamTaskPerson,
  TeamTaskPresence,
  TeamTaskStatus,
  TeamTaskSummary,
} from '@shared/teams'
import { clockTime, daysBefore, monthDayTime, runningFor } from '@renderer/lib/format'
import { isAway, isMine, lastAttempt, lastDecline, lastGiven, type TaskTurn } from './model'
import type { Names } from './people'
import type { TaskTextKey, TaskTranslate } from './text'

export type RowAct = 'open' | 'look' | 'result' | 'review' | 'reassign' | 'assign' | 'claim'

export interface RowSays {
  /** Null for a task that is about nobody but the member who looks. */
  who: TeamTaskPerson | null
  text: string
  tone?: 'need' | 'bad'
  act: RowAct | null
}

export function reasonText(
  t: TaskTranslate,
  reason: { code: string; note: string | null } | null,
): string | null {
  if (!reason) return null
  const note = reason.note?.trim()
  return note || t(`reason.${reason.code}` as 'reason.busy')
}

function presenceText(t: TaskTranslate, presence: TeamTaskPresence | undefined): string {
  if (presence?.status === 'available') return t('row.available')
  if (presence?.status === 'busy') return t('row.busy')
  return presence ? t('row.away') : t('row.assigned')
}

function givenText(
  t: TaskTranslate,
  { name, startName }: Names,
  task: TeamTaskSummary,
  detail: TeamTaskDetail | null,
): string {
  if (task.latestDelivery?.status === 'returned') {
    const review = detail?.deliveries.findLast((d) => d.review?.verdict === 'returned')?.review
    const by = review?.by ?? task.reviewer
    const note = review?.comment?.trim()
    if (by && note) return t('row.returnedToMeNote', { name: startName(by), note })
    if (by) return t('row.returnedToMe', { name: startName(by) })
  }
  const given = lastGiven(detail)
  if (given?.by.isMe) return t('row.claimedByMe')
  return given ? t('row.assignedBy', { name: name(given.by) }) : t('row.toTake')
}

export function rowSays(
  t: TaskTranslate,
  names: Names,
  {
    task,
    turn,
    lead,
    blocked,
    detail,
    presence,
  }: {
    task: TeamTaskSummary
    turn: TaskTurn | null
    lead: boolean
    /** Nothing can be done for now, so a button only shows what comes back. */
    blocked: boolean
    detail: TeamTaskDetail | null
    presence: TeamTaskPresence | undefined
  },
): RowSays {
  const { assignee, attempt } = task
  const mine = isMine(task)
  const isRead = detail?.task.revision === task.revision
  const n = (attempt ?? (isRead ? lastAttempt(detail) : null))?.attemptNo
  const who = mine ? null : assignee
  const can = (command: TeamTaskCommand) => isRead && detail.allowed.includes(command)
  if (task.submission) {
    const sending = task.submission.state === 'sending'
    return { who, text: t(sending ? 'row.sending' : 'row.unconfirmed'), act: 'look' }
  }
  if (task.lock) return { who, text: t('row.locked'), tone: 'bad', act: 'look' }
  switch (task.status) {
    case 'unclaimed': {
      const declined = lastDecline(detail)
      const gives = blocked ? lead : can('assign')
      const act = gives
        ? declined
          ? 'reassign'
          : 'assign'
        : blocked || can('claim')
          ? 'claim'
          : null
      if (declined) {
        const { by } = declined
        const reason = reasonText(t, declined.reason)
        return {
          who: by.isMe ? null : by,
          text: reason
            ? t(by.isMe ? 'row.declinedByMeReason' : 'row.declinedReason', { reason })
            : t(by.isMe ? 'row.declinedByMe' : 'row.declined'),
          tone: turn ? 'need' : undefined,
          act,
        }
      }
      return { who: null, text: t('row.unclaimed'), act }
    }
    case 'assigned':
      return mine
        ? { who, text: givenText(t, names, task, detail), tone: 'need', act: 'open' }
        : { who, text: presenceText(t, presence), act: null }
    case 'awaiting_approval': {
      if (!mine) return { who, text: t('row.asking'), act: null }
      const here = attempt?.place !== 'my_other_computer'
      return {
        who,
        text: t(here ? 'row.allowHere' : 'row.allowElsewhere'),
        tone: 'need',
        act: 'look',
      }
    }
    case 'running':
      return { who, text: n ? t('row.running', { n }) : t('task.running'), act: null }
    case 'manual_active':
      return { who, text: t('row.manual'), act: null }
    case 'stopping':
      return { who, text: t('row.stopping'), act: null }
    case 'pending_publish': {
      if (!mine) return { who, text: t('row.finished'), act: null }
      // A result is sent from where it was made.
      const act = attempt?.place === 'my_other_computer' ? 'look' : 'result'
      return { who, text: t('row.mineFinished'), tone: 'need', act }
    }
    case 'pending_review':
      if (turn) return { who, text: t('row.toReview'), tone: 'need', act: 'review' }
      return {
        who,
        text: task.reviewer
          ? t('row.inReviewBy', { name: names.name(task.reviewer) })
          : t('row.inReviewLead'),
        act: null,
      }
    case 'lost':
      return { who, text: t('row.lost'), tone: 'bad', act: turn ? 'look' : null }
    case 'failed': {
      const text = n ? t('row.failed', { n }) : t('task.failed')
      return { who, text, tone: 'bad', act: turn ? 'look' : null }
    }
    case 'completed':
      return { who, text: t('row.completed'), act: null }
    case 'canceled':
      return { who, text: t('row.canceled'), act: null }
  }
}

export const ACT_TEXT = {
  open: 'row.open',
  look: 'row.look',
  result: 'row.checkResult',
  review: 'row.toReviewAction',
  reassign: 'row.reassign',
  assign: 'row.assign',
  claim: 'row.claim',
} as const satisfies Record<RowAct, string>

const STATE_TEXT = {
  unclaimed: 'task.unclaimed',
  assigned: 'task.assigned',
  running: 'task.running',
  manual_active: 'task.manual',
  awaiting_approval: 'task.asking',
  pending_publish: 'task.finished',
  pending_review: 'task.inReview',
  stopping: 'task.stopping',
  lost: 'task.lost',
  failed: 'task.failed',
  completed: 'task.completed',
  canceled: 'task.canceled',
} as const satisfies Record<TeamTaskStatus, TaskTextKey>

/** A task's number and how it stands, for its page's bar. */
export function stateText(t: TaskTranslate, task: TeamTaskSummary, turn: TaskTurn | null): string {
  const key =
    turn === 'take' ? 'task.toTake' : turn === 'allow' ? 'run.askedNow' : STATE_TEXT[task.status]
  // Without a title the number already stands in its place.
  return task.title ? t('task.state', { no: task.shortNo, state: t(key) }) : t(key)
}

export function stateTone({ status }: TeamTaskSummary): 'ok' | 'warn' | undefined {
  if (status === 'completed') return 'ok'
  return status === 'lost' || status === 'failed' ? 'warn' : undefined
}

const SOMEBODY: TeamTaskPerson = { accountId: '', displayName: null, isMe: false }

/** How a task stands, as the first thing on its page: what it waits for, and what that means. */
export function nowSays(
  t: TaskTranslate,
  { name, startName }: Names,
  detail: TeamTaskDetail,
  {
    lead,
    now,
    when,
  }: {
    lead: boolean
    now: number
    /** A time as the page writes it. */
    when: (at: number) => string
  },
): { who: TeamTaskPerson | null; title: string; body: string } {
  const { task, afterStop } = detail
  const mine = isMine(task)
  const attempt = lastAttempt(detail)
  const n = attempt?.attemptNo ?? 1
  const who = task.assignee ?? attempt?.by ?? SOMEBODY
  const time = runningFor(now - (attempt?.startedAt ?? task.updatedAt))
  const elsewhere = mine && attempt?.place === 'my_other_computer'
  const says = (title: string, body: string, about: TeamTaskPerson | null = who) => ({
    who: about,
    title,
    body,
  })

  switch (task.status) {
    case 'unclaimed': {
      const declined = lastDecline(detail)
      if (!declined) return says(t('task.unclaimedTitle'), t('task.unclaimedBody'), null)
      const reason = reasonText(t, declined.reason)
      return says(
        reason
          ? t('task.declinedTitle', { name: startName(declined.by), reason })
          : t('task.declinedTitlePlain', { name: startName(declined.by) }),
        t(lead ? 'task.declinedBody' : 'task.declinedBodyMember'),
        declined.by,
      )
    }
    case 'assigned':
      return mine
        ? says(t('row.toTake'), t('board.webNoneBody'))
        : says(
            t('task.waitTitle', { name: name(who) }),
            t('task.waitBody', { name: startName(who) }),
          )
    case 'running':
    case 'awaiting_approval':
      if (elsewhere) return says(t('task.elsewhereRunTitle'), t('task.elsewhereRunBody', { n }))
      return task.status === 'running' || mine
        ? says(t('task.runTitle', { name: startName(who) }), t('task.runBody', { n, time }))
        : says(
            t('task.askingTitle', { name: name(who) }),
            t('task.askingBody', { name: name(who) }),
          )
    case 'manual_active':
      if (elsewhere) return says(t('task.elsewhereRunTitle'), t('task.elsewhereManualBody'))
      return mine
        ? says(t('task.manualMineTitle'), t('task.manualMineBody'))
        : says(t('task.runTitle', { name: startName(who) }), t('task.manualBody', { time }))
    case 'pending_publish':
      return mine
        ? says(t('run.finishedTitle'), t(elsewhere ? 'task.elsewhereSendBody' : 'run.finishedBody'))
        : says(
            t('task.finishedTitle', { name: startName(who) }),
            t('task.finishedBody', { name: startName(who) }),
          )
    case 'pending_review': {
      const at = detail.deliveries.at(-1)?.at ?? task.updatedAt
      return says(
        task.reviewer
          ? t('task.reviewTitle', { name: name(task.reviewer) })
          : t('task.reviewTitleLead'),
        t('task.reviewBody', { time: when(at) }),
        task.reviewer,
      )
    }
    case 'stopping': {
      const stopped = attempt?.by ?? who
      const next = afterStop?.assignee
      const then =
        afterStop?.status === 'canceled'
          ? t('task.stoppingToCanceled')
          : !next
            ? t('task.stoppingToUnclaimed')
            : next.accountId === stopped.accountId
              ? t('task.stoppingToAssigned', { name: name(next) })
              : t('task.stoppingToOther', { name: name(next) })
      return says(
        stopped.isMe
          ? t('task.stoppingMineTitle')
          : t('task.stoppingTitle', { name: name(stopped) }),
        t('task.both', { first: then, second: t('task.stoppingBody') }),
        stopped,
      )
    }
    case 'lost':
      return mine
        ? says(t('task.lostMineTitle'), t('task.lostMineBody', { n }))
        : says(t('change.lostTitle', { name: name(who) }), t('task.lostMemberBody'))
    case 'failed':
      return says(
        t('task.failedTitle', { n }),
        mine && attempt?.place === 'this_computer'
          ? t('task.failedMine')
          : lead
            ? t('task.failedLead', { name: name(who) })
            : t('task.failedMember'),
      )
    case 'completed': {
      const review = detail.deliveries.findLast((d) => d.review?.verdict === 'accepted')?.review
      return says(
        t('task.completedTitle'),
        review
          ? t('task.completedBody', { name: name(review.by), time: when(review.at) })
          : t('task.completedPlain'),
        review?.by ?? null,
      )
    }
    case 'canceled': {
      const step = detail.steps.findLast((one) => one.action === 'cancel')
      return step
        ? says(
            t('task.canceledTitle'),
            t('task.canceledBody', { name: name(step.by), time: when(step.at) }),
            step.by,
          )
        : says(t('task.canceledTitle'), t('change.cancelPlain'), null)
    }
  }
}

export function taskTitle(
  t: TaskTranslate,
  task: Pick<TeamTaskSummary, 'title' | 'shortNo'>,
): string {
  return task.title || t('row.numberOnly', { no: task.shortNo })
}

/** The time alone for today, with its day before that. */
export function whenText(at: number, now: number): string {
  return daysBefore(at, now) === 0 ? clockTime(at) : monthDayTime(at)
}

export function presenceWord(
  t: TaskTranslate,
  presence: readonly TeamTaskPresence[] | undefined,
  accountId: string,
): { text: string; tone?: 'ok' | 'busy' } {
  const one = presence?.find((p) => p.accountId === accountId)
  if (!one) return { text: t('who.unknown') }
  if (one.status === 'available') return { text: t('who.available'), tone: 'ok' }
  if (one.status === 'busy') return { text: t('who.busy'), tone: 'busy' }
  return { text: t('who.away') }
}

/** Who sent a result and when, for the head over its card. */
export function deliveryNote(
  t: TaskTranslate,
  names: Names,
  delivery: TeamTaskDelivery,
  now: number,
): string {
  const by = t('review.by', {
    name: names.startName(delivery.by),
    time: whenText(delivery.at, now),
  })
  return delivery.manual ? `${by} · ${t('review.manual')}` : by
}

/** Why nothing can be done here now, for the line beside the buttons. */
export function viewOnlyText(
  t: TaskTranslate,
  { summary }: Pick<TeamDetailSnapshot, 'summary'>,
  read?: Parameters<typeof isAway>[1],
): string {
  return t(isAway(summary, read) ? 'board.offlineAction' : 'board.viewOnly')
}
