import { useState } from 'react'
import {
  failedTurnRetryContent,
  latestErrorNotice,
  type SessionView,
  type ThreadEntry,
} from '@shared/thread'
import { useSessionsStore } from '@renderer/stores/sessions'
import { isFresh, useThreadsStore } from '@renderer/stores/threads'

/** One entry of a shown session; the component re-renders only when this entry changes. */
export function useEntry<K extends ThreadEntry['kind']>(
  sessionId: string,
  entryId: string,
  kind: K,
): Extract<ThreadEntry, { kind: K }> | undefined {
  const entry = useThreadsStore((s) => s.replicas[sessionId]?.state?.byId[entryId])
  return entry?.kind === kind ? (entry as Extract<ThreadEntry, { kind: K }>) : undefined
}

/** The session as the replica knows it: status, config, usage and commands. */
export function useSessionView(sessionId: string): SessionView | undefined {
  return useThreadsStore((s) => s.replicas[sessionId]?.state?.session)
}

/** The inline Retry row owns the switch, even if the separate quota card was muted. */
export function useLimitRetryNoticeId(sessionId: string): string | undefined {
  const limit = useSessionsStore((s) => {
    const summary = s.byId[sessionId]
    return (
      summary?.lastTurn?.reason === 'limit' &&
      (summary.origin === 'user' || summary.origin === 'bot_work')
    )
  })
  return useThreadsStore((s) => {
    const replica = s.replicas[sessionId]
    if (!limit || !replica?.state) return
    const notice = latestErrorNotice(replica.state)
    if (notice?.cause !== 'turn_failed' || !failedTurnRetryContent(replica, notice.id)) return
    return notice.id
  })
}

/** Classes for an entry that arrived live: it rises in once; history appears as it is. */
export function useEntryAnimation(sessionId: string, entryId: string): string | undefined {
  const [fresh] = useState(() => isFresh(sessionId, entryId))
  return fresh
    ? 'animate-in fade-in slide-in-from-bottom-1 animation-duration-(--duration-slow) ease-out-quint'
    : undefined
}
