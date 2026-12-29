// Only the list_sessions tool may stop reading early. Dispatch reconciliation needs every session.
import { MAX_ARCHIVED_LIST_LIMIT, type SessionSummary } from '@shared/agent-host'
import { isExternalAgent } from '@shared/agents'
import type { HostBridgeCall } from '@shared/host-dispatch'
import type { Platform } from '@shared/platform'
import { HostError } from '../errors'
import { samePath } from '../paths'

// Each page scans the peer's archive. For a sparse search, switch to the complete
// list used by older hosts instead of sending one request per remaining page.
const MAX_ARCHIVE_PAGES = 3

export interface RemoteSessionFilter {
  platform: Platform
  limit: number
  includeArchived: boolean
  matches(summary: SessionSummary): boolean
  onMore(): void
}

interface Page {
  sessions: SessionSummary[]
  nextCursor: string | null
  archiveTailUpdatedAt: number | null
}

export async function listRemoteSessionPages(
  hostId: string,
  projectPath: string | undefined,
  filter: RemoteSessionFilter | undefined,
  read: (
    call: Extract<HostBridgeCall, { kind: 'list_sessions' }>,
  ) => Promise<SessionSummary[] | Page>,
): Promise<SessionSummary[]> {
  const sessions = new Map<string, SessionSummary>()
  const cursors = new Set<string>()
  const matches: number[] = []
  let cursor: string | undefined
  for (;;) {
    const paged = filter && cursors.size < MAX_ARCHIVE_PAGES
    const result = await read({
      kind: 'list_sessions',
      hostId,
      ...(projectPath ? { projectPath } : {}),
      ...(paged
        ? {
            page: {
              includeArchived: filter.includeArchived,
              limit: cursor ? MAX_ARCHIVED_LIST_LIMIT : filter.limit,
              ...(cursor ? { cursor } : {}),
            },
          }
        : {}),
    })
    // Older hosts return a complete list, already filtered by the requested path.
    if (Array.isArray(result)) return result.filter(({ agentId }) => !isExternalAgent(agentId))
    if (!paged) throw new HostError('unavailable', 'Expected a complete remote session list.')
    for (const summary of result.sessions) {
      if (isExternalAgent(summary.agentId) || sessions.has(summary.id)) continue
      // Archived project facets group extra folders by their owner. sessions.list matches
      // the session's own path, so use the same comparison on the summaries instead.
      if (projectPath && !samePath(summary.projectPath, projectPath, filter.platform)) continue
      sessions.set(summary.id, summary)
      if (filter.includeArchived && filter.matches(summary)) matches.push(summary.updatedAt)
    }
    const { nextCursor, archiveTailUpdatedAt } = result
    if (!filter.includeArchived || nextCursor === null) break
    if (!nextCursor || cursors.has(nextCursor) || archiveTailUpdatedAt === null) {
      throw new HostError('unavailable', 'Invalid archived session cursor.')
    }
    // Active sessions and archived pages have separate orders. Even a full active list may
    // still have older entries displaced by a newer archive on the next page.
    if (matches.filter((time) => time >= archiveTailUpdatedAt).length >= filter.limit) {
      filter.onMore()
      break
    }
    cursors.add(nextCursor)
    cursor = nextCursor
  }
  return [...sessions.values()]
}
