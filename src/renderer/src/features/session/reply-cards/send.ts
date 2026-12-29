import { toast } from '@renderer/components/ui/toast'
import { sendErrorMessage } from '@renderer/lib/send-once'
import { pageIsKept } from '@renderer/stores/kept-page'
import { rememberCard } from '@renderer/stores/reply-cards'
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
  if (pageIsKept(sessionId)) return
  if (shown !== null) rememberCard(key, { sent: pending ?? shown, open: false })
  // An answer such as "/api" is words, not one of the agent's commands.
  const said = text.startsWith('/') ? ` ${text}` : text
  sendSessionMessage({
    sessionId,
    content: [{ type: 'text', text: said }],
    method: 'prompt',
    place: 'reply-card',
    sent: [key, said],
    onArrived: () => {
      if (shown !== null) rememberCard(key, { sent: shown })
    },
  }).then(
    () => {
      if (pending && shown !== null) rememberCard(key, { sent: shown })
    },
    (error: unknown) => {
      rememberCard(key, { saving: undefined, ...(shown !== null ? { sent: undefined } : {}) })
      toast(sendErrorMessage(error), undefined, { tone: 'warning' })
    },
  )
}
