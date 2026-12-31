import type { TaskStepDraft } from '@shared/task-workbench'
import type { TaskSummary, TaskView } from '@shared/workflow'
import { toast } from '@renderer/components/ui/toast'
import { hostAt, taskHost } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { sendOnce } from '@renderer/lib/send-once'
import { useTasksStore } from '@renderer/stores/tasks'
import { latestRound } from './model'
import { sameTaskRound } from './same-task-round'
import { ensureStepAttachmentsUploaded, type StepAttachmentDraft } from './step-attachments'

export async function retriggerStepWithDraft(
  targetHostId: string | null,
  task: TaskSummary,
  view: TaskView,
  targetStepId: string,
  liveDraft: TaskStepDraft<StepAttachmentDraft>,
  sentTextVersion: number,
  retryStillMounted?: () => boolean,
): Promise<boolean> {
  const targetTaskId = task.id
  const step = task.steps.find((item) => item.id === targetStepId)
  const round = latestRound(view, targetStepId)
  const stillCurrent = () => {
    const state = useTasksStore.getState()
    const live = state.summaries[targetTaskId]
    const detail = state.views[targetTaskId]
    const liveStep = live?.steps.find((item) => item.id === targetStepId)
    const liveRound = latestRound(detail, targetStepId)
    if (
      live &&
      detail &&
      step &&
      liveStep &&
      state.hosts[targetTaskId] === targetHostId &&
      taskHost(targetTaskId) === targetHostId &&
      (!retryStillMounted ||
        (retryStillMounted() && live === task && detail.status === 'cancelled')) &&
      (task === live || sameTaskRound(task, live)) &&
      (view === detail || sameTaskRound(view, detail)) &&
      live.status === task.status &&
      detail.status === view.status &&
      liveStep.state === step.state &&
      liveStep.hostId === step.hostId &&
      liveStep.heldByUser === step.heldByUser &&
      liveRound?.hostId === round?.hostId &&
      liveRound?.heldByUser === round?.heldByUser &&
      liveRound?.id === round?.id &&
      liveRound?.n === round?.n &&
      liveRound?.sessionId === round?.sessionId &&
      liveRound?.state === round?.state
    )
      return true
    toast(i18n.t('tasks:workbench.retriggerChanged'), undefined, { tone: 'warning' })
    return false
  }
  const sentText = liveDraft.text
  const trimmed = sentText.trim()
  const currentDrafts = liveDraft.attachments
  const submittedAttachmentIds = new Set(currentDrafts.map((item) => item.id))
  let readyAttachments: StepAttachmentDraft['attachment'][] = []
  if (currentDrafts.length > 0) {
    if (!stillCurrent()) return false
    const prepared = await ensureStepAttachmentsUploaded(currentDrafts, {
      hostId: targetHostId,
    })
    if (!stillCurrent()) return false
    useTasksStore.getState().mergeStepDraftAttachments(targetTaskId, targetStepId, prepared.drafts)
    if (!prepared.ok) {
      if (useTasksStore.getState().summaries[targetTaskId]) {
        useTasksStore.getState().setStepDraftError(targetTaskId, targetStepId, prepared.error)
      }
      return false
    }
    readyAttachments = prepared.attachments
  }
  const clearSent = () =>
    useTasksStore.getState().clearStepDraft(targetTaskId, targetStepId, {
      mode: 'all',
      onlyIfTextEquals: sentText,
      onlyIfTextVersion: sentTextVersion,
      onlyAttachmentIds: submittedAttachmentIds,
    })
  if (!stillCurrent()) return false
  await sendOnce({
    place: 'task-retrigger',
    hostId: targetHostId,
    scope: targetTaskId,
    sent: [targetStepId, trimmed, readyAttachments],
    send: (requestId) =>
      useTasksStore.getState().request(targetHostId, () =>
        hostAt(targetHostId, 'tasks.retriggerStep', {
          taskId: targetTaskId,
          stepId: targetStepId,
          ...(trimmed ? { text: trimmed } : {}),
          ...(readyAttachments.length > 0 ? { attachments: readyAttachments } : {}),
          requestId,
        }),
      ),
    onArrived: clearSent,
  })
  clearSent()
  return true
}
