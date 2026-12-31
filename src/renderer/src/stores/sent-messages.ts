// The thread can replace an optimistic row, but only the request's reply or receipt can clear a draft.

import { mayHaveArrived } from '@shared/pending-send'
import type { UserContent } from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { fileSendPayload, sendSessionMessage } from '@renderer/features/session/send-with-switch'
import { errorMessage, sessionHost } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { sendOnceKey } from '@renderer/lib/send-once'
import { showSending, suppressSuggestion } from './threads'

export function fileMessageError(reason: unknown): string {
  return mayHaveArrived(reason) ? i18n.t('errors.sendUnsure') : errorMessage(reason)
}

/** Key for checking whether the matching `sendMessage` request is already in flight. */
export function sentMessageKey(
  place: 'preview-chat' | 'file-note',
  sessionId: string,
  content: UserContent[],
  revision?: string | number,
  method: 'queue-current' | 'queue-file' = 'queue-file',
): string {
  const { payload } = fileSendPayload(place, sessionId, [content, revision], method)
  return sendOnceKey(place, sessionHost(sessionId), sessionId, payload)
}

/** File drafts stay in their editor until this call succeeds or its own late receipt arrives. */
export async function sendMessage({
  method = 'queue-file',
  place,
  sessionId,
  content,
  optimistic,
  revision,
  onRequest,
  onArrived,
}: {
  method?: 'queue-current' | 'queue-file'
  place: 'preview-chat' | 'file-note'
  sessionId: string
  content: UserContent[]
  optimistic: boolean
  /** Distinguishes an edit back to the same words from retrying the original request. */
  revision?: string | number
  onRequest?: (sessionId: string, requestId: string) => void
  onArrived?: () => void
}): Promise<{ itemId: string | null }> {
  const pending: {
    placeholder?: ReturnType<typeof showSending>
    release?: ReturnType<typeof suppressSuggestion>
  } = {}
  try {
    const { itemId } = await sendSessionMessage({
      method,
      place,
      sessionId,
      content,
      sent: [content, revision],
      onArrived,
      beforeSend: ({ requestId, again, switching }) => {
        onRequest?.(sessionId, requestId)
        emitAppEvent({ kind: 'message-sent', sessionId, content })
        // A retry may already be in the thread. A staged switch changes the receiving agent.
        if (optimistic && !again && !switching)
          pending.placeholder = showSending(sessionId, content)
        else pending.release = suppressSuggestion(sessionId)
      },
    })
    pending.release?.(false)
    pending.placeholder?.answered(itemId)
    return { itemId }
  } catch (error) {
    pending.placeholder?.cancel(true)
    pending.release?.(true)
    throw error
  }
}
