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
