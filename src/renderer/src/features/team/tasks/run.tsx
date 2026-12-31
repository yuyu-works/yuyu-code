// A task running on this computer. The bar says all along whose it is and that only the team's
// setup is loaded; the pane beside it shows exactly what that is, and every command it asked about.

import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  Alert02Icon,
  ArrowRight01Icon,
  Login01Icon,
  Shield01Icon,
  SidebarRightIcon,
  StopCircleIcon,
  WifiOff01Icon,
} from '@hugeicons/core-free-icons'
import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import type { TeamTaskDetail, TeamTaskRun } from '@shared/teams'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { RowEndContext } from '@renderer/features/shell/corner'
import { BarGroup, BarRoom, TopBar } from '@renderer/features/shell/top-bar'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { TaskRing } from '@renderer/features/tasks/task-ring'
import { runningFor, timeLeft } from '@renderer/lib/format'
import { useNow, useSeconds } from '@renderer/lib/use-now'
import { signIn } from '@renderer/stores/account'
import { signInInstance } from '@renderer/stores/instances'
import { openTeamTasks } from '@renderer/stores/view'
import { Button as PageButton, Head, SettingsStyles, TeamCard } from '../team-parts'
import { ask } from './client'
import { ConfirmCard } from './confirm-card'
import { MomentMark } from './history'
import { LocalResult } from './local-result'
import { mayGoOn, taskRing, turnOf } from './model'
import { Banner, ScopeNotices, TaskNotices, TaskSheet, TaskWords, type TaskScope } from './parts'
import { RunPane } from './run-pane'
import { taskTitle, whenText } from './say'
import { useLocalResult, useSending } from './store'
import { failureText, useTaskText, type TaskTextKey, type TaskTranslate } from './text'

/** Under this width the pane covers the run instead of standing beside it. */
const BESIDE_PX = 820

export function RunPage({
  scope,
  detail,
  run,
  onLeave,
}: {
  scope: TaskScope
  detail: TeamTaskDetail
  run: TeamTaskRun
  /** Back to the task, once the run is over. */
  onLeave: () => void
}) {
  const t = useTaskText()
  const { team, project, lead } = scope
  const { task } = detail
  const { sending, failure, send } = useSending()
  const area = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const isNarrow = useNarrowArea(area)
  // Beside the run it starts open, and over it closed.
  const [picked, setPicked] = useState<boolean | null>(null)
  const isPaneOpen = picked ?? !isNarrow
  const isCovered = isPaneOpen && isNarrow
  const reachesEnd = useContext(RowEndContext)
  const isOver = run.endedAt !== null
  const isStopping = run.phase === 'stopping' || sending === 'stop'
  const local = useLocalResult(
    team.summary,
    task,
    task.attempt?.attemptId === run.attemptId ? task.attempt : null,
  )

  const closePane = () => {
    setPicked(false)
    toggle.current?.focus()
  }
  const stop = () =>
    void send('stop', () =>
      ask((client) =>
        client.stop({
          teamId: task.teamId,
          projectId: task.projectId,
          taskId: task.taskId,
          attemptId: run.attemptId,
        }),
      ),
    )

  return (
    <div ref={area} className="yy-task-run" data-narrow={isNarrow || undefined}>
      <div className="yy-task-run__main" inert={isCovered}>
        <RowEndContext value={reachesEnd && !isPaneOpen}>
          <TaskSheet>
            <div className="flex h-full flex-col">
              <TopBar>
                <BarGroup className="yy-task-run__place">
                  <Crumb wide>{team.summary.instanceName}</Crumb>
                  <Crumb wide>{team.summary.name}</Crumb>
                  <Crumb onClick={() => openTeamTasks(task.teamId, { projectId: task.projectId })}>
                    {project.name ?? project.code}
                  </Crumb>
                  <span className="ks-title flex h-6.5 min-w-0 items-center gap-1.5 text-label font-medium text-foreground">
                    <TaskRing task={taskRing(task, turnOf(task, lead, detail))} size={14} />
                    <span className="truncate">{taskTitle(t, task)}</span>
                  </span>
                  <span className="ks-chip yy-task-run__only" title={t('run.nonePersonal')}>
                    <Icon icon={Shield01Icon} size={14} />
                    {t('run.onlyTeam')}
                  </span>
                </BarGroup>
                <BarRoom />
                <BarGroup className="shrink-0 gap-1.5">
                  {!isOver && (
                    <Button variant="outline" size="xs" disabled={isStopping} onClick={stop}>
                      {isStopping ? (
                        <Spinner className="size-3" />
                      ) : (
                        <Icon icon={StopCircleIcon} size={13} />
                      )}
                      <span>{t(isStopping ? 'run.stopping' : 'run.stop')}</span>
                    </Button>
                  )}
                  <Button
                    ref={toggle}
                    variant="quiet"
                    size="icon-sm"
                    aria-label={t(isPaneOpen ? 'run.paneHide' : 'run.paneShow')}
                    title={t(isPaneOpen ? 'run.paneHide' : 'run.paneShow')}
                    aria-pressed={isPaneOpen}
                    onClick={() => setPicked(!isPaneOpen)}
                  >
                    <Icon icon={SidebarRightIcon} size={15} />
                  </Button>
                </BarGroup>
              </TopBar>
              <div className="yy-task-run__scroll">
                <div className="yy-task-run__column ui-ss kettu-settings">
                  <SettingsStyles />
                  <ScopeNotices team={team} project={project} read={detail} />
                  <TaskNotices detail={detail} lead={lead} />
                  <LeaseNotice run={run} instanceId={team.summary.instanceId} />
                  {failure && !mayGoOn(run) && (
                    <Banner icon={Alert02Icon} tone="warn">
                      {failureText(t, failure)}
                    </Banner>
                  )}
                  <RunProgress run={run} detail={detail} onLeave={onLeave} local={local} />
                </div>
              </div>
            </div>
          </TaskSheet>
        </RowEndContext>
      </div>
      {isPaneOpen && (
        <div className="yy-task-run__side">
          <RunPane
            run={run}
            steps={local.steps}
            covers={isNarrow}
            onClose={closePane}
            onKeyDown={(event: KeyboardEvent) => {
              if (!isNarrow || event.key !== 'Escape') return
              event.stopPropagation()
              closePane()
            }}
          />
        </div>
      )}
    </div>
  )
}

function useNarrowArea(area: RefObject<HTMLElement | null>): boolean {
  const [isNarrow, setIsNarrow] = useState(false)
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const measure = () => setIsNarrow(element.offsetWidth < BESIDE_PX)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [area])
  return isNarrow
}

function Crumb({
  wide,
  onClick,
  children,
}: {
  /** Shown only where the bar has room for it. */
  wide?: boolean
  onClick?: () => void
  children: ReactNode
}) {
  return (
    <span className="yy-task-run__crumb" data-wide={wide || undefined}>
      {onClick ? (
        <button type="button" onClick={onClick}>
          {children}
        </button>
      ) : (
        <span className="truncate">{children}</span>
      )}
      <span className="ks-crumb-sep" aria-hidden>
        <Icon icon={ArrowRight01Icon} size={14} />
      </span>
    </span>
  )
}

/** Words with a clock in them, in a place that is read aloud whenever it changes. */
function Ticking({ children }: { children: ReactNode }) {
  return <span aria-live="off">{children}</span>
}

/** Out of touch with the server, or signed out of the company: what happens next, and when. */
function LeaseNotice({ run, instanceId }: { run: TeamTaskRun; instanceId: string }) {
  const t = useTaskText()
  const { state, stopsAt, graceEndsAt } = run.lease
  const now = useSeconds()
  if (run.endedAt !== null) return null
  if (state === 'wrapping_up') {
    return (
      <Banner
        icon={Login01Icon}
        tone="warn"
        title={t('run.graceTitle')}
        action={
          <PageButton
            size="sm"
            onClick={() =>
              void (instanceId === OFFICIAL_INSTANCE_ID ? signIn() : signInInstance(instanceId))
            }
          >
            {t('run.signIn')}
          </PageButton>
        }
      >
        {graceEndsAt === null ? (
          t('run.graceBodyPlain')
        ) : (
          <Ticking>{t('run.graceBody', { time: timeLeft(graceEndsAt - now) })}</Ticking>
        )}
      </Banner>
    )
  }
  // With the lease in force it waits for something else, and its state says for what.
  if (run.phase !== 'holding' || state === 'active') return null
  return (
    <Banner icon={WifiOff01Icon} tone="warn" title={t('run.holdTitle')}>
      {stopsAt === null ? (
        t('run.holdBodyPlain')
      ) : (
        <Ticking>{t('run.holdBody', { time: timeLeft(stopsAt - now) })}</Ticking>
      )}
    </Banner>
  )
}

/** The progress counts come from the audit, separately from the private result. */
function RunProgress({
  run,
  detail,
  onLeave,
  local,
}: {
  run: TeamTaskRun
  detail: TeamTaskDetail
  onLeave: () => void
  local: ReturnType<typeof useLocalResult>
}) {
  const t = useTaskText()
  const now = useNow()
  const { task } = detail
  const waiting = run.phase === 'stopping' ? [] : (run.run?.pendingConfirmations ?? [])
  const lines = progressOf(t, run)
  const phase = run.phase === 'awaiting_confirmation' && isHeld(run) ? 'holding' : run.phase
  const isStuck = mayGoOn(run)
  const isWorking = phase === 'running' || phase === 'starting'

  return (
    <>
      <div className="yy-task-run__state" role="status">
        {isWorking && <TurnDots phase="working" />}
        <b>
          {phase === 'running' ? (
            <Ticking>{t('run.working', { time: runningFor(now - run.startedAt) })}</Ticking>
          ) : (
            t(isStuck ? 'run.stuckTitle' : STATE_TITLE[phase])
          )}
        </b>
        <span>{isStuck ? t('run.stuckBody') : stateBody(t, run)}</span>
      </div>
      {run.phase === 'finished' && !isStuck ? (
        <div className="yy-team-buttons">
          <PageButton
            size="md"
            onClick={() =>
              openTeamTasks(task.teamId, {
                projectId: task.projectId,
                taskId: task.taskId,
                page: 'result',
              })
            }
          >
            {t('run.checkResult')}
          </PageButton>
        </div>
      ) : (
        run.endedAt !== null && (
          <div className="yy-team-buttons">
            <PageButton size="md" onClick={onLeave}>
              {t('task.backHere')}
            </PageButton>
          </div>
        )
      )}
      {waiting[0] && (
        <ConfirmCard
          key={waiting[0].requestId}
          question={waiting[0]}
          harnessId={run.run?.manifest.compatibility.harnessId}
          isHeld={isHeld(run)}
          more={waiting.length - 1}
        />
      )}
      <LocalResult {...local} />
      {lines.length > 0 && (
        <>
          <Head title={t('run.progress')} />
          <TeamCard className="yy-task-steps">
            {lines.map(({ at, tone, text }) => (
              <div key={`${at}:${text}`} className="k-run" data-tone={tone}>
                <MomentMark tone={tone} />
                <span className="k-run__body">
                  <span className="k-run__top">
                    <b>{text}</b>
                    <span>{whenText(at, now)}</span>
                  </span>
                </span>
              </div>
            ))}
          </TeamCard>
        </>
      )}
      <Head title={t('task.ask')} />
      <TeamCard>
        <TaskWords detail={detail} />
      </TeamCard>
    </>
  )
}

/** Out of touch with the server, or signed out of the company: nothing can be allowed. */
function isHeld({ phase, lease }: TeamTaskRun): boolean {
  return phase === 'holding' || lease.state === 'wrapping_up'
}

const STATE_TITLE = {
  starting: 'run.starting',
  awaiting_confirmation: 'run.askedNow',
  holding: 'run.holding',
  stopping: 'run.stopping',
  stopped: 'run.stoppedTitle',
  finished: 'run.finishedTitle',
  failed: 'run.failedTitle',
} as const satisfies Record<Exclude<TeamTaskRun['phase'], 'running'>, TaskTextKey>

function stateBody(t: TaskTranslate, run: TeamTaskRun): string {
  const { phase, lease, stopReason, stopConfirmed } = run
  const why = stopReason && stopReason !== 'user_stop' ? `${t(`reason.${stopReason}`)} · ` : ''
  switch (phase) {
    case 'starting':
      return t('run.startingBody')
    case 'holding':
      return t(lease.state === 'active' ? 'run.checkingBody' : 'run.workingBody')
    case 'stopped': {
      const body = t('run.stoppedBody')
      const second = t('run.stoppedUnsent')
      return `${why}${stopConfirmed ? body : t('task.both', { first: body, second })}`
    }
    case 'finished':
      return t('run.finishedBody')
    case 'failed':
      return `${why}${t('run.failedBody')}`
    default:
      return t('run.workingBody')
  }
}

interface Line {
  at: number
  tone: 'ok' | 'fail' | 'quiet'
  text: string
}

const DID_TEXT = {
  read: 'run.stepRead',
  search: 'run.stepSearch',
  edit: 'run.stepEdit',
  delete: 'run.stepEdit',
  move: 'run.stepEdit',
  execute: 'run.stepCommand',
} as const satisfies Record<string, TaskTextKey>

const ENDED_TEXT = {
  run_started: 'run.stepStart',
  run_completed: 'run.stepDone',
  run_failed: 'run.stepFailed',
  run_rejected: 'run.stepFailed',
  emergency_stop: 'run.stepStopped',
  revoked: 'run.stepStopped',
} as const satisfies Record<string, TaskTextKey>

/** The run's record as lines. The same thing done several times in a row is one line. */
function progressOf(t: TaskTranslate, { run }: TeamTaskRun): Line[] {
  const lines: Array<{ at: number; key: TaskTextKey; tone: Line['tone']; count: number }> = []
  for (const { at, action, toolKind } of run?.audit ?? []) {
    const ends = Object.hasOwn(ENDED_TEXT, action)
      ? ENDED_TEXT[action as keyof typeof ENDED_TEXT]
      : undefined
    const did = action === 'tool_allowed_auto' || action === 'tool_confirmation_allowed'
    const key: TaskTextKey | null = ends
      ? ends
      : did
        ? toolKind && Object.hasOwn(DID_TEXT, toolKind)
          ? DID_TEXT[toolKind as keyof typeof DID_TEXT]
          : 'run.stepOther'
        : action === 'tool_denied_policy'
          ? 'run.stepDenied'
          : null
    if (!key) continue
    const last = lines.at(-1)
    if (last?.key === key) {
      last.count += 1
      last.at = at
      continue
    }
    const tone =
      key === 'run.stepFailed'
        ? 'fail'
        : key === 'run.stepDenied' || key === 'run.stepStopped'
          ? 'quiet'
          : 'ok'
    lines.push({ at, key, tone, count: 1 })
  }
  return lines.map(({ at, key, tone, count }) => ({ at, tone, text: t(key, { count }) }))
}
