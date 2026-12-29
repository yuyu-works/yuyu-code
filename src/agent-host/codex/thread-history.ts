import type { Thread, ThreadItemsListResponse, ThreadReadResponse } from './protocol'
import { isUnsupportedRpcError } from './thread-lifecycle'

interface ThreadHistory {
  entries: ThreadItemsListResponse['data']
  thread: Thread | null
}

/** The thread's history, oldest first, each item with its turn and optional thread metadata. */
export async function readThreadHistory(
  call: <T>(method: string, params: unknown) => Promise<T>,
  threadId: string,
  hasPreview: boolean,
  legacy: boolean,
): Promise<ThreadHistory> {
  const readTurns = async (): Promise<ThreadHistory> => {
    const { thread } = await call<ThreadReadResponse>('thread/read', {
      threadId,
      includeTurns: true,
    })
    return {
      entries: (thread.turns ?? []).flatMap((turn) =>
        turn.items.map((item) => ({ turnId: turn.id, item })),
      ),
      thread,
    }
  }
  // Legacy rollouts store history in one file and serve turns through `thread/read`.
  if (legacy) return readTurns()
  try {
    const entries: ThreadItemsListResponse['data'] = []
    let cursor: string | null = null
    do {
      const page: ThreadItemsListResponse = await call<ThreadItemsListResponse>(
        'thread/items/list',
        { threadId, cursor, limit: 200, sortDirection: 'asc' },
      )
      entries.push(...page.data)
      cursor = page.nextCursor
    } while (cursor)
    // The item listing can be empty while the stored thread still has turns.
    if (entries.length > 0 || !hasPreview) return { entries, thread: null }
  } catch (error) {
    if (!isUnsupportedRpcError(error)) throw error
  }
  return readTurns()
}
