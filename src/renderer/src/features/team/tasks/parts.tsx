// What the task pages share: who looks at which project, the sheet and the notices around every
// page, and the small pieces a task is drawn with.

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  Clock01Icon,
  InformationCircleIcon,
  RefreshIcon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import type {
  TeamDetailSnapshot,
  TeamProjectSummary,
  TeamTaskDetail,
  TeamTaskFailure,
  TeamTaskList,
  TeamTaskSummary,
} from '@shared/teams'
import { SHEET } from '@renderer/features/shell/sheet'
import { TaskRing } from '@renderer/features/tasks/task-ring'
import { isWeb } from '@renderer/lib/platform'
import { cn } from '@renderer/lib/utils'
import { TeamConnectionNotice } from '../team-connection'
import { TeamPausedNotice, TeamWebNotice } from '../team-notices'
import { Button, TeamFace, TeamIcon, TeamSideCard } from '../team-parts'
import { ask } from './client'
import { accessOf, isClosed, taskRing, type TaskTurn } from './model'
import type { Names } from './people'
import { taskTitle } from './say'
import { command, readTask, useSending, useTaskStore } from './store'
import { failureText, useTaskText } from './text'
import './tasks.css'

/** A project as the member who looks at it stands in it. */
export interface TaskScope {
  team: TeamDetailSnapshot
  project: TeamProjectSummary
  lead: boolean
  names: Names
}

export function TaskSheet({ children }: { children: ReactNode }) {
  return (
    <div data-kettu-region="sheet" className={cn('h-full', SHEET)}>
      {children}
    </div>
  )
}

/** A notice over a page: what happened, what it means and what can be done about it. */
export function Banner({
  icon = InformationCircleIcon,
  tone,
  title,
  children,
  action,
}: {
  icon?: IconSvgElement
  tone?: 'warn' | 'bad' | 'ok'
  title?: ReactNode
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div
      className="yy-team-banner mb-4"
      data-tone={tone}
      role={tone === 'bad' ? 'alert' : 'status'}
    >
      <TeamIcon icon={icon} size={16} />
      <div className="yy-team-banner__content">
        {title && <b>{title}</b>}
        {children && <span>{children}</span>}
      </div>
      {action}
    </div>
  )
}

/** Why a project's tasks only show for now. `read` is what the page itself got, and when. */
export function ScopeNotices({
  team,
  project,
  read,
}: {
  team: TeamDetailSnapshot
  project: TeamProjectSummary | null
  read?: Pick<TeamTaskList, 'access' | 'connection' | 'syncedAt'> | null
}) {
  const t = useTaskText()
  const inboxPaused = useTaskStore((s) => s.pausedInboxes.includes(team.summary.instanceId))
  const locks = [team.summary.lockState, project?.lockState]
  const summary = {
    ...team.summary,
    ...(inboxPaused ? { updateRequired: true as const } : {}),
    ...(read ? { connection: read.connection, syncedAt: read.syncedAt } : {}),
    lockState:
      locks.find((lock) => lock && lock.level !== 'none') ??
      ({ level: read?.access === 'locked' ? 'locked' : 'none' } as const),
  }
  const access = project && accessOf(project, read)
  return (
    <>
      <TeamConnectionNotice summary={summary} />
      <TeamPausedNotice summary={summary} />
      {access === 'writes_paused' && <Banner icon={Clock01Icon}>{t('board.restoring')}</Banner>}
      {access === 'rekey_pending' && <Banner icon={Clock01Icon}>{t('board.rekeying')}</Banner>}
      {isWeb && <TeamWebNotice text={t('board.web')} />}
    </>
  )
}

/** What stands over one task, whatever its page is: nothing can be done until this is settled. */
export function TaskNotices({ detail, lead }: { detail: TeamTaskDetail; lead: boolean }) {
  const t = useTaskText()
  const { sending, failure, send } = useSending()
  const { task, content, allowed, lostSources } = detail
  const error = useTaskStore((s) => s.details[task.taskId]?.error)
  return (
    <>
      {error && !['offline', 'signed_out'].includes(error) && (
        <Banner
          icon={Alert02Icon}
          tone="warn"
          title={t('task.staleTitle')}
          action={
            <Button size="sm" variant="secondary" onClick={() => void readTask(task)}>
              {t('board.retry')}
            </Button>
          }
        >
          {failureText(t, { code: error })}
        </Banner>
      )}
      {task.lock && (
        <Banner
          icon={Alert02Icon}
          tone="bad"
          title={t('task.lockedTitle')}
          action={
            <Button
              size="sm"
              variant="secondary"
              loading={sending !== null}
              onClick={async () => {
                const { teamId, projectId, taskId } = task
                await send('recheck', () =>
                  ask((client) => client.recheck({ teamId, projectId, taskId })),
                )
                await readTask(task)
              }}
            >
              {t('task.recheck')}
            </Button>
          }
        >
          {failure && failure.code !== 'task_locked'
            ? failureText(t, failure)
            : t('task.lockedBody')}
        </Banner>
      )}
      {task.submission && (
        <Banner
          icon={Clock01Icon}
          title={task.submission.state === 'unconfirmed' ? t('task.unconfirmedTitle') : undefined}
        >
          {t(task.submission.state === 'sending' ? 'task.sendingNote' : 'task.unconfirmedBody')}
        </Banner>
      )}
      {!content && !task.lock && (
        <Banner icon={Clock01Icon} title={t('task.unreadTitle')}>
          {t('task.unreadBody')}
        </Banner>
      )}
      {lostSources.length > 0 && (
        <Banner
          icon={Alert02Icon}
          tone="warn"
          title={t('task.reconfirmTitle')}
          action={
            allowed.includes('reconfirm') && (
              <Button
                size="md"
                loading={sending === 'reconfirm'}
                onClick={() => void send('reconfirm', () => command(task, 'reconfirm', {}))}
              >
                {t('task.confirmIt')}
              </Button>
            )
          }
        >
          {failure && !task.lock
            ? failureText(t, failure)
            : t(lead ? 'task.reconfirmLead' : 'task.reconfirmMember')}
        </Banner>
      )}
    </>
  )
}

/** A task's name with its ring, as the head of its page. */
export function TaskName({ task, turn }: { task: TeamTaskSummary; turn: TaskTurn | null }) {
  const t = useTaskText()
  return (
    <>
      <TaskRing task={taskRing(task, turn)} size={16} />
      <span className="truncate">{taskTitle(t, task)}</span>
    </>
  )
}

/** Names and what they stand for, in a card at a page's side. */
export function Facts({ items }: { items: ReadonlyArray<readonly [string, ReactNode] | null> }) {
  return (
    <dl className="yy-task-facts">
      {items.map(
        (item) =>
          item && (
            <div key={item[0]}>
              <dt>{item[0]}</dt>
              <dd>{item[1]}</dd>
            </div>
          ),
      )}
    </dl>
  )
}

const LIMIT_TEXT = { read: 'make.read', write: 'make.write', commands: 'make.commands' } as const
const PRIORITY_TEXT = { 1: 'make.p1', 2: 'make.p2', 3: 'make.p3', 4: 'make.p4' } as const

/** Who has a task and what it comes with, at the side of its page. */
export function TaskFacts({ scope, detail }: { scope: TaskScope; detail: TeamTaskDetail }) {
  const t = useTaskText()
  const { project, names } = scope
  const { task, content } = detail
  const from = content?.repositories[0]
  return (
    <TeamSideCard title={t('task.facts')}>
      <Facts
        items={[
          task.assignee || !isClosed(task)
            ? [
                t('task.assignee'),
                task.assignee ? names.startName(task.assignee) : t('task.nobody'),
              ]
            : null,
          [t('task.reviewer'), task.reviewer ? names.startName(task.reviewer) : t('task.anyLead')],
          from ? [t('task.repo'), project.repo?.displayName ?? project.code] : null,
          from
            ? [t('task.startsAt'), <Commit key="from" branch={from.branch} sha={from.baseCommit} />]
            : null,
          content ? [t('task.limit'), t(LIMIT_TEXT[content.permission])] : null,
          [t('task.priority'), t(PRIORITY_TEXT[task.priority])],
        ]}
      />
    </TeamSideCard>
  )
}

export function Commit({ branch, sha }: { branch: string; sha: string }) {
  return (
    <code className="yy-team-mono" title={sha}>
      {branch} @ {sha.slice(0, 7)}
    </code>
  )
}

const FOLDED_PX = 240

/** Text as somebody typed it. What is long starts folded, with its end faded. */
export function LongText({ text }: { text: string }) {
  const t = useTaskText()
  const id = useId()
  const body = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const measure = () => setLong(el.offsetHeight > FOLDED_PX * 1.25)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [text])

  const folded = long && !open
  return (
    <div className="min-w-0">
      <div id={id} className="k-prompt__doc-wrap" data-collapsed={folded || undefined}>
        <div ref={body} className="yy-task-text" data-selectable="">
          {text}
        </div>
        {folded && <div className="k-prompt__fade" aria-hidden />}
      </div>
      {long && (
        <button
          type="button"
          className="k-prompt__toggle mt-1.5"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <span className="yy-task-turns" data-open={open || undefined}>
            <TeamIcon icon={ArrowDown01Icon} size={14} />
          </span>
          {t(open ? 'task.showLess' : 'task.showAll')}
        </button>
      )}
    </div>
  )
}

/** The words of a task, with what counts as done under them. */
export function TaskWords({ detail }: { detail: TeamTaskDetail }) {
  const t = useTaskText()
  const { content } = detail
  if (!content) return <p className="yy-task-words text-(--muted)">{t('row.unreadable')}</p>
  return (
    <div className="yy-task-words">
      {content.description && <LongText text={content.description} />}
      <div className="yy-task-words__part">
        <b>{t('task.doneWhen')}</b>
        {content.acceptance ? (
          <LongText text={content.acceptance} />
        ) : (
          <span className="text-(--muted)">{t('task.noDoneWhen')}</span>
        )}
      </div>
    </div>
  )
}

/** People in a side card, each with a word about them at the end. */
export function PeopleList({
  items,
}: {
  items: ReadonlyArray<{ id: string; name: string; word: string; tone?: 'ok' | 'busy' }>
}) {
  return (
    <ul className="yy-task-people">
      {items.map(({ id, name, word, tone }) => (
        <li key={id}>
          <TeamFace name={name} size={18} />
          <span className="truncate">{name}</span>
          <em data-tone={tone}>{word}</em>
        </li>
      ))}
    </ul>
  )
}

/** The dock's line: why the last thing did not work, or else what comes next. */
export function DockNote({
  failure,
  reason,
  children,
}: {
  failure?: TeamTaskFailure | null
  /** In place of the words every page has for that failure. */
  reason?: string
  children?: ReactNode
}) {
  const t = useTaskText()
  return failure ? (
    <span className="yy-team-dock-note yy-team-dock-error" role="alert">
      {reason ?? failureText(t, failure)}
    </span>
  ) : (
    <span className="yy-team-dock-note" role="status">
      {children}
    </span>
  )
}

/** Why a read or save failed, with another try when possible. */
export function ReadFailed({
  title,
  failure,
  onRetry,
}: {
  title: string
  failure?: Pick<TeamTaskFailure, 'code'>
  onRetry?: () => void
}) {
  const t = useTaskText()
  // The notice about the connection already says these, and what to do.
  const said = !failure || failure.code === 'offline' || failure.code === 'signed_out'
  return (
    <div className="yy-task-empty" role="alert">
      <b>{title}</b>
      {!said && <span>{failureText(t, failure)}</span>}
      {onRetry && (
        <Button
          size="md"
          variant="secondary"
          icon={<TeamIcon icon={RefreshIcon} size={14} />}
          onClick={onRetry}
        >
          {t('board.retry')}
        </Button>
      )}
    </div>
  )
}
