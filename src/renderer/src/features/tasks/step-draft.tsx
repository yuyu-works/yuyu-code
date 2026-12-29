import { Alert02Icon, Cancel01Icon, File01Icon, Image01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { TaskStepDraft } from '@shared/task-workbench'
import { Glyph } from '@renderer/features/shell/glyph'
import { hostAt } from '@renderer/lib/host'
import { sendOnce } from '@renderer/lib/send-once'
import { cn } from '@renderer/lib/utils'
import { useTasksStore } from '@renderer/stores/tasks'
import { ensureStepAttachmentsUploaded, type StepAttachmentDraft } from './step-attachments'

export async function retriggerStepWithDraft(
  targetHostId: string | null,
  targetTaskId: string,
  targetStepId: string,
  liveDraft: TaskStepDraft<StepAttachmentDraft>,
  sentTextVersion: number,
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

export function StepDraftAttachments({
  attachments,
  sending,
  onRemove,
}: {
  attachments: readonly StepAttachmentDraft[]
  sending: boolean
  onRemove: (item: StepAttachmentDraft) => void
}) {
  const { t: tc } = useTranslation('composer')
  if (!attachments.length) return null
  return (
    <div className="flex flex-wrap gap-1.5 px-1">
      {attachments.map((item) => (
        <span
          key={item.id}
          title={item.error}
          className={cn(
            'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-[calc(11px*var(--ui-scale))]',
            item.error
              ? 'border border-danger/40 bg-(--danger-tint) text-danger'
              : 'bg-subtle text-primary',
          )}
        >
          <Glyph
            icon={
              item.error
                ? Alert02Icon
                : item.attachment.kind === 'image'
                  ? Image01Icon
                  : File01Icon
            }
            size={11}
            className={cn('shrink-0', item.error ? 'text-danger' : 'text-secondary')}
          />
          <span className="max-w-36 truncate">{item.attachment.name}</span>
          <button
            type="button"
            aria-label={tc('attachments.remove', { name: item.attachment.name })}
            disabled={sending}
            onClick={() => onRemove(item)}
            className="text-tertiary hover:text-danger disabled:opacity-45"
          >
            <Glyph icon={Cancel01Icon} size={10} />
          </button>
        </span>
      ))}
    </div>
  )
}
