import { toast } from '@renderer/components/ui/toast'
import { sendErrorMessage } from '@renderer/lib/send-once'
import { pageIsKept } from '@renderer/stores/kept-page'
import { rememberCard, useReplyCardsStore } from '@renderer/stores/reply-cards'
import { sendSessionMessage } from '../send-with-switch'

/**
 * Folds to the pending label until the host accepts the message, or to the answer
 * immediately for cards without a pending label. A failed send reopens the card.
 */
export function sendFromCard(
  sessionId: string,
  key: string,
  text: string,
  shown: string | null,
  pending?: string,
): void {
  const memory = () => useReplyCardsStore.getState().byKey[key]
  if (pageIsKept(sessionId) || memory()?.pending) return
  let attempt: string | undefined
  const body = memory()?.body
  if (shown !== null && !pending) rememberCard(key, { sent: shown, attempt, open: false })
  const current = () => memory()?.attempt === attempt
  const arrived = () => {
    if (shown === null || !current() || (attempt && memory()?.body !== body)) return
    rememberCard(key, { sent: shown, pending: undefined, attempt: undefined })
  }
  // An answer such as "/api" is words, not one of the agent's commands.
  const said = text.startsWith('/') ? ` ${text}` : text
  sendSessionMessage({
    sessionId,
    content: [{ type: 'text', text: said }],
    method: 'prompt',
    place: 'reply-card',
    sent: [key, said],
    beforeSend: ({ requestId }) => {
      if (!pending) return
      // Retrying the same timed-out message reuses its original confirmation callback.
      attempt = requestId
      rememberCard(key, { sent: undefined, pending, attempt, open: false })
    },
    onArrived: arrived,
  }).then(
    () => {
      if (pending) arrived()
    },
    (error: unknown) => {
      if (!current()) return
      rememberCard(key, {
        saving: undefined,
        ...(shown !== null ? { sent: undefined, pending: undefined } : {}),
      })
      toast(sendErrorMessage(error), undefined, { tone: 'warning' })
    },
  )
}
