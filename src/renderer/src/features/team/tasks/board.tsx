// A project's tasks as a list in groups: what waits for the member first, then what moves, then
// what waits for others. What is over is read once somebody unfolds it.

import { useState } from 'react'
import { ArrowDown01Icon, PlusSignIcon, RefreshIcon, Task01Icon } from '@hugeicons/core-free-icons'
import type { TeamDetailSnapshot, TeamTaskPresence, TeamTaskSummary } from '@shared/teams'
import { Dropdown } from '@renderer/components/affect/app-shell'
import { SegmentedControl } from '@renderer/components/segmented-control'
import { Button } from '@renderer/components/ui/button'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { useCaptioned, useCornered } from '@renderer/features/shell/corner'
import { ProjectFolderMark } from '@renderer/features/shell/project-icon'
import { SHEET_HEAD } from '@renderer/features/shell/sheet'
import { CaptionSpace, CornerControlsSpace } from '@renderer/features/shell/top-bar'
import { TaskRing } from '@renderer/features/tasks/task-ring'
import { mediumAgo, runningFor } from '@renderer/lib/format'
import { isWeb } from '@renderer/lib/platform'
import { pageGlide } from '@renderer/lib/row-glide'
import { useNow } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { openTeamTasks } from '@renderer/stores/view'
import { TeamFace, TeamIcon } from '../team-parts'
import { useAsked } from './asked'
import { OtherProjectCopies } from './copies'
import { AssignDialog } from './dialogs'
import { manageCopies } from './left'
import {
  byUrgency,
  groupOf,
  isClosed,
  isViewOnly,
  matchesFilter,
  TASK_GROUPS,
  taskProjects,
  taskRing,
  turnOf,
  type TaskFilter,
  type TaskGroup,
  type TaskTurn,
} from './model'
import { ReadFailed, ScopeNotices, TaskSheet, type TaskScope } from './parts'
import { namesIn } from './people'
import { ACT_TEXT, rowSays, taskTitle, viewOnlyText, type RowAct } from './say'
import {
  command,
  readClosedTasks,
  readOpenTasks,
  useClosedTasks,
  useOpenTasks,
  usePresence,
  useSending,
  useTaskStore,
  useWaiting,
} from './store'
import { failureText, useTaskText } from './text'

const FILTERS: readonly TaskFilter[] = ['all', 'mine', 'review']
const FILTER_TEXT = {
  all: 'board.filterAll',
  mine: 'board.filterMine',
  review: 'board.filterReview',
} as const

const glideTasks = pageGlide('.yy-task-row')

interface Placed {
  task: TeamTaskSummary
  turn: TaskTurn | null
}

export function TaskBoard({
  team,
  projectId,
}: {
  team: TeamDetailSnapshot
  projectId: string | undefined
}) {
  const t = useTaskText()
  const now = useNow()
  const cornered = useCornered()
  const captioned = useCaptioned()
  const { teamId, instanceId, myAccountId } = team.summary
  const projects = taskProjects(team.projects)
  const lastProjectId = useTaskStore((s) => s.project[teamId])
  const project =
    projects.find((p) => p.projectId === projectId) ??
    projects.find((p) => p.projectId === lastProjectId) ??
    projects[0] ??
    null
  const shownId = project?.projectId ?? null
  const lead = project?.myRole === 'lead'
  const scope: TaskScope | null = project && {
    team,
    project,
    lead,
    names: namesIn(t, team, project),
  }

  const filter = useTaskStore((s) => s.filter)
  const details = useTaskStore((s) => s.details)
  const waiting = useWaiting(teamId, projects)
  const { data: list, error } = useOpenTasks(teamId, shownId)
  const presence = usePresence(teamId, shownId)
  const [unfolded, setUnfolded] = useState<{ projectId: string | null; pages: number } | null>(null)
  const assigning = useAsked<TeamTaskSummary>()
  const { sending, send } = useSending()

  const listed = list?.tasks ?? []
  const tasks = listed.filter((task) => !isClosed(task))
  const isReadable =
    list !== null &&
    !['unsupported', 'waiting_key', 'no_access', 'locked'].includes(list.access) &&
    list.syncedAt !== null
  // Only then does a list without tasks say that there are none.
  const isWhole = isReadable && list.access === 'ready'
  // With nothing open, only what is over tells a project without tasks from one that is done.
  const pages =
    unfolded?.projectId === shownId ? unfolded.pages : isWhole && tasks.length === 0 ? 1 : null
  const closed = useClosedTasks(teamId, shownId, pages)

  const groups = new Map<TaskGroup, Placed[]>()
  for (const task of tasks) {
    if (!matchesFilter(task, filter, lead)) continue
    const turn = turnOf(task, lead, details[task.taskId]?.data)
    const group = groupOf(task, turn)
    groups.set(group, [...(groups.get(group) ?? []), { task, turn }])
  }
  // One that has just come to its end is still among the open ones until those are read again.
  const closedIds = new Set(closed.data?.tasks.map((task) => task.taskId))
  const ended = [
    ...listed.filter((task) => isClosed(task) && !closedIds.has(task.taskId)),
    ...(closed.data?.tasks ?? []),
  ]
  const over = ended.filter((task) => matchesFilter(task, filter, lead))
  const isEmpty = tasks.length === 0 && closed.data !== null && ended.length === 0
  /** The task as it is now, since somebody else may change it while a dialog asks about it. */
  const asItIs = ({ taskId }: TeamTaskSummary) => listed.find((task) => task.taskId === taskId)
  const blocked = !project || !list || isViewOnly(team.summary, project, list)
  const why = blocked && list ? viewOnlyText(t, team, list) : undefined

  const act = async ({ task }: Placed, what: RowAct) => {
    const place = { projectId: task.projectId, taskId: task.taskId }
    if (what === 'assign' || what === 'reassign') return assigning.ask(task)
    if (what === 'result') return openTeamTasks(teamId, { ...place, page: 'result' })
    if (what === 'claim') {
      const result = await send(task.taskId, () => command(task, 'claim', {}))
      if (!result.ok) return toast(failureText(t, result), undefined, { tone: 'warning' })
    }
    openTeamTasks(teamId, place)
  }

  const rows = (placed: Placed[]) =>
    scope && (
      <div ref={glideTasks} className="yy-board-surface-card">
        {placed.map((one) => (
          <TaskRow
            key={one.task.taskId}
            scope={scope}
            placed={one}
            now={now}
            presence={presence}
            blocked={blocked}
            why={why}
            sending={sending === one.task.taskId}
            onAct={(what) => void act(one, what)}
          />
        ))}
      </div>
    )

  return (
    <TaskSheet>
      <div className="yy-task-list">
        <header
          data-kettu-region="topbar"
          className={cn('yy-board-topbar app-region-drag', SHEET_HEAD)}
          data-cornered={cornered || undefined}
        >
          <div className="yy-board-topbar__left">
            {cornered && <CornerControlsSpace />}
            <span className="yy-board-topbar__icon">
              <TeamIcon icon={Task01Icon} size={16} />
            </span>
            <h1 className="yy-board-topbar__title">{t('board.title')}</h1>
            {project && (
              <div className="app-region-no-drag">
                <Dropdown
                  align="start"
                  items={projects.map((p, i) => ({
                    label: p.name ?? p.code,
                    logo: <ProjectFolderMark repo={p.repo !== null} size={15} />,
                    checked: p.projectId === shownId,
                    ...(waiting[i]
                      ? { description: t('board.projectWaiting', { count: waiting[i] }) }
                      : {}),
                    onSelect: () => openProject(teamId, p.projectId),
                  }))}
                  trigger={({ open, toggle }) => (
                    <button
                      type="button"
                      className="yy-board-host-btn"
                      aria-label={`${t('board.projectLabel')}: ${project.name ?? project.code}`}
                      aria-expanded={open}
                      aria-haspopup="menu"
                      onClick={toggle}
                    >
                      <ProjectFolderMark repo={project.repo !== null} size={14} />
                      <span className="truncate">{project.name ?? project.code}</span>
                      <TeamIcon icon={ArrowDown01Icon} size={12} />
                    </button>
                  )}
                />
              </div>
            )}
          </div>
          <div className="yy-board-topbar__center app-region-no-drag">
            {project && (
              <SegmentedControl<TaskFilter>
                aria-label={t('board.filterLabel')}
                value={filter}
                segments={FILTERS.map((value) => ({ value, label: t(FILTER_TEXT[value]) }))}
                onChange={(next) => useTaskStore.setState({ filter: next })}
              />
            )}
          </div>
          <div className="yy-board-topbar__right app-region-no-drag">
            {project && !isWeb && (
              <Button
                variant="outline"
                size="xs"
                disabled={blocked}
                title={why}
                onClick={() => openTeamTasks(teamId, { projectId: project.projectId, page: 'new' })}
              >
                <TeamIcon icon={PlusSignIcon} size={13} />
                <span>{t(lead ? 'board.newLead' : 'board.newMember')}</span>
              </Button>
            )}
            {captioned && <CaptionSpace />}
          </div>
        </header>

        <div className="yy-board-pano-scroll">
          <div className="yy-board-pano-inner">
            <div className="yy-task-notices">
              <ScopeNotices team={team} project={project} read={list} />
              {list && list.creating.length > 0 && (
                <Notice title={t('task.unconfirmedTitle')} body={t('task.unconfirmedBody')} />
              )}
              {project && error && list && !['offline', 'signed_out'].includes(error) && (
                <Notice
                  title={t('board.failedTitle')}
                  body={failureText(t, { code: error })}
                  onRetry={() => void readOpenTasks(teamId, project.projectId)}
                />
              )}
            </div>

            {!project ? (
              <Nothing title={t('board.noProjectTitle')} body={t('board.noProjectBody')} />
            ) : !list ? (
              error ? (
                <ReadFailed
                  title={t('board.failedTitle')}
                  failure={{ code: error }}
                  onRetry={() => void readOpenTasks(teamId, project.projectId)}
                />
              ) : (
                <BoardSkeleton label={t('board.reading')} />
              )
            ) : list.access === 'unsupported' ? (
              <Nothing title={t('board.unsupportedTitle')} body={t('board.unsupportedBody')} />
            ) : list.access === 'waiting_key' ? (
              <Nothing title={t('board.waitingKeyTitle')} body={t('board.waitingKeyBody')} />
            ) : list.access === 'no_access' ? (
              <Nothing title={t('board.noProjectTitle')} body={t('board.noProjectBody')} />
            ) : (
              <>
                {TASK_GROUPS.map((group) => {
                  const placed = groups.get(group)?.toSorted((a, b) => byUrgency(a.task, b.task))
                  return (
                    placed && (
                      <section
                        key={group}
                        className="yy-board-section"
                        aria-label={t(`board.${group}`)}
                      >
                        <div className="yy-board-sec-head">
                          <div className="yy-board-sec-head__left">
                            <h2 className="yy-board-sec-title">{t(`board.${group}`)}</h2>
                            <span className="yy-board-sec-meta yy-board-num">{placed.length}</span>
                          </div>
                        </div>
                        {rows(placed)}
                      </section>
                    )
                  )
                })}
                {groups.size === 0 &&
                  (tasks.length === 0 && !isWhole ? (
                    <Nothing title={t('board.emptyUnknown')} />
                  ) : tasks.length > 0 || filter !== 'all' ? (
                    <Nothing
                      title={t(filter === 'review' ? 'board.emptyReview' : 'board.emptyMine')}
                    />
                  ) : closed.data ? (
                    ended.length > 0 || closed.data.connection !== 'online' ? (
                      <Nothing title={t('board.emptyOpen')} />
                    ) : (
                      <Nothing
                        title={t('board.emptyTitle')}
                        body={t(lead ? 'board.emptyLead' : 'board.emptyMember')}
                      />
                    )
                  ) : closed.error ? (
                    <Nothing title={t('board.emptyOpen')} />
                  ) : (
                    <BoardSkeleton label={t('board.reading')} />
                  ))}
                {list.nextCursor && (
                  <Notice
                    body={t('board.moreFailed')}
                    onRetry={() => void readOpenTasks(teamId, project.projectId)}
                  />
                )}
              </>
            )}

            {project && isReadable && !isEmpty && (
              <section className="yy-board-section" aria-label={t('board.done')}>
                <div className="yy-board-sec-head">
                  <h2 className="yy-board-sec-title">
                    <button
                      type="button"
                      className="yy-task-fold"
                      aria-expanded={unfolded?.projectId === shownId}
                      onClick={() =>
                        setUnfolded(
                          unfolded?.projectId === shownId ? null : { projectId: shownId, pages: 1 },
                        )
                      }
                    >
                      {t('board.done')}
                      <span
                        className="yy-task-turns"
                        data-open={unfolded?.projectId === shownId || undefined}
                      >
                        <TeamIcon icon={ArrowDown01Icon} size={14} />
                      </span>
                    </button>
                  </h2>
                </div>
                {unfolded?.projectId === shownId &&
                  (closed.data ? (
                    <>
                      {over.length > 0 ? (
                        rows(over.map((task) => ({ task, turn: null })))
                      ) : (
                        <div className="yy-board-surface-card">
                          <div className="yy-board-empty-inline">
                            {t(isWhole ? 'board.emptyDone' : 'board.emptyUnknown')}
                          </div>
                        </div>
                      )}
                      {closed.data.nextCursor && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mt-2 self-center"
                          onClick={() =>
                            setUnfolded({ projectId: shownId, pages: unfolded.pages + 1 })
                          }
                        >
                          {t('board.more')}
                        </Button>
                      )}
                    </>
                  ) : closed.error ? (
                    <Notice
                      body={t('board.failedTitle')}
                      onRetry={() => void readClosedTasks(teamId, project.projectId, 1)}
                    />
                  ) : (
                    <BoardSkeleton label={t('board.reading')} rows={2} />
                  ))}
              </section>
            )}
            {manageCopies && (
              <OtherProjectCopies
                key={JSON.stringify([teamId, instanceId, myAccountId])}
                scope={{ teamId, instanceId, myAccountId, projectId: null }}
                projects={projects}
              />
            )}
          </div>
        </div>
      </div>
      {assigning.asked && scope && (
        <AssignDialog
          key={assigning.asked.key}
          scope={scope}
          task={(assigning.asked.open && asItIs(assigning.asked.about)) || assigning.asked.about}
          open={assigning.asked.open}
          onClose={assigning.close}
        />
      )}
    </TaskSheet>
  )
}

function openProject(teamId: string, projectId: string): void {
  useTaskStore.setState((s) => ({ project: { ...s.project, [teamId]: projectId } }))
  openTeamTasks(teamId, { projectId })
}

function TaskRow({
  scope: { names, lead },
  placed: { task, turn },
  now,
  presence,
  blocked,
  why,
  sending,
  onAct,
}: {
  scope: TaskScope
  placed: Placed
  now: number
  presence: readonly TeamTaskPresence[] | undefined
  blocked: boolean
  /** Why nothing can be changed now. */
  why: string | undefined
  sending: boolean
  onAct: (what: RowAct) => void
}) {
  const t = useTaskText()
  const detail = useTaskStore((s) => s.details[task.taskId]?.data ?? null)
  const { who, text, tone, act } = rowSays(t, names, {
    task,
    turn,
    lead,
    blocked,
    detail,
    presence: presence?.find((p) => p.accountId === task.assignee?.accountId),
  })
  const startedAt = task.attempt?.startedAt
  const isWorked = ['running', 'manual_active', 'awaiting_approval'].includes(task.status)
  const changes = act === 'claim' || act === 'assign' || act === 'reassign'
  return (
    <div className="yy-board-live-row yy-task-row">
      <div className="yy-board-live-row__icon">
        <TaskRing task={taskRing(task, turn)} size={20} />
      </div>
      <div className="yy-board-live-row__body">
        <div className="yy-board-live-row__top">
          <button
            type="button"
            className="yy-board-live-row__name yy-task-row__open"
            onClick={() => onAct(act === 'result' ? 'result' : 'open')}
          >
            {taskTitle(t, task)}
          </button>
          {task.title && <span className="yy-board-live-row__tag">#{task.shortNo}</span>}
          {task.priority < 3 && (
            <span className="yy-task-urgent" data-priority={task.priority}>
              {t(task.priority === 1 ? 'row.urgent' : 'row.high')}
            </span>
          )}
        </div>
        <div className="yy-board-live-row__sub">
          {who && (
            <>
              <TeamFace name={names.startName(who)} size={15} />
              <span>{names.startName(who)}</span>
              <span aria-hidden>·</span>
            </>
          )}
          <span className="yy-task-row__say" data-tone={tone} title={text}>
            {text}
          </span>
        </div>
      </div>
      <div className="yy-board-live-row__right">
        <span className="yy-board-live-row__elapsed">
          {isWorked && startedAt ? runningFor(now - startedAt) : mediumAgo(task.updatedAt, now)}
        </span>
        {act && !isWeb && (
          <div className="yy-board-live-row__ops">
            <Button
              variant="outline"
              size="xs"
              disabled={(changes && blocked) || sending}
              title={changes ? why : undefined}
              onClick={() => onAct(act)}
            >
              {t(ACT_TEXT[act])}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

function Nothing({ title, body }: { title: string; body?: string }) {
  return (
    <div className="yy-task-empty">
      <TeamIcon icon={Task01Icon} size={22} />
      <b>{title}</b>
      {body && <span>{body}</span>}
    </div>
  )
}

function Notice({ title, body, onRetry }: { title?: string; body: string; onRetry?: () => void }) {
  const t = useTaskText()
  return (
    <div className="yy-team-banner" role="status">
      <div className="yy-team-banner__content">
        {title && <b>{title}</b>}
        <span>{body}</span>
      </div>
      {onRetry && (
        <Button variant="outline" size="xs" onClick={onRetry}>
          <TeamIcon icon={RefreshIcon} size={13} />
          <span>{t('board.retry')}</span>
        </Button>
      )}
    </div>
  )
}

function BoardSkeleton({ label, rows = 4 }: { label: string; rows?: number }) {
  return (
    <div className="yy-board-surface-card" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="yy-board-live-row">
          <Skeleton className="size-5 rounded-full" />
          <div className="grid flex-1 gap-1.5">
            <Skeleton className="h-3 w-2/5" />
            <Skeleton className="h-2.5 w-3/5" />
          </div>
        </div>
      ))}
    </div>
  )
}
