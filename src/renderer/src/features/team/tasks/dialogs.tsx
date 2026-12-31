// What asks before a task changes hands or ends: declining, giving it to somebody, canceling and
// sending a result back.

import { useState, type ReactNode } from 'react'
import {
  TEAM_TASK_LIMITS,
  type TeamTaskDelivery,
  type TeamTaskFailure,
  type TeamTaskPerson,
  type TeamTaskReasonCode,
  type TeamTaskSummary,
} from '@shared/teams'
import { Button } from '@renderer/components/ui/button'
import { Checkbox } from '@renderer/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog'
import { RadioGroup, RadioGroupItem } from '@renderer/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@renderer/components/ui/select'
import { Spinner } from '@renderer/components/ui/spinner'
import { Textarea } from '@renderer/components/ui/textarea'
import { rowGlide } from '@renderer/lib/row-glide'
import { openTeamTasks } from '@renderer/stores/view'
import { TeamFace } from '../team-parts'
import { isUnderWay, lastAttempt, peopleOf, utf8Bytes } from './model'
import type { TaskScope } from './parts'
import { presenceWord } from './say'
import { command, usePresence, useSending, useTaskStore } from './store'
import { failureText, useTaskText } from './text'

const glideChoices = rowGlide('label')

/** One thing to do to a task: what it means, what it still needs to know, and its two buttons. */
export function TaskDialog({
  open,
  title,
  body,
  keep,
  action,
  destructive,
  disabled,
  sending,
  failure,
  reason,
  onClose,
  onAct,
  children,
}: {
  open: boolean
  title: string
  body?: ReactNode
  keep: string
  action: string
  destructive?: boolean
  disabled?: boolean
  sending: boolean
  failure: TeamTaskFailure | null
  /** In place of the words every page has for that failure. */
  reason?: string
  onClose: () => void
  onAct: () => void
  children?: ReactNode
}) {
  const t = useTaskText()
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !sending && onClose()}>
      <DialogContent size="confirm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {body && <DialogDescription>{body}</DialogDescription>}
        </DialogHeader>
        {children}
        {failure && (
          <p role="alert" className="m-0 text-small leading-normal wrap-anywhere text-danger">
            {reason ?? failureText(t, failure)}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" size="md" disabled={sending} onClick={onClose}>
            {keep}
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            size="md"
            disabled={!open || disabled || sending}
            onClick={onAct}
          >
            {sending && <Spinner className="size-3.5" />}
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function TooLong({ text, most }: { text: string; most: number }) {
  const t = useTaskText()
  if (utf8Bytes(text.trim()) <= most) return null
  return (
    <p role="alert" className="m-0 text-small text-danger">
      {t('change.tooLong')}
    </p>
  )
}

const DECLINE_REASONS = [
  'busy',
  'scope_unclear',
  'repo_blocked',
  'other',
] as const satisfies TeamTaskReasonCode[]

export function DeclineDialog({
  task,
  from,
  open,
  onClose,
}: {
  task: TeamTaskSummary
  /** Who reads the reason, as a sentence starts with them. */
  from: string
  open: boolean
  onClose: () => void
}) {
  const t = useTaskText()
  const { sending, failure, send } = useSending()
  const [code, setCode] = useState<TeamTaskReasonCode | null>(null)
  const [note, setNote] = useState('')
  return (
    <TaskDialog
      open={open}
      title={t('accept.declineTitle')}
      body={t('accept.declineBody', { name: from })}
      keep={t('accept.keep')}
      action={t('accept.declineGo')}
      disabled={!code || utf8Bytes(note.trim()) > TEAM_TASK_LIMITS.reasonNote}
      sending={sending !== null}
      failure={failure}
      onClose={onClose}
      onAct={async () => {
        if (!code) return
        const reason = { code, note: note.trim() || null }
        const result = await send('reject', () => command(task, 'reject', { reason }))
        if (!result.ok) return
        onClose()
        // It is somebody else's now, so there is nothing left to do on its page.
        openTeamTasks(task.teamId, { projectId: task.projectId })
      }}
    >
      <RadioGroup
        ref={glideChoices}
        className="yy-task-pick gap-0"
        aria-label={t('accept.declineReason')}
        value={code}
        onValueChange={(next) => setCode(next as TeamTaskReasonCode)}
      >
        {DECLINE_REASONS.map((reason) => (
          <label key={reason}>
            <RadioGroupItem value={reason} />
            {t(`reason.${reason}`)}
          </label>
        ))}
      </RadioGroup>
      <Textarea
        aria-label={t('accept.declineNote')}
        placeholder={t('accept.declineNote')}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <TooLong text={note} most={TEAM_TASK_LIMITS.reasonNote} />
    </TaskDialog>
  )
}

const NOBODY = ''
const RANK = { available: 0, busy: 1, unavailable: 2 }

/** Gives a task to somebody, to somebody else, or back to nobody. Leads only. */
export function AssignDialog({
  scope: { team, project, names },
  task,
  open,
  onClose,
}: {
  scope: TaskScope
  task: TeamTaskSummary
  open: boolean
  onClose: () => void
}) {
  const t = useTaskText()
  const presence = usePresence(project.teamId, open ? project.projectId : null)
  const detail = useTaskStore((s) => s.details[task.taskId]?.data)
  const { sending, failure, send } = useSending()
  const [picked, setPicked] = useState<string | null>(null)
  const [reviewerId, setReviewerId] = useState(task.reviewer?.accountId ?? NOBODY)
  const [knows, setKnows] = useState(false)

  const { assignee } = task
  const isRisky = task.stopUnconfirmed || failure?.code === 'duplicate_risk'
  const people = peopleOf(team, project)
  const rank = (person: TeamTaskPerson) =>
    RANK[presence?.find((p) => p.accountId === person.accountId)?.status ?? 'unavailable']
  const others = people
    .filter((person) => person.accountId !== assignee?.accountId)
    .toSorted((a, b) => rank(a) - rank(b))
  // Somebody else may have given it to the one picked, or put it back, while this was open.
  const isChoice =
    picked === NOBODY ? assignee !== null : others.some((p) => p.accountId === picked)
  const to = isChoice ? picked : null
  const attempt = task.attempt ?? (detail ? lastAttempt(detail) : null)

  return (
    <TaskDialog
      open={open}
      title={t(assignee ? 'change.reassignTitle' : 'change.assignTitle')}
      body={
        !assignee
          ? t('change.assignBody')
          : t(isUnderWay(task) ? 'change.reassignRunning' : 'change.reassignBody', {
              name: names.name(assignee),
            })
      }
      keep={t('change.close')}
      action={t(
        to === NOBODY ? 'change.putBackGo' : assignee ? 'change.reassignGo' : 'change.assignGo',
      )}
      disabled={to === null || (isRisky && !knows)}
      sending={sending !== null}
      failure={failure}
      onClose={onClose}
      onAct={async () => {
        const result = await send('assign', () =>
          command(task, 'assign', {
            assigneeId: to || null,
            // Back to nobody it keeps its reviewer: there is nothing to pick one with then.
            ...(to && reviewerId && reviewerId !== task.reviewer?.accountId ? { reviewerId } : {}),
            ...(isRisky ? { confirmDuplicateRisk: true } : {}),
          }),
        )
        if (result.ok) onClose()
      }}
    >
      {others.length === 0 && (
        <p className="m-0 text-small text-(--shell-muted)">{t('change.nobodyElse')}</p>
      )}
      {(others.length > 0 || assignee) && (
        <RadioGroup
          ref={glideChoices}
          className="yy-task-pick gap-0"
          aria-label={t('change.to')}
          value={to}
          onValueChange={(next) => setPicked(next as string)}
        >
          {others.map((person) => {
            const { text, tone } = presenceWord(t, presence, person.accountId)
            return (
              <label key={person.accountId}>
                <RadioGroupItem value={person.accountId} />
                <TeamFace name={names.startName(person)} size={20} />
                <span className="truncate">{names.startName(person)}</span>
                <em data-tone={tone}>{text}</em>
              </label>
            )
          })}
          {assignee && (
            <label>
              <RadioGroupItem value={NOBODY} />
              {t('change.putBack')}
            </label>
          )}
        </RadioGroup>
      )}
      {to !== NOBODY && (
        <div className="flex items-center justify-between gap-3 text-ui">
          <span>{t('change.reviewer')}</span>
          <Select
            value={reviewerId}
            items={[
              ...(task.reviewer ? [] : [{ value: NOBODY, label: t('make.anyLead') }]),
              ...people.map((p) => ({ value: p.accountId, label: names.startName(p) })),
            ]}
            onValueChange={(next) => setReviewerId(next ?? NOBODY)}
          >
            <SelectTrigger
              size="sm"
              className="max-w-60 min-w-40"
              aria-label={t('change.reviewer')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {/* A reviewer can be replaced but not taken away. */}
              {!task.reviewer && <SelectItem value={NOBODY}>{t('make.anyLead')}</SelectItem>}
              {people.map((person) => (
                <SelectItem key={person.accountId} value={person.accountId}>
                  {names.startName(person)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {isRisky && (
        <label className="yy-task-ack">
          <Checkbox checked={knows} onCheckedChange={(next) => setKnows(next === true)} />
          {attempt ? t('change.ack', { n: attempt.attemptNo }) : t('change.ackPlain')}
        </label>
      )}
    </TaskDialog>
  )
}

export function CancelDialog({
  task,
  open,
  onClose,
}: {
  task: TeamTaskSummary
  open: boolean
  onClose: () => void
}) {
  const t = useTaskText()
  const { sending, failure, send } = useSending()
  return (
    <TaskDialog
      open={open}
      title={t('change.cancelTitle')}
      body={t(task.attempt ? 'change.cancelBody' : 'change.cancelPlain')}
      keep={t('change.keep')}
      action={t('change.cancelGo')}
      destructive
      sending={sending !== null}
      failure={failure}
      onClose={onClose}
      onAct={async () => {
        const result = await send('cancel', () => command(task, 'cancel', {}))
        if (result.ok) onClose()
      }}
    />
  )
}

export function ReturnDialog({
  task,
  delivery,
  names,
  open,
  onClose,
}: {
  task: TeamTaskSummary
  delivery: TeamTaskDelivery
  names: TaskScope['names']
  open: boolean
  onClose: () => void
}) {
  const t = useTaskText()
  const { sending, failure, send } = useSending()
  const [comment, setComment] = useState('')
  const name = names.name(delivery.by)
  return (
    <TaskDialog
      open={open}
      title={t('review.returnTitle', { name })}
      body={t('review.returnBody', { name: names.startName(delivery.by) })}
      keep={t('review.keep')}
      action={t('review.returnGo')}
      disabled={utf8Bytes(comment.trim()) > TEAM_TASK_LIMITS.reviewComment}
      sending={sending !== null}
      failure={failure}
      onClose={onClose}
      onAct={async () => {
        const { deliveryId } = delivery
        const result = await send('return', () =>
          command(task, 'review', {
            deliveryId,
            verdict: 'returned',
            comment: comment.trim() || null,
          }),
        )
        if (result.ok) onClose()
      }}
    >
      <label className="grid gap-1.5 text-ui">
        {t('review.returnWhat')}
        <Textarea
          autoFocus
          className="min-h-24"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
        />
      </label>
      {!comment.trim() && (
        <p className="m-0 text-small text-(--shell-muted)">{t('review.returnEmpty', { name })}</p>
      )}
      <TooLong text={comment} most={TEAM_TASK_LIMITS.reviewComment} />
    </TaskDialog>
  )
}
