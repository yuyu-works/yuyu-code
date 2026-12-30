// One task on one page. What the page is follows from how the task stands and who looks: taking it,
// watching it run here, checking what it sends, reviewing that, or else how it stands now.

import { useState, type ReactNode } from 'react'
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  LaptopIcon,
  Task01Icon,
  Undo02Icon,
  UserIcon,
  ViewIcon,
  ViewOffSlashIcon,
} from '@hugeicons/core-free-icons'
import type { TeamTaskDetail } from '@shared/teams'
import { isWeb } from '@renderer/lib/platform'
import { useNow } from '@renderer/lib/use-now'
import { openTeamTasks, type TeamTasksPlace } from '@renderer/stores/view'
import {
  Button,
  Head,
  Pill,
  Skel,
  TeamCard,
  TeamCardSkeleton,
  TeamFace,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMarks,
  TeamPageLayout,
  TeamSideCard,
} from '../team-parts'
import { AcceptPage } from './accept'
import { AssignButton, TaskActions } from './actions'
import { useAsked } from './asked'
import { ask } from './client'
import { KeptCopies } from './copies'
import { DeliveryCard, EarlierDeliveries, ReviewWord } from './delivery'
import { DeclineDialog } from './dialogs'
import { TaskHistory } from './history'
import { LocalResult } from './local-result'
import { isMine, isUnderWay, isViewOnly, lastAttempt, peopleOf, turnOf } from './model'
import {
  Banner,
  PeopleList,
  ReadFailed,
  ScopeNotices,
  TaskFacts,
  TaskName,
  TaskNotices,
  TaskSheet,
  TaskWords,
  type TaskScope,
} from './parts'
import { StartOver, TheirSide } from './redispatch'
import { ResultPage } from './result'
import { RecoveryCard } from './recovery-card'
import { ReviewPage } from './review'
import { RunPage } from './run'
import {
  deliveryNote,
  nowSays,
  presenceWord,
  stateText,
  stateTone,
  taskTitle,
  whenText,
} from './say'
import {
  command,
  readTask,
  useLocalResult,
  usePresence,
  useRuns,
  useSending,
  useTask,
  useTaskStore,
} from './store'
import { TaskForm } from './task-form'
import { failureText, useTaskText } from './text'

/** Whether something was so at any time since the page opened. */
function useOnce(isSo: boolean): boolean {
  const [was, setWas] = useState(isSo)
  if (isSo && !was) setWas(true)
  return was
}

/** The run of a task that its page shows: one that goes on here, or that ended before its eyes. */
function useShownRun(detail: TeamTaskDetail | null, taskId: string) {
  const runs = useRuns()
  const [watched, setWatched] = useState<string | null>(null)
  const [left, setLeft] = useState<string | null>(null)
  const task = detail?.task
  const run =
    runs?.find(
      (r) =>
        task &&
        r.teamId === task.teamId &&
        r.projectId === task.projectId &&
        r.taskId === taskId &&
        r.attemptId !== left &&
        (r.endedAt === null || r.attemptId === task.attempt?.attemptId || r.attemptId === watched),
    ) ?? null
  const goesOn = run?.endedAt === null
  if (run && goesOn && watched !== run.attemptId) setWatched(run.attemptId)
  const isCurrent =
    run && task ? run.attemptId === task.attempt?.attemptId && isUnderWay(task) : false
  const endedHere =
    run?.attemptId === watched && (run?.phase === 'stopped' || run?.phase === 'failed')
  return {
    run: run && (goesOn || isCurrent || endedHere) ? run : null,
    leave: () => setLeft(run?.attemptId ?? null),
  }
}

function Recheck({ detail, offline }: { detail: TeamTaskDetail; offline: boolean }) {
  const t = useTaskText()
  const { sending, send, failure } = useSending()
  const { teamId, projectId, taskId } = detail.task
  return (
    <>
      {failure && (
        <span role="alert">
          {failure.code === 'task_locked' ? t('recover.locked') : failureText(t, failure)}
        </span>
      )}
      <Button
        size="sm"
        variant="secondary"
        disabled={offline || !!sending}
        loading={!!sending}
        onClick={async () => {
          await send('recheck', () =>
            ask((client) => client.recheck({ teamId, projectId, taskId })),
          )
          await readTask(detail.task)
        }}
      >
        {t('task.recheck')}
      </Button>
    </>
  )
}

export function TaskPage({
  scope,
  taskId,
  page,
}: {
  scope: TaskScope
  taskId: string
  page: TeamTasksPlace['page']
}) {
  const t = useTaskText()
  const now = useNow()
  const { team, project, lead, names } = scope
  const { teamId, projectId } = project
  const { data: detail, error } = useTask(teamId, projectId, taskId)
  const listed = useTaskStore((s) =>
    s.open[projectId]?.data?.tasks.find((one) => one.taskId === taskId),
  )
  const { run, leave } = useShownRun(detail, taskId)
  const turn = detail ? turnOf(detail.task, lead, detail) : null
  // A lead can review what waits for somebody else, once they say so.
  const [stepsIn, setStepsIn] = useState(false)
  const reviews = turn === 'review' || (stepsIn && !!detail?.allowed.includes('review'))
  const wasOffered = useOnce(turn === 'take')
  const wasToReview = useOnce(reviews)
  const back = () => openTeamTasks(teamId, { projectId })

  const isGone = error === 'not_found' || error === 'no_access'
  if (!detail || (isGone && !run)) {
    return (
      <TaskSheet>
        <div className="yy-task-page h-full">
          <TeamPageLayout
            backLabel={t('board.title')}
            onBack={back}
            glyph={Task01Icon}
            title={
              <span className="truncate">{listed ? taskTitle(t, listed) : t('task.facts')}</span>
            }
            notice={<ScopeNotices team={team} project={project} />}
            aside={!error && <TeamCardSkeleton rows={3} />}
          >
            {isGone ? (
              <Gone onBack={back} />
            ) : error ? (
              <ReadFailed
                title={t('task.failedToLoad')}
                failure={{ code: error }}
                onRetry={() => void readTask({ teamId, projectId, taskId })}
              />
            ) : (
              <>
                <div role="status" aria-label={t('board.reading')} className="ui-sg-head h-5 pt-1">
                  <Skel width={56} />
                </div>
                <TeamCardSkeleton rows={1} />
                <div className="ui-sg-head h-5 pt-1">
                  <Skel width={56} />
                </div>
                <TeamCardSkeleton rows={3} />
              </>
            )}
          </TeamPageLayout>
        </div>
      </TaskSheet>
    )
  }

  const { task } = detail
  if (!isWeb && task.lock?.reason === 'rollback' && !run) {
    return (
      <TaskSheet>
        <div className="yy-task-page h-full">
          <TeamPageLayout
            glyph={Task01Icon}
            title={taskTitle(t, task)}
            backLabel={t('board.title')}
            onBack={back}
            notice={<ScopeNotices team={team} project={project} read={detail} />}
          >
            <RecoveryCard
              key={task.lock.detectedAt}
              detail={detail}
              account={team.summary.myAccountId}
              connection={team.summary.connection}
              recheck={
                <Recheck
                  detail={detail}
                  offline={team.summary.connection !== 'online' || detail.connection !== 'online'}
                />
              }
            />
            <TeamCard>
              <TaskWords detail={detail} />
            </TeamCard>
            <TaskHistory detail={detail} names={names} now={now} />
          </TeamPageLayout>
        </div>
      </TaskSheet>
    )
  }
  const props = { scope, detail }
  const elsewhere = isMine(task) && isUnderWay(task) && task.attempt?.place === 'my_other_computer'
  // A browser has none of a team's keys, so there is nothing to take, check or review in it.
  if (!isWeb) {
    if (page === 'edit' && detail.content) return <TaskForm {...props} />
    // A result is sent from where it was made.
    if (page === 'result' && !elsewhere) return <ResultPage {...props} />
    if (run) return <RunPage {...props} run={run} onLeave={leave} />
    if (turn === 'take') return <AcceptPage {...props} />
    if (reviews) return <ReviewPage {...props} />
  }

  const last = detail.steps.at(-1)
  const review = detail.deliveries.at(-1)?.review
  const notice =
    wasOffered && elsewhere ? (
      <Banner icon={LaptopIcon} tone="warn" title={t('task.elsewhereTitle')}>
        {t('task.elsewhereBody')}
      </Banner>
    ) : wasOffered && task.assignee && !isMine(task) && !last?.by.isMe ? (
      <Banner tone="warn">{t('accept.takenAway')}</Banner>
    ) : wasToReview && review && !review.by.isMe ? (
      <Banner icon={review.verdict === 'accepted' ? CheckmarkCircle02Icon : Undo02Icon}>
        {t(review.verdict === 'accepted' ? 'review.raceAccepted' : 'review.raceReturned', {
          name: names.startName(review.by),
        })}
      </Banner>
    ) : null
  return (
    <PlainPage
      {...props}
      now={now}
      notice={notice}
      onBack={back}
      onReview={() => setStepsIn(true)}
    />
  )
}

export function Gone({ onBack }: { onBack: () => void }) {
  const t = useTaskText()
  return (
    <div className="yy-task-empty" role="status">
      <TeamIcon icon={Task01Icon} size={22} />
      <b>{t('task.goneTitle')}</b>
      <span>{t('task.goneBody')}</span>
      <Button size="md" variant="secondary" onClick={onBack}>
        {t('task.back')}
      </Button>
    </div>
  )
}

function PlainPage({
  scope,
  detail,
  now,
  notice,
  onBack,
  onReview,
}: {
  scope: TaskScope
  detail: TeamTaskDetail
  now: number
  notice: ReactNode
  onBack: () => void
  onReview: () => void
}) {
  const t = useTaskText()
  const { team, project, lead, names } = scope
  const { teamId, projectId } = project
  const { task, allowed, deliveries } = detail
  const { sending, failure, send } = useSending()
  const declining = useAsked<null>()
  const presence = usePresence(teamId, projectId)

  const turn = turnOf(task, lead, detail)
  const attempt = lastAttempt(detail)
  const local = useLocalResult(team.summary, task, isWeb ? null : attempt)
  const mine = isMine(task)
  const viewOnly = isViewOnly(team.summary, project, detail)
  const can = (one: TeamTaskDetail['allowed'][number]) => !isWeb && allowed.includes(one)
  const elsewhere = mine && isUnderWay(task) && attempt?.place === 'my_other_computer'
  const startsOver = task.status === 'lost' && lead
  const lostBy = attempt?.by ?? task.assignee
  const says = nowSays(t, names, detail, { lead, now, when: (at) => whenText(at, now) })
  const waitsFor =
    task.status === 'assigned' && task.assignee
      ? presenceWord(t, presence, task.assignee.accountId)
      : null
  const isAssignedHere = task.status === 'unclaimed' || task.status === 'failed'
  const place = { projectId, taskId: task.taskId }
  const latest = deliveries.at(-1)
  const earlier = deliveries.slice(0, -1)

  const stop = () =>
    void send('stop', async () => {
      const result = await ask((client) =>
        client.stop({ teamId, ...place, attemptId: attempt?.attemptId ?? '' }),
      )
      await readTask(task)
      return result
    })

  return (
    <TaskSheet>
      <div className="yy-task-page h-full">
        <TeamPageLayout
          backLabel={t('board.title')}
          onBack={onBack}
          title={<TaskName task={task} turn={turn} />}
          state={stateText(t, task, turn)}
          tone={stateTone(task)}
          actions={<TaskActions scope={scope} detail={detail} />}
          notice={
            <>
              {notice}
              <ScopeNotices team={team} project={project} read={detail} />
              <TaskNotices detail={detail} lead={lead} />
              {task.stopUnconfirmed && !startsOver && lead && lostBy && (
                <Banner
                  icon={Alert02Icon}
                  tone="warn"
                  title={t('change.lostTitle', { name: names.name(lostBy) })}
                >
                  {t('change.theirSide1', { n: attempt?.attemptNo ?? 1 })}
                </Banner>
              )}
              {startsOver && lostBy && (
                <Banner
                  icon={Alert02Icon}
                  tone="bad"
                  title={t('change.lostTitle', { name: names.name(lostBy) })}
                >
                  {t('change.lostBody', {
                    time: whenText(attempt?.endedAt ?? task.updatedAt, now),
                  })}
                </Banner>
              )}
              {failure && (
                <Banner icon={Alert02Icon} tone="warn">
                  {failureText(t, failure)}
                </Banner>
              )}
            </>
          }
          aside={
            <>
              <TaskFacts scope={scope} detail={detail} />
              {elsewhere ? (
                <TeamSideCard title={t('task.elsewhereSee')}>
                  <TeamMarks
                    items={[
                      {
                        kind: 'info',
                        glyph: ViewIcon,
                        text:
                          task.status === 'pending_publish'
                            ? t('task.elsewhereSeeDone')
                            : t('task.elsewhereSeeRun', { n: attempt?.attemptNo ?? 1 }),
                      },
                      { kind: 'info', glyph: ViewOffSlashIcon, text: t('task.elsewhereSeeNot') },
                    ]}
                  />
                </TeamSideCard>
              ) : startsOver && lostBy ? (
                <TheirSide name={names.name(lostBy)} n={attempt?.attemptNo ?? 1} />
              ) : (
                can('assign') && (
                  <TeamSideCard title={t('make.people')} note={t('make.peopleNote')}>
                    <PeopleList
                      items={peopleOf(team, project).map((person) => {
                        const { text, tone } = presenceWord(t, presence, person.accountId)
                        return {
                          id: person.accountId,
                          name: names.startName(person),
                          word: text,
                          tone,
                        }
                      })}
                    />
                  </TeamSideCard>
                )
              )}
            </>
          }
        >
          {startsOver && lostBy ? (
            <StartOver scope={scope} detail={detail} attempt={attempt} who={lostBy} />
          ) : (
            <>
              <Head title={t('task.now')} />
              <TeamCard>
                <TeamItem
                  mark={
                    says.who?.accountId ? (
                      <TeamFace name={names.startName(says.who)} size={24} />
                    ) : (
                      <TeamIcon icon={says.who ? UserIcon : Task01Icon} size={20} />
                    )
                  }
                  name={says.title}
                  badge={
                    waitsFor ? (
                      <Pill
                        tone={
                          waitsFor.tone === 'ok'
                            ? 'success'
                            : waitsFor.tone === 'busy'
                              ? 'warning'
                              : 'neutral'
                        }
                      >
                        {waitsFor.text}
                      </Pill>
                    ) : (
                      task.status === 'failed' &&
                      attempt?.stopReason && (
                        <Pill tone="warning">{t(`reason.${attempt.stopReason}`)}</Pill>
                      )
                    )
                  }
                  lines={says.body}
                >
                  {can('claim') && (
                    <Button
                      size="md"
                      variant={can('assign') ? 'secondary' : 'primary'}
                      loading={sending === 'claim'}
                      onClick={() => void send('claim', () => command(task, 'claim', {}))}
                    >
                      {t('task.claim')}
                    </Button>
                  )}
                  {can('assign') && isAssignedHere && (
                    <AssignButton
                      scope={scope}
                      detail={detail}
                      variant="primary"
                      again={turn === 'assign'}
                    />
                  )}
                  {can('reject') && (
                    <Button size="md" variant="ghost" onClick={() => declining.ask(null)}>
                      {t('task.giveBack')}
                    </Button>
                  )}
                  {can('deliver') && (
                    <Button
                      size="md"
                      onClick={() => openTeamTasks(teamId, { ...place, page: 'result' })}
                    >
                      {t(task.status === 'manual_active' ? 'task.manualDone' : 'run.checkResult')}
                    </Button>
                  )}
                  {can('review') && (
                    <Button size="md" variant="secondary" onClick={onReview}>
                      {t('review.stepIn')}
                    </Button>
                  )}
                </TeamItem>
              </TeamCard>
            </>
          )}

          {elsewhere && attempt?.mode === 'agent' && task.status !== 'pending_publish' && (
            <>
              <Head title={t('task.elsewhereMove')} />
              <TeamCard>
                <TeamLine title={t('task.elsewhereStop')} note={t('task.elsewhereStopNote')}>
                  <Button
                    size="md"
                    variant="secondary"
                    // Main lets a member stop their own run from any of their computers.
                    disabled={viewOnly || !allowed.includes('stop')}
                    loading={sending === 'stop'}
                    onClick={stop}
                  >
                    {t('task.elsewhereStopBtn')}
                  </Button>
                </TeamLine>
              </TeamCard>
            </>
          )}

          {latest && (
            <>
              <Head title={t('review.result')} note={deliveryNote(t, names, latest, now)} />
              {latest.review && (
                <div className="yy-task-verdict">
                  <ReviewWord delivery={latest} names={names} />
                  {latest.review.comment && (
                    <q className="yy-task-quote">{latest.review.comment}</q>
                  )}
                </div>
              )}
              <DeliveryCard delivery={latest} />
            </>
          )}
          <LocalResult {...local} />
          {!isWeb && <KeptCopies task={task} />}
          <Head title={t('task.history')} />
          <TaskHistory detail={detail} names={names} now={now} />
          <Head title={t('task.ask')} />
          <TeamCard>
            <TaskWords detail={detail} />
          </TeamCard>
          {earlier.length > 0 && (
            <>
              <Head title={t('review.earlier')} />
              <EarlierDeliveries deliveries={earlier.toReversed()} names={names} now={now} />
            </>
          )}
        </TeamPageLayout>
      </div>
      {declining.asked && (
        <DeclineDialog
          key={declining.asked.key}
          task={task}
          from={names.startName(task.creator)}
          open={declining.asked.open}
          onClose={declining.close}
        />
      )}
    </TaskSheet>
  )
}
