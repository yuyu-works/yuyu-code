import { sessionHost } from '@renderer/lib/host'
import { isHostOnline, useOtherHost } from './hosts'
import { hostOfSession, useSessionsStore } from './sessions'
import { useThreadsStore } from './threads'

type ThreadsState = ReturnType<typeof useThreadsStore.getState>

/** Whether the thread is showing the saved page until its host sends a current snapshot. */
export function pageIsKept(
  sessionId: string,
  state: ThreadsState = useThreadsStore.getState(),
): boolean {
  return state.replicas[sessionId]?.kept === true
}

/** Subscribe only to whether this thread still shows its saved page. */
export function useKeptPage(sessionId: string): boolean {
  return useThreadsStore((state) => pageIsKept(sessionId, state))
}

/**
 * Whether steady controls on a kept page should show dimmed: while the host is online and the
 * snapshot is already on the way, keep them un-dimmed so a fast return does not flash grey; dim
 * them once the host is offline or the refresh failed.
 */
export function useKeptPageUnavailable(sessionId: string): boolean {
  const kept = useKeptPage(sessionId)
  const loading = useThreadsStore((state) => state.replicas[sessionId]?.status === 'loading')
  const summaryHostId = useSessionsStore((state) => {
    const summary = state.byId[sessionId]
    return summary ? hostOfSession(summary) : null
  })
  const hostId = sessionHost(sessionId) ?? summaryHostId
  const otherHost = useOtherHost(hostId)
  if (!kept) return false
  if (!loading) return true
  return hostId !== null && !isHostOnline(otherHost?.connection)
}
