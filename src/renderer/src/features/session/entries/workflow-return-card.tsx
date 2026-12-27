import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { quickStop } from '@shared/workflow-step-rows'
import type { TaskDeliveryEntry } from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { Button } from '@renderer/components/ui/button'
import { toast } from '@renderer/components/ui/toast'
import { DeliverableRows } from '@renderer/features/tasks/deliverables'
import { CancelTaskDialog } from '@renderer/features/tasks/task-menu'
import { TaskRing } from '@renderer/features/tasks/task-ring'
import { useTaskView } from '@renderer/features/tasks/use-task'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'
import { useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import { openArtifactTab } from '@renderer/stores/view'
import { agentName } from '@renderer/stores/agents'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { readDraft, writeDraft } from '../composer/drafts'

import { WrittenWorkflow } from './written-workflow'

interface Props {
  sessionId: string
  taskId: string
  hostId: string | null
  suggestionId?: string
  delivery?: TaskDeliveryEntry
}

export function WorkflowReturnCard({ sessionId, taskId, hostId, suggestionId, delivery }: Props) {
  const { t } = useTranslation('tasks')
  const session = useSessionsStore((s) => s.byId[sessionId])
  const summary = useTasksStore((s) => s.summaries[taskId])
  const task =
    summary?.from?.sessionId === sessionId && hostOfPath(summary.projectPath) === hostId
      ? summary
      : undefined
  const disabled = isAway(useOtherHost(hostId)?.connection ?? null) || !!session?.archivedAt
  const running = task?.status === 'running'
  const { view } = useTaskView(taskId, !!task && !disabled && (running || !delivery))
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
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const open = () => openTaskOn(taskId, hostId)
  if (!session || (!task && !entry))
    return (
      <button type="button" className="text-small text-link" onClick={open}>
        {t('return.open')} · {t('return.workflow')}
      </button>
    )
  const title = task?.title ?? entry?.title
  const at = task?.at ?? entry?.steps ?? 1
  const step =
    task?.steps.find(
      (item) => item.state === 'running' || item.state === 'needs_you' || item.state === 'error',
    ) ?? task?.steps[at - 1]
  const name = step?.generatedTitle || step?.name || title
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  if (running) {
    const quick = quickStop(task, view?.deliverables)
    const stop = () => {
      if (!quick) return setConfirm(true)
      void act(async () => {
        // The first step may have delivered something since the card rendered.
        const store = useTasksStore.getState()
        const latest = await store.read(taskId)
        if (latest.status !== 'running' || latest.from?.sessionId !== sessionId) return
        if (!quickStop(latest, latest.deliverables)) return setConfirm(true)
        await store.request(hostId, () => hostAt(hostId, 'tasks.cancel', { taskId }))
      })
    }
    return (
      <section className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-(--thread-line) px-3 py-2 text-small">
        <TaskRing task={task} size={16} />
        <div className="min-w-24 flex-1">
          <div className="truncate font-medium">{t('return.running', { title })}</div>
          <div className="truncate text-hint text-(--thread-muted)">
            {(task.needsYou || task.error) && (
              <strong className="text-warning">{t('return.waiting')} · </strong>
            )}
            {t('return.progress', { step: name, at, total: task.steps.length })}
          </div>
        </div>
        <Button size="xs" variant="outline" onClick={open}>
          {t('return.open')}
        </Button>
        <Button size="xs" disabled={disabled || busy} variant="quiet" onClick={stop}>
          {t(quick ? 'return.quick' : 'return.stop')}
        </Button>
        {confirm && <CancelTaskDialog task={task} open={confirm} onOpenChange={setConfirm} />}
      </section>
    )
  }

  const outputs = entry?.deliverables ?? view?.deliverables
  const status = task?.status ?? entry?.status
  const done = status === 'done'
  const conclusion =
    entry?.conclusion ||
    view?.rounds
      .findLast((round) => round.note?.trim())
      ?.note?.trim()
      .split('\n')[0]
  const again = () =>
    suggestionId &&
    void act(async () => {
      const update = await hostAt(hostId, 'workflows.answerSuggestion', {
        id: suggestionId,
        answer: 'reconsider',
      })
      useSuggestionsStore.getState().receive(update)
    })
  const chat = () => {
    if (!readDraft(sessionId)) writeDraft(sessionId, t('return.prompt'))
    emitAppEvent({ kind: 'draft-written', draft: sessionId, focus: true })
  }
  const result = outputs?.find((item) => item.kind === 'document')
  return (
    <section className="my-1 flex min-w-0 flex-col gap-2 rounded-xl bg-(--thread-hover) px-3.5 py-3 text-small">
      <header className="flex min-w-0 items-center gap-2 font-medium">
        {task && <TaskRing task={task} size={16} />}
        <span className="min-w-0 flex-1 truncate">
          {t(done ? 'return.done' : status === 'dropped' ? 'return.dropped' : 'return.stopped', {
            title,
          })}
        </span>
        <button type="button" className="text-hint text-link" onClick={open}>
          {t('return.record')}
        </button>
      </header>
      {!done && (
        <p className="text-(--thread-muted)">
          {at <= 1 && outputs?.length === 0
            ? t('return.empty')
            : t('return.stoppedAt', { at, step: name })}
        </p>
      )}
      {(done || status === 'dropped') && (
        <p>{conclusion || (done ? t('return.complete', { steps: entry?.steps ?? at }) : '')}</p>
      )}
      {outputs && (
        <DeliverableRows
          deliverables={outputs}
          panel={sessionId}
          projectPath={session.projectPath}
          local={hostId === null}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {done ? (
          <>
            <Button
              variant="outline"
              size="xs"
              onClick={() =>
                result ? openArtifactTab(sessionId, result.artifactId, { preview: true }) : open()
              }
            >
              {t('return.result')}
            </Button>
            <Button size="xs" disabled={disabled} onClick={chat}>
              {t('return.continue')}
            </Button>
            {entry?.heldForUser && (
              <span className="text-hint text-(--thread-faint)">{t('return.held')}</span>
            )}
          </>
        ) : (
          suggestionId && (
            <Button variant="outline" size="xs" disabled={disabled || busy} onClick={again}>
              {t('return.again')}
            </Button>
          )
        )}
      </div>
      {entry?.written && (
        <WrittenWorkflow
          sessionId={sessionId}
          entry={entry}
          hostId={hostId}
          agent={agentName(entry.written.agentId, hostId)}
        />
      )}
    </section>
  )
}
