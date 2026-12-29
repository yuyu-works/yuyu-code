// Follows a message this window sent until its session has it. Over a poor connection the answer
// comes late or never, so the thread is what says whether the message arrived.

import { create } from 'zustand'
import type { UserContent } from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { isAnswerLost } from '@renderer/lib/host'
import {
  hasSent,
  findSendInGap,
  sendPoint,
  showSending,
  suppressSuggestion,
  useThreadsStore,
} from './threads'

interface SentMessagesStore {
  /**
   * By session id, for each message put back in the draft without an answer, which may still show
   * up: what stops looking for it.
   */
  unanswered: Record<string, readonly (() => void)[]>
}

export const useSentMessagesStore = create<SentMessagesStore>(() => ({ unanswered: {} }))

function setUnanswered(sessionId: string, stops: readonly (() => void)[]): void {
  useSentMessagesStore.setState((s) => {
    const unanswered = { ...s.unanswered }
    if (stops.length > 0) unanswered[sessionId] = stops
    else delete unanswered[sessionId]
    return { unanswered }
  })
}

const unansweredIn = (sessionId: string) =>
  useSentMessagesStore.getState().unanswered[sessionId] ?? []

/**
 * Follows a message from right before its request goes. With `shown`, the session is free, so the
 * message shows at the end of its thread at once. `arrived` is for one from the session's draft: it
 * runs once the session has the message, told by the answer or by the thread, whichever is first,
 * with `returned` when the message had been put back in the draft by then.
 */
export function followMessage(
  sessionId: string,
  content: UserContent[],
  { shown, arrived }: { shown: boolean; arrived?: (returned: boolean) => void },
): {
  /** The host took the message; `queued` when it waits in the session's queue. */
  answered: (queued: boolean) => void
  /** Whether the message is to be put back: false when only the answer to it was lost. */
  failed: (error: unknown) => boolean
} {
  emitAppEvent({ kind: 'message-sent', sessionId, content })
  // The draft goes whole, with what was put back in it.
  const earlier = arrived ? unansweredIn(sessionId) : []
  if (earlier.length > 0) {
    for (const stop of earlier) stop()
    setUnanswered(sessionId, [])
  }
  const point = sendPoint(sessionId)
  const unshow = shown ? showSending(sessionId, content, point) : null
  const release = shown ? null : suppressSuggestion(sessionId)
  let state: 'sent' | 'returned' | 'done' = 'sent'
  let lookedInGap = false
  const arrive = (): void => {
    if (state === 'done') return
    const returned = state === 'returned'
    state = 'done'
    stop()
    if (returned) {
      setUnanswered(
        sessionId,
        unansweredIn(sessionId).filter((other) => other !== stop),
      )
    }
    arrived?.(returned)
  }
  const stop = useThreadsStore.subscribe(({ replicas }, { replicas: before }) => {
    const now = replicas[sessionId]?.state
    const last = before[sessionId]?.state
    if (now?.order === last?.order && now?.session.queue === last?.session.queue) return
    if (hasSent(sessionId, point, content)) return arrive()
    // A lost reply can leave a message in the gap even after it went back to the draft.
    if (lookedInGap || !replicas[sessionId]?.gap) return
    lookedInGap = true
    queueMicrotask(() => {
      void findSendInGap(sessionId, () => state !== 'done').then((ok) => (lookedInGap = ok))
    })
  })
  return {
    answered: (queued) => {
      release?.(false)
      if (queued) unshow?.()
      arrive()
    },
    failed: (error) => {
      const lost = isAnswerLost(error)
      if (lost && state === 'done') {
        release?.(false)
        return false
      }
      unshow?.({ restoreSuggestion: true })
      release?.(true)
      if (lost && arrived) {
        state = 'returned'
        setUnanswered(sessionId, [...unansweredIn(sessionId), stop])
      } else {
        state = 'done'
        stop()
      }
      return true
    },
  }
}
