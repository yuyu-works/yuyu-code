// What happened to a task: its signed steps, with the runs between them and what people said.

import { useState } from 'react'
import { AlertCircleIcon, Cancel01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { TeamTaskAttempt, TeamTaskDetail, TeamTaskStep } from '@shared/teams'
import { runningFor } from '@renderer/lib/format'
import { pageGlide } from '@renderer/lib/row-glide'
import { TeamCard, TeamIcon } from '../team-parts'
import type { Names } from './people'
import { reasonText, whenText } from './say'
import { useTaskText, type TaskTranslate } from './text'

type MomentTone = 'ok' | 'fail' | 'quiet' | 'wait'

interface Moment {
  key: string
  at: number
  tone: MomentTone
  text: string
  note: string | null
}

/** Steps that take something back; they are no failure. */
const TURNS_BACK: readonly TeamTaskStep['action'][] = ['reject', 'return', 'release', 'cancel']
/** With more than this the earlier ones start folded. */
const SHOWN = 6
const glideSteps = pageGlide('button.k-run')

function stepText(t: TaskTranslate, { name, startName }: Names, step: TeamTaskStep): string {
  const by = { name: startName(step.by) }
  if (step.action === 'assign' || step.action === 'reassign' || step.action === 'create') {
    if (step.assignee) {
      return t(step.action === 'reassign' ? 'step.reassign' : 'step.assign', {
        ...by,
        who: name(step.assignee),
      })
    }
    if (step.action !== 'create') return t('step.release', by)
  }
  return t(`step.${step.action}`, by)
}

function stepNote(t: TaskTranslate, step: TeamTaskStep, detail: TeamTaskDetail): string | null {
  if (step.action === 'reject') return reasonText(t, step.reason)
  if (step.action === 'return' || step.action === 'accept') {
    const delivery = detail.deliveries.find((d) => d.deliveryId === step.deliveryId)
    return delivery?.review?.comment?.trim() || null
  }
  return step.reason?.note?.trim() || null
}

function runMoments(
  t: TaskTranslate,
  { startName }: Names,
  { attemptId, attemptNo: n, mode, by, status, startedAt, endedAt, stopReason }: TeamTaskAttempt,
  lostAt: number,
): Moment[] {
  if (mode === 'manual' || startedAt === null) return []
  const started: Moment = {
    key: `run:${attemptId}`,
    at: startedAt,
    tone: 'ok',
    text: t('step.run', { name: startName(by), n }),
    note: null,
  }
  if (!['stopped', 'failed', 'revoked', 'lost'].includes(status)) return [started]
  const isLost = status === 'lost'
  return [
    started,
    {
      key: `end:${attemptId}`,
      at: endedAt ?? lostAt,
      tone: isLost || status === 'failed' ? 'fail' : 'quiet',
      text: t(isLost ? 'step.runLost' : 'step.runEnded', { n }),
      note: stopReason && !isLost ? t(`reason.${stopReason}`) : null,
    },
  ]
}

function momentsOf(t: TaskTranslate, names: Names, detail: TeamTaskDetail): Moment[] {
  return [
    ...detail.steps.map((step): Moment => ({
      key: `step:${step.seq}`,
      at: step.at,
      tone: TURNS_BACK.includes(step.action) ? 'quiet' : 'ok',
      text: stepText(t, names, step),
      note: stepNote(t, step, detail),
    })),
    ...detail.attempts.flatMap((one) => runMoments(t, names, one, detail.task.updatedAt)),
  ].toSorted((a, b) => a.at - b.at)
}

export function TaskHistory({
  detail,
  names,
  now,
}: {
  detail: TeamTaskDetail
  names: Names
  now: number
}) {
  const t = useTaskText()
  const [showsAll, setShowsAll] = useState(false)
  const { task, assignedAt } = detail
  const moments = momentsOf(t, names, detail)
  const hidden = showsAll || moments.length <= SHOWN ? 0 : moments.length - (SHOWN - 1)
  const waits = task.status === 'assigned' && task.assignee
  return (
    <TeamCard ref={glideSteps} className="yy-task-steps">
      {hidden > 0 && (
        <button type="button" className="k-run" onClick={() => setShowsAll(true)}>
          <MomentMark tone="quiet" />
          <span className="k-run__body">
            <span className="k-run__line">{t('step.showEarlier', { count: hidden })}</span>
          </span>
        </button>
      )}
      {moments.slice(hidden).map((moment) => (
        <div key={moment.key} className="k-run" data-tone={moment.tone}>
          <MomentMark tone={moment.tone} />
          <span className="k-run__body">
            <span className="k-run__top">
              <b>{moment.text}</b>
              <span>{whenText(moment.at, now)}</span>
            </span>
            {moment.note && <span className="k-run__line">{moment.note}</span>}
          </span>
        </div>
      ))}
      {waits && (
        <div className="k-run" data-tone="wait">
          <MomentMark tone="wait" />
          <span className="k-run__body">
            <span className="k-run__top">
              <b>{t('step.waiting', { name: names.name(waits) })}</b>
              {assignedAt !== null && (
                <span>{t('task.waitSince', { time: runningFor(now - assignedAt) })}</span>
              )}
            </span>
          </span>
        </div>
      )}
    </TeamCard>
  )
}

export function MomentMark({ tone }: { tone: MomentTone }) {
  return (
    <span className="k-run__mark" aria-hidden>
      {tone === 'ok' ? (
        <TeamIcon icon={Tick02Icon} size={14} />
      ) : tone === 'fail' ? (
        <TeamIcon icon={Cancel01Icon} size={14} />
      ) : tone === 'wait' ? (
        <TeamIcon icon={AlertCircleIcon} size={14} />
      ) : (
        <span className="k-run__skip" />
      )}
    </span>
  )
}
