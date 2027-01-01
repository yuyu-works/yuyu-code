import { useRef, useState } from 'react'
import { PauseCircleIcon, StopCircleIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { hostOfSessionKey } from '@shared/session-keys'
import type { SessionView } from '@shared/thread'
import type { HeldByUser, TaskStepSummary, TaskSummary } from '@shared/workflow'
import { toast } from '@renderer/components/ui/toast'
import { composerRunState } from '@renderer/features/session/composer/composer-state'
import { Glyph } from '@renderer/features/shell/glyph'
import { errorMessage, hostAt, taskHost } from '@renderer/lib/host'
import { isHostOnline, otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { pageIsKept, useKeptPageUnavailable } from '@renderer/stores/kept-page'
import { sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import { CancelTaskDialog } from './cancel-task-dialog'
import { stepTitle } from './model'
import { taskHostAvailable, useTaskStop } from './use-task-stop'
import { useWorkflowSource } from './use-workflow-source'
import {
  afterWorkflowStopped,
  cancelWorkflowNow,
  navigateToWorkflowOrigin,
  resolveWorkflowStepTrayMode,
  retryHeldStep,
  stepHeldState,
} from './workflow-stop'

type Action = 'retry' | 'cancel'

// A step created on another computer has no local SessionTaskRef. Match only qualified
// session IDs from the task store, sharing one lookup across open composers per snapshot.
const remoteSteps = new WeakMap<Record<string, TaskSummary>, Map<string, TaskSummary>>()

function remoteStepTask(summaries: Record<string, TaskSummary>, sessionId: string) {
  let index = remoteSteps.get(summaries)
  if (!index) {
    index = new Map()
    for (const task of Object.values(summaries)) {
      if (task.status !== 'running' && task.status !== 'cancelled') continue
      for (const step of task.steps) {
        if (step.hostId && step.sessionId) index.set(step.sessionId, task)
      }
    }
    remoteSteps.set(summaries, index)
  }
  return index.get(sessionId)
}

function HeldActions({
  task,
  step,
  mode,
}: {
  task: TaskSummary
  step: TaskStepSummary
  mode: HeldByUser
}) {
  const { t } = useTranslation(['tasks', 'common'])
  const stop = useTaskStop(task)
  const source = useWorkflowSource(task)
  const inFlight = useRef(false)
  const [busy, setBusy] = useState<Action | null>(null)
  const sessionId = step.sessionId!
  const worker = hostOfSessionKey(sessionId)
  const online = (state = useHostsStore.getState()) =>
    worker === null || isHostOnline(otherHosts(state).find((h) => h.id === worker)?.connection)
  const connected = useHostsStore(online)
  // An open session can still look idle while its host reconnects and refreshes it.
  const stale = useThreadsStore((state) => {
    const replica = state.replicas[sessionId]
    return replica?.stale || replica?.status === 'error'
  })
  const unavailable = useKeptPageUnavailable(sessionId) || stale

  function canResume() {
    const replica = useThreadsStore.getState().replicas[sessionId]
    if (replica?.status !== 'ready' || replica.stale) return false
    const session = replica.state?.session
    if (!session || !online() || pageIsKept(sessionId)) return false
    return !composerRunState(session).showStopWhenEmpty
  }

  function matches(summary: TaskSummary) {
    const current = summary.steps.find((s) => s.id === step.id)
    return (
      summary.status === 'running' &&
      summary.archivedAt == null &&
      current?.rounds === step.rounds &&
      current.sessionId === sessionId &&
      current.hostId === step.hostId &&
      current.heldByUser === mode
    )
  }

  // A retained list can still show a previous round after the task host reconnects.
  async function verify() {
    const owner = taskHost(task.id)
    const ref = useSessionsStore.getState().byId[sessionId]?.task
    const roundId = ref?.roundId ?? step.roundSessions?.find((r) => r.n === step.rounds)?.roundId
    const live = await useTasksStore.getState().request(owner, async () => {
      const fresh = await hostAt(owner, 'tasks.get', { taskId: task.id })
      if (fresh.id !== task.id || !taskHostAvailable(task, owner))
        throw new Error(t('common:deepLink.hostUnavailable'))
      // A list can replace the summary and drop the old view while get is in flight.
      const latest = useTasksStore.getState().summaries[task.id]
      if (latest && latest !== task && latest.updatedAt >= fresh.updatedAt && !matches(latest))
        throw new Error(t('common:listFailed.retry'))
      return fresh
    })
    const round = live.rounds.findLast((r) => r.stepId === step.id)
    return (
      useTasksStore.getState().views[task.id] === live &&
      taskHostAvailable(task, owner) &&
      matches(live) &&
      round?.n === step.rounds &&
      (!roundId || round.id === roundId) &&
      round.sessionId === sessionId &&
      round.heldByUser === mode &&
      (round.state === 'working' || round.state === 'picking')
    )
  }

  function available() {
    if (inFlight.current) return false
    if (taskHostAvailable(task)) return true
    toast(t('common:deepLink.hostUnavailable'))
    return false
  }

  function start(action: Action) {
    inFlight.current = true
    setBusy(action)
  }

  function finish() {
    inFlight.current = false
    setBusy(null)
  }

  async function run(action: Action) {
    if (action === 'retry' && !canResume()) return
    if (!available() || stop.dialog.open) return
    if (action === 'cancel' && mode === 'talking') {
      stop.request()
      return
    }
    start(action)
    try {
      if (!(await verify())) return
      if (action === 'retry') {
        if (canResume()) await retryHeldStep(task.id, step.id)
      } else await cancelWorkflowNow(task)
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      finish()
    }
  }

  const actions: Action[] = mode === 'stopped' ? ['retry', 'cancel'] : ['cancel', 'retry']
  return (
    <>
      {actions.map((action, index) => (
        <button
          key={action}
          type="button"
          className={
            index === 0 ? 'ks-tray-btn ks-tray-btn--quiet' : 'ks-tray-btn ks-tray-btn--primary'
          }
          disabled={
            busy !== null || stop.dialog.open || (action === 'retry' && (!connected || unavailable))
          }
          aria-busy={busy === action || undefined}
          onClick={() => void run(action)}
        >
          {t(action === 'retry' ? 'stepTray.keepGoing' : 'stepTray.stopWorkflow')}
        </button>
      ))}
      {stop.dialog.open && (
        <CancelTaskDialog
          {...stop.dialog}
          beforeCancel={verify}
          onCancelStart={() => {
            if (!available() || !stop.dialog.onCancelStart()) return false
            start('cancel')
          }}
          onCancelSettled={finish}
          onCancelled={(target) => afterWorkflowStopped(target, !source)}
        />
      )}
    </>
  )
}

export function WorkflowStepTrayRow({
  session,
}: {
  session: Pick<SessionView, 'id' | 'status' | 'waitingBackground' | 'heldOutside'>
}) {
  const { t } = useTranslation('tasks')
  const ref = useSessionsStore((s) => s.byId[session.id]?.task)
  const archived = useSessionsStore((s) => sessionArchived(s.byId, session.id))
  const task = useTasksStore((s) => {
    if (archived) return undefined
    return ref ? s.summaries[ref.taskId] : remoteStepTask(s.summaries, session.id)
  })
  const view = useTasksStore((s) => (task ? s.views[task.id] : undefined))
  if (!task || task.archivedAt != null) return null

  const step = task.steps.find((item) => item.sessionId === session.id)
  if (!step || (ref && step.id !== ref.stepId)) return null
  const round = ref?.round ?? step.roundSessions?.find((r) => r.sessionId === session.id)?.n
  if (round != null && round !== step.rounds) return null
  const mode = resolveWorkflowStepTrayMode({
    taskStatus: task.status,
    held: stepHeldState(task, view, session.id, step.id),
    sessionRun: session,
  })
  if (!mode) return null

  const name = stepTitle(view?.workflow, step.id, step.displayName ?? step.name)
  const title =
    mode === 'cancelled'
      ? t('stepTray.workflowStoppedTitle')
      : t(mode === 'talking' ? 'stepTray.talkingTitle' : 'stepTray.stoppedTitle', { step: name })
  const note =
    mode === 'cancelled'
      ? t('stepTray.workflowStoppedNote')
      : t(mode === 'talking' ? 'stepTray.talkingNote' : 'stepTray.stoppedNote')

  return (
    <section
      className="ks-tray__section"
      data-section="workflow"
      data-workflow-tray={mode}
      aria-live="polite"
    >
      <div className="ks-row ks-workflow-row" role="status">
        <span className="ks-workflow-row__lead">
          <span className="ks-row__mark" aria-hidden>
            <Glyph icon={mode === 'cancelled' ? StopCircleIcon : PauseCircleIcon} size={16} />
          </span>
          <span className="ks-row__text">
            <b>{title}</b>
            <i aria-hidden>·</i>
            <span className="ks-row__sub">{note}</span>
          </span>
        </span>
        <div className="ks-row__end">
          {mode === 'cancelled' ? (
            task.from?.sessionId && (
              <button
                type="button"
                className="ks-tray-btn ks-tray-btn--quiet"
                onClick={() => navigateToWorkflowOrigin(task)}
              >
                {t('stepTray.backToOrigin')}
              </button>
            )
          ) : (
            <HeldActions key={session.id} task={task} step={step} mode={mode} />
          )}
        </div>
      </div>
    </section>
  )
}
