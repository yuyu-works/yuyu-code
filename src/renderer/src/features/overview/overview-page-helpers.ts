import type { AgentInboxItem } from '@shared/agent-inbox'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { queryProtectedOverlayLayers } from '@renderer/lib/protected-surface'
import type { InboxRequestItem } from '../inbox/requests-model'
import type { ReviewFilterKind } from './use-overview'

export type ReviewCategory = Exclude<ReviewFilterKind, 'all'>

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type.toLowerCase()
    return type !== 'checkbox' && type !== 'radio'
  }
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.closest('[role="textbox"], [role="combobox"]') !== null
}

const BLOCKING_POPUP_SELECTOR =
  '[role="dialog"]:not(.ui-prc__card), [role="alertdialog"], [role="menu"], [data-slot="command-dialog"]'

export function hasBlockingPopup(): boolean {
  return (
    document.querySelector(BLOCKING_POPUP_SELECTOR) !== null ||
    queryProtectedOverlayLayers(BLOCKING_POPUP_SELECTOR).length > 0
  )
}

export function messageKey(id: string): string {
  return `msg:${id}`
}

export function botDeliveryKey(id: string): string {
  return `bot-delivery:${id}`
}

export function categoryOfBlocking(item: InboxRequestItem): ReviewCategory {
  if (item.requestKind === 'permission' || item.requestKind === 'access') return 'permission'
  return 'plan'
}

export function categoryOfMessage(item: AgentInboxItem): ReviewCategory {
  if (item.kind === 'failed') return 'failure'
  if (item.options && item.options.length > 0) return 'plan'
  return 'delivery'
}

export function showNoteDeliveryFailure(
  error: unknown,
  retryNote: (() => Promise<void>) | null,
  failureTitle: string,
  retryLabel: string,
  successTitle: string,
): void {
  const action = retryNote
    ? {
        label: retryLabel,
        onClick: () => {
          void retryNote().then(
            () => toast(successTitle, undefined, { tone: 'success' }),
            (nextError) =>
              showNoteDeliveryFailure(nextError, retryNote, failureTitle, retryLabel, successTitle),
          )
        },
      }
    : undefined
  toast(failureTitle, action, {
    tone: 'warning',
    description: errorMessage(error),
    duration: Infinity,
  })
}
