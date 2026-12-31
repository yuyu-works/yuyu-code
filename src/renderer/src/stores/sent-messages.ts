// The thread can replace an optimistic row, but only the request's reply or receipt can clear a draft.

import { mayHaveArrived } from '@shared/pending-send'
import type { UserContent } from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { errorMessage, host, sessionHost } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { sendOnce, sendOnceKey } from '@renderer/lib/send-once'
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
): string {
  return sendOnceKey(place, sessionHost(sessionId), sessionId, [content, revision])
}

/** File drafts stay in their editor until this call succeeds or its own late receipt arrives. */
export function sendMessage({
  place,
  sessionId,
  content,
  optimistic,
  revision,
  onRequest,
  onArrived,
}: {
  place: 'preview-chat' | 'file-note'
  sessionId: string
  content: UserContent[]
  optimistic: boolean
  /** Distinguishes an edit back to the same words from retrying the original request. */
  revision?: string | number
  onRequest?: (sessionId: string, requestId: string) => void
  onArrived?: () => void
}): Promise<{ itemId: string | null }> {
  return sendOnce({
    place,
    hostId: sessionHost(sessionId),
    scope: sessionId,
    sent: [content, revision],
    onArrived,
    send: async (requestId, again) => {
      onRequest?.(sessionId, requestId)
      emitAppEvent({ kind: 'message-sent', sessionId, content })
      // An unanswered send being retried might already be in the thread.
      const placeholder = optimistic && !again ? showSending(sessionId, content) : null
      const release = placeholder ? null : suppressSuggestion(sessionId)
      try {
        const reply = await host('sessions.queue', { sessionId, content, requestId })
        release?.(false)
        placeholder?.answered(reply.itemId)
        return reply
      } catch (error) {
        placeholder?.cancel(true)
        release?.(true)
        throw error
      }
    },
  })
}
