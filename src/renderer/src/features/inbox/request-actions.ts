import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from '@renderer/components/ui/toast'
import { hasAriaOverlay } from '@renderer/features/session/session-overlay'
import { AnswerPause, pauseHandlers } from '@renderer/lib/answer-pause'
import { errorMessage, host } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { containsActiveElement } from '@renderer/lib/protected-surface'
import { pageIsKept } from '@renderer/stores/kept-page'
import { useThreadsStore } from '@renderer/stores/threads'
import type { InboxRequestItem } from './requests-model'
import { sendInboxNote } from './send-note'
import {
  clearOptimisticRequest,
  refreshSessionRequests,
  requestHostOnline,
  useInboxRequestsStore,
} from './use-requests'

export interface RequestUndoRecord {
  key: string
  instance: string
  sessionId: string
  entryId: string | null
  isDecision: boolean
  title: string
  label: string
  hostIds?: (string | null)[]
  decision?: { version: number; optionId: string; answeredAt: number }
  /** Optional in-flight RPC promise so clicking Undo waits for the answer call to settle first. */
  settlePromise?: Promise<unknown>
}

const undoing = new WeakSet<RequestUndoRecord>()

export async function undoRequest(record: RequestUndoRecord): Promise<boolean> {
  if (undoing.has(record)) return false
  undoing.add(record)
  try {
    await record.settlePromise
  } catch {
    return false
  }
  const { sessionId, entryId, decision } = record
  const t = i18n.getFixedT(null, 'overview')
  if (pageIsKept(sessionId) || record.hostIds?.some((id) => !requestHostOnline(id))) {
    toast(t('inbox.requests.expired'))
    return false
  }
  try {
    if (record.isDecision && entryId) {
      const live =
        useThreadsStore.getState().replicas[sessionId]?.state?.byId[entryId] ??
        useInboxRequestsStore.getState().bySession[sessionId]?.entries.find((e) => e.id === entryId)
      if (
        !decision ||
        (live &&
          (live.kind !== 'decision' ||
            live.version !== decision.version ||
            (live.status !== 'waiting' &&
              (live.status !== 'answered' ||
                live.answer?.optionId !== decision.optionId ||
                live.answer?.answeredAt !== decision.answeredAt))))
      ) {
        toast(t('inbox.requests.expired'))
        return false
      }
      await host('decisions.undo', {
        sessionId,
        entryId,
        version: decision.version,
        answeredAt: decision.answeredAt,
      })
      clearOptimisticRequest(record.key)
      refreshSessionRequests(sessionId)
    } else {
      await sendInboxNote(sessionId, t('inbox.requests.pausePrompt'))
      toast(t('inbox.requests.pauseSent'))
    }
    return true
  } catch (caught) {
    toast(errorMessage(caught), undefined, { tone: 'warning' })
    undoing.delete(record)
    return false
  }
}

export function useRequestPause(
  current: InboxRequestItem | null,
  message?: { identity: string; title: string },
  { pauseOnMount = false }: { pauseOnMount?: boolean } = {},
) {
  const ref = useRef<HTMLDivElement>(null)
  const [pause] = useState(() => new AnswerPause())
  // A host may replace a permission in place without changing the inbox selection.
  const liveEntry = useThreadsStore((s) =>
    current?.source === 'entry'
      ? s.replicas[current.sessionId]?.state?.byId[current.entryId]
      : undefined,
  )
  const entry = liveEntry ?? (current?.source === 'entry' ? current.entry : undefined)
  const requestId =
    entry?.kind === 'tool' || entry?.kind === 'bot_work_request'
      ? entry.permission?.requestId
      : undefined
  const identity =
    current?.source === 'entry'
      ? JSON.stringify([current.sessionId, current.entryId, requestId, entry])
      : (current?.key ?? message?.identity)
  const previous = useRef(identity)
  useLayoutEffect(() => {
    // A keyed detail pane remounts on selection, even when the next request is already loaded.
    if (pauseOnMount) previous.current = undefined
    return () => pause.end()
  }, [pause, pauseOnMount])
  useLayoutEffect(() => {
    const changed = previous.current !== identity
    previous.current = identity
    const card = ref.current
    if (!changed) return
    if (!card || (!current && !message)) {
      pause.end()
      return
    }
    if (containsActiveElement(card) && !hasAriaOverlay(card)) card.focus({ preventScroll: true })
    card.scrollTo(0, 0)
    pause.start(card)
    if (current) pause.say([current.subtitleSession, current.title].filter(Boolean).join(' · '))
    else if (message) pause.say(message.title)
  })
  // Retry only reads the failed request. Keep the pause on its replacement answers.
  const handlers = pauseHandlers(
    (target) =>
      !target.closest('.k-oi-from') &&
      (current?.source !== 'loading' ||
        !target.closest('[data-kettu-region="inbox-request-error"]')),
    pause,
  )
  return { ref, pause, handlers }
}
