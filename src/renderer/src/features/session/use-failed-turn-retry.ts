import { createContext, useState, type Ref } from 'react'
import type { RetrySwitchAgentParams } from '@shared/agent-host'
import { FailedTurnRetry, retryCardTurnId } from '@shared/continue-turn'
import { isLeftBotChat } from '@shared/bots'
import { failedTurnRetryContent } from '@shared/thread'
import { retrySession } from '@renderer/app/actions'
import { errorMessage } from '@renderer/lib/host'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'

export const RetryButtonRef = createContext<Ref<HTMLButtonElement>>(null)

export function useFailedTurnRetry(sessionId: string, entryId: string) {
  const kept = useKeptPage(sessionId)
  const worktree = useSessionsStore((s) => s.byId[sessionId]?.worktree)
  const readOnly = useSessionsStore((s) => isLeftBotChat(s.byId[sessionId]))
  const retryable = useThreadsStore((s) =>
    readOnly ? null : failedTurnRetryContent(s.replicas[sessionId], entryId, worktree),
  )
  const shown = useSessionsStore((s) => (retryable ? s.byId[sessionId] : undefined))
  const turnId = useThreadsStore((s) => {
    const replica = s.replicas[sessionId]
    if (!shown || !replica?.state) return
    if (!shown.supportsTargetedRetry && replica.status !== 'ready') return
    return retryCardTurnId(replica.state, entryId, shown)
  })
  const content = kept || !turnId ? null : retryable
  const [attempt] = useState(() => new FailedTurnRetry())
  const [retrying, setRetrying] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const retry = (switchAgent?: RetrySwitchAgentParams) => {
    if (pageIsKept(sessionId) || !content || !turnId) return
    const summary = useSessionsStore.getState().byId[sessionId]
    if (summary?.supportsTargetedRetry !== shown?.supportsTargetedRetry) return
    const replica = useThreadsStore.getState().replicas[sessionId]
    const current = failedTurnRetryContent(replica, entryId, summary?.worktree)
    if (!current || isLeftBotChat(summary)) return
    const failure = { noticeId: entryId, turnId }
    setFailed(null)
    attempt
      .run(() => retrySession(sessionId, { content: current, switchAgent, failure }), setRetrying)
      .catch((e: unknown) => setFailed(errorMessage(e)))
  }
  return { content, hasRetry: retryable !== null, retrying, failed, retry }
}
