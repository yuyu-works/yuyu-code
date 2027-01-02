import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { quickStop } from '@shared/workflow-step-rows'
import type { TaskDeliveryEntry } from '@shared/thread'
import type { TaskSummary } from '@shared/workflow'
import { emitAppEvent } from '@renderer/app/events'
import { Button } from '@renderer/components/ui/button'
import { toast } from '@renderer/components/ui/toast'
import { Glyph } from '@renderer/features/shell/glyph'
import { CancelTaskDialog } from '@renderer/features/tasks/cancel-task-dialog'
import { currentStep, stepAt } from '@renderer/features/tasks/current-step'
import { OutputRows } from '@renderer/features/tasks/outputs'
import { useOutputs } from '@renderer/features/tasks/use-outputs'
import { endedText } from '@renderer/features/tasks/ended-text'
import { stepTitle } from '@renderer/features/tasks/model'
import { conclusionOf, stepDoing } from '@renderer/features/tasks/step-lines'
import { TaskRing } from '@renderer/features/tasks/task-ring'
import { useTaskSessions, useTaskView } from '@renderer/features/tasks/use-task'
import { withPart } from '@renderer/features/tasks/with-part'
import { runningFor } from '@renderer/lib/format'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { useNow } from '@renderer/lib/use-now'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'
import { stopTaskOnce, useTasksStore, useTaskStopping } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import { openArtifactTab } from '@renderer/stores/view'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { WORKFLOW_ICON } from '../new-session/workflow-picks'
import { readDraft, writeDraft } from '../composer/drafts'
import { TurnDots } from '../turn-dots'
import { WrittenMenu, WrittenNote } from './written-workflow'
import './workflow-return-card.css'

const MINUTE = 60_000

interface Props {
  sessionId: string
  taskId: string
  hostId: string | null
  suggestionId?: string
  delivery?: TaskDeliveryEntry
}

/**
 * The workflow a conversation handed work to, where the card that suggested it was: at work, stopped
 * with what it made, or back with its result. It starts no turn, and the conversation goes on
 * beside it.
 */
export function WorkflowReturnCard({ sessionId, taskId, hostId, suggestionId, delivery }: Props) {
  const { t } = useTranslation('tasks')
  const session = useSessionsStore((s) => s.byId[sessionId])
  const archived = useSessionsStore((s) => sessionArchived(s.byId, sessionId))
  const summary = useTasksStore((s) => s.summaries[taskId])
  const task =
    summary?.from?.sessionId === sessionId && hostOfPath(summary.projectPath) === hostId
      ? summary
      : undefined
  const away = isAway(useOtherHost(hostId)?.connection ?? null)
  const running = task?.status === 'running'
  const entry = useThreadsStore((s) => {
    if (delivery || running || !task) return delivery
    const thread = s.replicas[sessionId]?.state
    if (!thread) return
    for (let i = thread.order.length - 1; i >= 0; i--) {
      const item = thread.byId[thread.order[i]!]
      if (item?.kind === 'task_delivery' && item.taskId === taskId) return item
    }
    return
  })
  const open = () => openTaskOn(taskId, hostId)

  if (!session || (!task && !entry))
    return (
      <Frame
        tile={<Glyph icon={WORKFLOW_ICON} size={15} />}
        title={t('return.workflow')}
        actions={<OpenButton onClick={open} />}
      />
    )
  if (running)
    return (
      <Running
        sessionId={sessionId}
        task={task}
        hostId={hostId}
        away={away}
        archived={archived}
        onOpen={open}
      />
    )
  // Its result waits for the conversation to be taken out of the archive.
  if (task?.status === 'done' && !entry && archived)
    return (
      <Frame
        tile={<TaskRing task={task} size={16} />}
        title={withPart((title) => t('return.finished', { title }), <i>{task.title}</i>)}
        sub={t('return.restoreToReceive')}
        actions={<OpenButton onClick={open} />}
      />
    )
  return (
    <Ended
      sessionId={sessionId}
      projectPath={session.projectPath}
      taskId={taskId}
      task={task}
      entry={entry}
      hostId={hostId}
      suggestionId={suggestionId}
      disabled={away || archived}
      onOpen={open}
    />
  )
}

/** The card: its tile, what it is about over a line of its own, what to do, and what it holds. */
function Frame({
  tile,
  title,
  sub,
  quiet = false,
  side,
  actions,
  children,
}: {
  tile: ReactNode
  title: ReactNode
  sub?: ReactNode
  /** The words around the workflow's name step back, once it no longer runs. */
  quiet?: boolean
  side?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <section className="k-wfc">
      <header>
        <span className="k-wfc__tile">{tile}</span>
        <span className="k-wfc__title" data-quiet={quiet || undefined}>
          <b>{title}</b>
          {sub && <small>{sub}</small>}
        </span>
        {side && <span className="k-wfc__side">{side}</span>}
        {actions && <span className="k-wfc__acts">{actions}</span>}
      </header>
      {children && <div className="k-wfc__body">{children}</div>}
    </section>
  )
}

function OpenButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('tasks')
  return (
    <Button variant="outline" size="sm" className="k-wfc__btn" onClick={onClick}>
      {t('return.open')}
      <Glyph icon={ArrowRight01Icon} size={12} className="-mr-0.5 text-(--thread-muted)" />
    </Button>
  )
}

/** Runs an action the card asked for, one at a time, and says why one failed. */
function useAct(): [busy: boolean, act: (action: () => Promise<unknown>) => void] {
  const [busy, setBusy] = useState(false)
  const act = (action: () => Promise<unknown>) => {
    setBusy(true)
    void action()
      .catch((error: unknown) => toast(errorMessage(error)))
      .finally(() => setBusy(false))
  }
  return [busy, act]
}

function Running({
  sessionId,
  task,
  hostId,
  away,
  archived,
  onOpen,
}: {
  sessionId: string
  task: TaskSummary
  hostId: string | null
  away: boolean
  archived: boolean
  onOpen: () => void
}) {
  const { t } = useTranslation('tasks')
  const [confirm, setConfirm] = useState(false)
  const [busy, act] = useAct()
  const stopping = useTaskStopping(task.id)
  const { view } = useTaskView(task.id, !away)
  const step = currentStep(task)
  const stepSession = useSessionsStore((s) =>
    step?.sessionId ? s.byId[step.sessionId] : undefined,
  )
  const unread = !away && !stepSession && !step?.hostId ? (step?.sessionId ?? '') : ''
  useTaskSessions(task.id, unread, !!unread)
  const at = stepAt(task)
  const total = task.steps.length
  const name = step ? stepTitle(view?.workflow, step.id, step.name) : task.title
  const waits = task.error ? t('page.stuck') : task.needsYou ? t('return.waiting') : null
  const quick = quickStop(task, view?.deliverables)
  const stop = () => {
    if (!quick) return setConfirm(true)
    act(async () => {
      // The first step may have delivered something since the card was drawn.
      const store = useTasksStore.getState()
      const latest = await store.read(task.id)
      if (latest.status !== 'running' || latest.from?.sessionId !== sessionId) return
      if (!quickStop(latest, latest.deliverables)) return setConfirm(true)
      await stopTaskOnce(task.id, () =>
        store.request(hostId, () => hostAt(hostId, 'tasks.cancel', { taskId: task.id })),
      )
    })
  }
  return (
    <Frame
      tile={<TaskRing task={task} size={16} />}
      title={withPart((title) => t('return.running', { title }), <i>{task.title}</i>)}
      sub={
        away ? (
          t('return.offlineAt', { at, total })
        ) : waits ? (
          <>
            <strong data-tone={task.error ? 'bad' : 'wait'}>{waits}</strong>
            {t('separator')}
            {t('return.stepAt', { at, total, step: name })}
          </>
        ) : (
          t('return.progress', { doing: (step && stepDoing(step, stepSession)) ?? name, at, total })
        )
      }
      side={!away && !waits && task.running && <TurnDots phase="working" className="size-3.25" />}
      actions={
        <>
          {!away && !archived && (
            <Button
              size="sm"
              className="k-wfc__btn"
              variant={quick ? 'outline' : 'ghost'}
              disabled={busy || stopping}
              onClick={stop}
            >
              {t(quick ? 'return.quick' : 'return.stop')}
            </Button>
          )}
          <OpenButton onClick={onOpen} />
          {confirm && <CancelTaskDialog task={task} open={confirm} onOpenChange={setConfirm} />}
        </>
      }
    />
  )
}

function Ended({
  sessionId,
  projectPath,
  taskId,
  task,
  entry,
  hostId,
  suggestionId,
  disabled,
  onOpen,
}: {
  sessionId: string
  projectPath: string
  taskId: string
  task: TaskSummary | undefined
  entry: TaskDeliveryEntry | undefined
  hostId: string | null
  suggestionId?: string
  disabled: boolean
  onOpen: () => void
}) {
  const { t } = useTranslation('tasks')
  const now = useNow()
  const [busy, act] = useAct()
  const { view } = useTaskView(taskId, !!task && !entry && !disabled)
  const known = entry?.deliverables ?? view?.deliverables
  const outputs = useOutputs(known)
  const status = task?.status ?? entry?.status ?? 'cancelled'
  const name = <i title={task?.title ?? entry?.title}>{task?.title ?? entry?.title}</i>
  const steps = entry?.steps ?? task?.at ?? 1
  const at = task ? stepAt(task) : steps
  const endedAt = task?.endedAt
  const took = entry?.durationMs ?? (task && endedAt ? endedAt - task.createdAt : null)
  const tile = task ? <TaskRing task={task} size={16} /> : <Glyph icon={WORKFLOW_ICON} size={15} />
  const rows = outputs.length > 0 && (
    <OutputRows
      look="card"
      outputs={outputs}
      panel={sessionId}
      projectPath={projectPath}
      hostId={hostId}
    />
  )
  const again = suggestionId && (
    <Button
      size="sm"
      className="k-wfc__btn"
      variant={rows ? 'outline' : 'ghost'}
      disabled={disabled || busy}
      onClick={() =>
        act(async () => {
          const update = await hostAt(hostId, 'workflows.answerSuggestion', {
            id: suggestionId,
            answer: 'reconsider',
          })
          useSuggestionsStore.getState().receive(update)
        })
      }
    >
      {t('return.again')}
    </Button>
  )

  if (status !== 'done') {
    const stopped = status === 'cancelled'
    const title = withPart(
      (slot) => t(stopped ? 'return.stopped' : 'return.dropped', { title: slot }),
      name,
    )
    // One that ran for longer, or nobody knows how long, may have changed files without handing
    // anything in.
    const brief = took !== null && took !== undefined && took < 2 * MINUTE
    if (stopped && steps <= 1 && known && outputs.length === 0 && brief)
      return <Frame quiet tile={tile} title={title} sub={t('return.empty')} actions={again} />
    const step = task && currentStep(task)
    const why = entry?.conclusion || conclusionOf(view)
    return (
      <Frame quiet tile={tile} title={title} side={endedAt && endedText(endedAt, now)}>
        <p>
          {stopped
            ? step
              ? t('return.stoppedAt', {
                  at,
                  step: stepTitle(view?.workflow, step.id, step.name),
                })
              : t('return.stoppedAtStep', { at })
            : (why ?? t('return.droppedAt', { at }))}
        </p>
        {rows}
        <footer>
          {again}
          <Button size="sm" className="k-wfc__btn" variant="ghost" onClick={onOpen}>
            {t('return.record')}
          </Button>
        </footer>
      </Frame>
    )
  }

  const result = outputs.find((item) => item.kind === 'document')
  return (
    <Frame
      quiet
      tile={tile}
      title={
        <>
          <strong>{t('return.workflow')}</strong>{' '}
          {withPart((title) => t('return.done', { title }), name)}
        </>
      }
      side={
        <>
          {took !== null && took !== undefined && t('return.elapsed', { time: runningFor(took) })}
          {entry?.written && <WrittenMenu sessionId={sessionId} entry={entry} hostId={hostId} />}
        </>
      }
    >
      <p>{entry?.conclusion || conclusionOf(view) || t('return.complete', { steps })}</p>
      {rows}
      <footer>
        <Button
          size="sm"
          className="k-wfc__btn"
          onClick={() =>
            result ? openArtifactTab(sessionId, result.artifactId, { preview: true }) : onOpen()
          }
        >
          {t('return.result')}
        </Button>
        <Button
          size="sm"
          className="k-wfc__btn"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            if (!readDraft(sessionId)) writeDraft(sessionId, t('return.prompt'))
            emitAppEvent({ kind: 'draft-written', draft: sessionId, focus: true })
          }}
        >
          {t('return.continue')}
        </Button>
        {entry?.heldForUser && <small>{t('return.held')}</small>}
      </footer>
      {entry?.written && <WrittenNote sessionId={sessionId} entry={entry} hostId={hostId} />}
    </Frame>
  )
}
