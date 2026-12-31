import type {
  Thread,
  ThreadItemsListResponse,
  ThreadReadResponse,
  ThreadTurnsListResponse,
  Turn,
} from './protocol'
import { RpcReplyTooLarge } from './rpc'
import { isUnsupportedRpcError } from './thread-lifecycle'

interface ThreadHistory {
  entries: ThreadItemsListResponse['data']
  thread: Thread | null
}

async function readPages<T>(
  limit: number,
  read: (cursor: string | null, limit: number) => Promise<{ data: T[]; nextCursor: string | null }>,
): Promise<T[]> {
  const entries: T[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  for (;;) {
    try {
      const page = await read(cursor, limit)
      entries.push(...page.data)
      cursor = page.nextCursor
      if (!cursor) return entries
      if (seen.has(cursor)) throw new Error('Codex history cursor repeated')
      seen.add(cursor)
    } catch (error) {
      if (!(error instanceof RpcReplyTooLarge) || limit === 1) throw error
      limit = Math.floor(limit / 2)
    }
  }
}

/** The thread's history, oldest first, each item with its turn and optional thread metadata. */
export async function readThreadHistory(
  call: <T>(method: string, params: unknown) => Promise<T>,
  threadId: string,
  hasPreview: boolean,
  legacy: boolean,
): Promise<ThreadHistory> {
  if (!legacy) {
    try {
      const entries = await readPages(200, (cursor, limit) =>
        call<ThreadItemsListResponse>('thread/items/list', {
          threadId,
          cursor,
          limit,
          sortDirection: 'asc',
        }),
      )
      // The item listing can be empty while the stored thread still has turns.
      if (entries.length > 0 || !hasPreview) return { entries, thread: null }
    } catch (error) {
      if (!isUnsupportedRpcError(error)) throw error
    }
  }

  let thread: Thread
  try {
    const response = await call<ThreadReadResponse>('thread/read', { threadId, includeTurns: true })
    thread = response.thread
  } catch (error) {
    if (!(error instanceof RpcReplyTooLarge)) throw error
    // Legacy rollouts may support listing full turns even when they cannot list items.
    let turns: Turn[]
    try {
      turns = await readPages(20, (cursor, limit) =>
        call<ThreadTurnsListResponse>('thread/turns/list', {
          threadId,
          cursor,
          limit,
          sortDirection: 'asc',
          itemsView: 'full',
        }),
      )
    } catch (failure) {
      if (isUnsupportedRpcError(failure)) throw error
      throw failure
    }
    const metadata = await call<ThreadReadResponse>('thread/read', { threadId })
    thread = { ...metadata.thread, turns }
  }
  return {
    entries: (thread.turns ?? []).flatMap((turn) =>
      turn.items.map((item) => ({ turnId: turn.id, item })),
    ),
    thread,
  }
}
