import { Alert02Icon, Cancel01Icon, File01Icon, Image01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Glyph } from '@renderer/features/shell/glyph'
import { cn } from '@renderer/lib/utils'
import type { StepAttachmentDraft } from './step-attachments'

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
              item.error ? Alert02Icon : item.attachment.kind === 'image' ? Image01Icon : File01Icon
            }
            size={11}
            className={cn('shrink-0', item.error ? 'text-danger' : 'text-secondary')}
          />
          <span className="max-w-36 truncate" title={item.error ?? item.attachment.name}>
            {item.attachment.name}
          </span>
          <button
            type="button"
            aria-label={tc('attachments.remove', { name: item.attachment.name })}
            disabled={sending}
            onClick={() => onRemove(item)}
            className="-m-1.25 grid size-5 shrink-0 place-items-center text-tertiary hover:text-danger disabled:opacity-45"
          >
            <Glyph icon={Cancel01Icon} size={10} />
          </button>
        </span>
      ))}
    </div>
  )
}
