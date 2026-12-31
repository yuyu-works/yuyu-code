import type { TaskStepDraft } from '@shared/task-workbench'
import { hostAt } from '@renderer/lib/host'
import { sendOnce } from '@renderer/lib/send-once'
import { useTasksStore } from '@renderer/stores/tasks'
import { ensureStepAttachmentsUploaded, type StepAttachmentDraft } from './step-attachments'

export async function retriggerStepWithDraft(
  targetHostId: string | null,
  targetTaskId: string,
  targetStepId: string,
  liveDraft: TaskStepDraft<StepAttachmentDraft>,
  sentTextVersion: number,
  stillCurrent?: () => boolean,
): Promise<boolean> {
  const sentText = liveDraft.text
  const trimmed = sentText.trim()
  const currentDrafts = liveDraft.attachments
  const submittedAttachmentIds = new Set(currentDrafts.map((item) => item.id))
  let readyAttachments: StepAttachmentDraft['attachment'][] = []
  if (currentDrafts.length > 0) {
    const prepared = await ensureStepAttachmentsUploaded(currentDrafts, {
      hostId: targetHostId,
    })
    if (stillCurrent && !stillCurrent()) return false
    if (useTasksStore.getState().summaries[targetTaskId]) {
      useTasksStore
        .getState()
        .mergeStepDraftAttachments(targetTaskId, targetStepId, prepared.drafts)
    }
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
