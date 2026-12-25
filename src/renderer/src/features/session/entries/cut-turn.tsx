import { useState } from 'react'
import { AlertCircleIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { isWorktreeUnreadable } from '@shared/git'
import { latestErrorNotice } from '@shared/thread'
import { retrySession } from '@renderer/app/actions'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@renderer/components/ui/alert'
import { Button } from '@renderer/components/ui/button'
import { errorMessage, host, sessionHost } from '@renderer/lib/host'
import { sendErrorMessage, sendOnce } from '@renderer/lib/send-once'
import { cn } from '@renderer/lib/utils'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { BotWorkRetryActions } from '../bot-work-retry-actions'
import { inLatestTurn } from '../turn-phase'

/**
 * The line that ends a turn the agent's exit cut short. While it ends the latest turn and the
 * session is free, **Resume** sends "Continue" through the queue, which attaches the session.
 */
export function CutTurnEnd({
  sessionId,
  entryId,
  title,
  description,
  className,
}: {
  sessionId: string
  entryId: string
  title: string
  description?: string
  className?: string
}) {
  const { t } = useTranslation('session')
  const kept = useKeptPage(sessionId)
  // The host takes no message once the worktree's record is unreadable, so Resume could only fail.
  const unreadableWorktree = useSessionsStore((s) => {
    const worktree = s.byId[sessionId]?.worktree
    return worktree?.state === 'gone' && isWorktreeUnreadable(worktree)
  })
  const resumable =
    useThreadsStore((s) => {
      const state = s.replicas[sessionId]?.state
      if (!state || state.session.origin !== 'user' || unreadableWorktree) return false
      const { status } = state.session
      return (status === 'ready' || status === 'closed') && inLatestTurn(state, entryId)
    }) && !kept
  const failedWork = useSessionsStore((s) => {
    const summary = s.byId[sessionId]
    const reason = summary?.lastTurn?.reason
    return summary?.canRetryBotWorkWithAgent === true && (reason === 'failed' || reason === 'limit')
  })
  const canSwitch =
    useThreadsStore((s) => {
      if (!failedWork) return false
      const state = s.replicas[sessionId]?.state
      if (!state || (state.session.status !== 'ready' && state.session.status !== 'closed'))
        return false
      return latestErrorNotice(state)?.id === entryId && inLatestTurn(state, entryId)
    }) && !kept
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const resume = () => {
    if (pageIsKept(sessionId)) return
    setSending(true)
    setError(null)
    // Held after a success: the button goes once the turn that starts reaches the replica.
    const text = t('thread.continuePrompt')
    sendOnce({
      place: `cut-turn:${entryId}`,
      hostId: sessionHost(sessionId),
      scope: sessionId,
      sent: text,
      send: (requestId) =>
        host('sessions.queue', { sessionId, content: [{ type: 'text', text }], requestId }),
      onArrived: () => setError(null),
    }).catch((e: unknown) => {
      setError(sendErrorMessage(e))
      setSending(false)
    })
  }
  const hasDetail = Boolean(description || error)
  return (
    <Alert variant="error" className={cn('ks-notice py-2', className)}>
      <HugeiconsIcon icon={AlertCircleIcon} strokeWidth={1.9} aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      {description && (
        <AlertDescription className="col-start-2 text-small whitespace-pre-wrap" data-selectable="">
          {description}
        </AlertDescription>
      )}
      {error && <AlertDescription className="col-start-2 text-small">{error}</AlertDescription>}
      {canSwitch && (
        <div className="col-start-2 flex flex-wrap items-center gap-1.5">
          <BotWorkRetryActions
            sessionId={sessionId}
            retrying={sending}
            onChoose={(switchAgent) => {
              if (pageIsKept(sessionId)) return
              setSending(true)
              setError(null)
              retrySession(sessionId, { switchAgent })
                .catch((e: unknown) => setError(errorMessage(e)))
                .finally(() => setSending(false))
            }}
          />
        </div>
      )}
      {resumable && (
        <AlertAction className={hasDetail ? 'top-2' : 'top-1/2 -translate-y-1/2'}>
          <Button size="xs" variant="outline" disabled={sending} onClick={resume}>
            {t('thread.resume')}
          </Button>
        </AlertAction>
      )}
    </Alert>
  )
}
