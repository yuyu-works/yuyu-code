import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import { toast } from '@renderer/components/ui/toast'
import { dismissStaleRequest } from '@renderer/features/inbox/use-requests'
import { errorCode, errorMessage } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useWebHostStore } from '@renderer/stores/web-host'
import type { OverviewAnswerHint } from '@shared/overview-own-answer'
import { useOverviewAnswerObserver } from './answer-observer'
import { answeredBy } from './helpers'

function answerHintOfKey(key: string): OverviewAnswerHint | undefined {
  if (
    key === 'deny' ||
    key === 'decline' ||
    key === 'keep' ||
    key === 'skip' ||
    key === 'later' ||
    key === 'none' ||
    key === '__stop__'
  ) {
    return 'denied'
  }
  if (
    key === 'allow' ||
    key === 'confirm' ||
    key === 'change' ||
    key === 'publish' ||
    key === 'once' ||
    key === 'session' ||
    key === 'always'
  ) {
    return 'allowed'
  }
  return undefined
}

/**
 * The state of answering a waiting card: what is on its way, what failed, and whether the host is
 * out of reach, since an answer cannot reach a host that is not connected.
 */
export function useAnswering(sessionId: string, respondSessionId?: string, identity?: string) {
  const { t } = useTranslation('session')
  const targetSessionId = respondSessionId ?? sessionId
  const hostId = useSessionsStore((s) => hostOfPath(s.byId[sessionId]?.projectPath ?? ''))
  const respondHostId = useSessionsStore((s) =>
    hostOfPath(s.byId[targetSessionId]?.projectPath ?? ''),
  )
  const other = useOtherHost(hostId)
  const respondOther = useOtherHost(respondHostId)
  const kept = useKeptPage(sessionId)
  const respondKept = useKeptPage(targetSessionId)
  const away =
    isAway(other?.connection ?? null) ||
    isAway(respondOther?.connection ?? null) ||
    kept ||
    respondKept
  const served = useWebHostStore((s) => s.host?.name ?? null)
  const [answerIdentity, setAnswerIdentity] = useState(identity)
  const [answering, setAnswering] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inFlightRef = useRef<symbol | null>(null)
  const overviewAnswer = useOverviewAnswerObserver()

  // A decision can be answered and reopened in the very same component, even
  // before the receipt for the previous action arrives.
  if (answerIdentity !== identity) {
    setAnswerIdentity(identity)
    if (identity !== undefined) {
      setAnswering(null)
      setError(null)
    }
  }
  useLayoutEffect(() => {
    if (identity !== undefined) inFlightRef.current = null
  }, [identity])

  // If a request already resolved (waiting for the thread patch to fold the card) and the remote
  // host disconnects or resyncs while the card is still mounted, unlock so it never stays stuck.
  useEffect(() => {
    if (answering === null || (hostId === null && respondHostId === null)) return
    return window.kettu?.hosts?.onSession((eventHostId, change) => {
      if (eventHostId !== hostId && eventHostId !== respondHostId) return
      if (
        (change.kind === 'closed' || change.kind === 'open' || change.kind === 'resync') &&
        !inFlightRef.current
      ) {
        setAnswering(null)
      }
    })
  }, [answering, hostId, respondHostId])

  useEffect(() => {
    if (away && answering !== null && !inFlightRef.current) {
      setAnswering(null)
    }
  }, [away, answering])

  /** Sends the answer under `key`; false when it did not go, after saying why. */
  const send = async (key: string, request: () => Promise<void>): Promise<boolean> => {
    if (pageIsKept(sessionId) || pageIsKept(targetSessionId) || inFlightRef.current) return false
    const requestId = Symbol()
    inFlightRef.current = requestId
    setAnswering(key)
    setError(null)
    const finish = key === 'undo' ? null : overviewAnswer?.begin(answerHintOfKey(key))
    try {
      await request()
      finish?.('succeeded')
      if (inFlightRef.current !== requestId) return false
      inFlightRef.current = null
      return true
    } catch (e) {
      const by = answeredBy(e)
      finish?.(by !== undefined ? 'answered_elsewhere' : 'failed')
      if (inFlightRef.current !== requestId) return false
      inFlightRef.current = null
      if (by !== undefined) {
        // The card turns into the first answer as its patch lands, so the note goes in a toast.
        const host = respondHostId !== null ? (respondOther?.name ?? null) : served
        toast(
          by
            ? t('permission.answeredOn', { device: markHidden(by.name) })
            : host
              ? t('permission.answeredOn', { device: markHidden(host) })
              : t('permission.answeredInWindow'),
        )
      } else if (errorCode(e) === 'not_found') {
        dismissStaleRequest(sessionId)
        if (respondSessionId && respondSessionId !== sessionId) {
          dismissStaleRequest(respondSessionId)
        }
        toast(errorMessage(e))
      } else {
        setError(errorMessage(e))
      }
      setAnswering(null)
      return false
    }
  }

  return { answering, error, away, send }
}
