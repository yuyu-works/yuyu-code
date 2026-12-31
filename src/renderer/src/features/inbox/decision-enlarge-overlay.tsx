// Enlarged Decision comparison overlay rendered over the session when opened from a
// thread Decision card or the Request Bar card.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DecisionFullCard } from '@renderer/features/session/decision/decision-card'
import { AnswerPause, pauseHandlers } from '@renderer/lib/answer-pause'
import { hostOfPath } from '@renderer/lib/host-paths'
import { agentName } from '@renderer/stores/agents'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { focusSession, registerLiveViewer, useThreadsStore } from '@renderer/stores/threads'
import { useInboxUiStore } from './inbox-store'
import { requestHostOnline } from './use-requests'

export default function DecisionEnlargeOverlay() {
  const target = useInboxUiStore((s) => s.enlargedDecision)
  const close = useInboxUiStore((s) => s.closeDecisionCompare)
  const summary = useSessionsStore((s) => (target ? s.byId[target.sessionId] : undefined))
  const entry = useThreadsStore((s) => {
    if (!target) return undefined
    const raw = s.replicas[target.sessionId]?.state?.byId[target.entryId]
    return raw?.kind === 'decision' ? raw : undefined
  })
  const root = useRef<HTMLDivElement>(null)
  const [pause] = useState(() => new AnswerPause())
  const identity = entry && target ? JSON.stringify([target.sessionId, entry]) : null
  useLayoutEffect(() => {
    if (identity) pause.start(root.current)
    return () => pause.end()
  }, [identity, pause])

  useEffect(() => {
    if (!target) return
    void focusSession(target.sessionId)
    return registerLiveViewer(target.sessionId)
  }, [target])

  if (!target || !entry) return null

  const agentDisplay = summary ? agentName(summary.agentId, hostOfPath(summary.projectPath)) : ''
  const canRespond = () => {
    if (pause.active || useInboxUiStore.getState().enlargedDecision !== target) return false
    const session = useSessionsStore.getState().byId[target.sessionId]
    if (!session || session.archivedAt != null) return false
    const replica = useThreadsStore.getState().replicas[target.sessionId]
    return (
      requestHostOnline(hostOfSession(session)) && replica?.state?.byId[target.entryId] === entry
    )
  }

  return (
    <div
      ref={root}
      {...pauseHandlers((el) => Boolean(el.closest('.ks-dec__actions, .ks-dec__result')), pause)}
      className="k-ib-decision-overlay"
      role="dialog"
      aria-modal="true"
      data-kettu-region="decision-compare"
    >
      <div className="k-ib-decision-overlay__inner">
        <DecisionFullCard
          key={JSON.stringify([target.sessionId, entry.id, entry.version, entry.status])}
          sessionId={target.sessionId}
          entry={entry}
          agentName={agentDisplay}
          enlarged
          canRespond={canRespond}
          onCloseEnlarge={close}
        />
      </div>
    </div>
  )
}
