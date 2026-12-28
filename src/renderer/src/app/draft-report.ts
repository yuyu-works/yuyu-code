// Tells each host which of its sessions hold an unsent draft here. Drafts live in this window's
// storage, and a host must not archive a session the user has begun to write in.
// yuyu: So it does with the workflow tasks that are open here, or hold a draft for a step.

import { isTrackableSessionDraftId, NEW_SESSION_DRAFT_PREFIX } from '@shared/sidebar-drafts'
import { draftedTaskIds } from '@shared/task-workbench'
import { hostOfSessionKey } from '@shared/session-keys'
import { draftedIds, subscribeDraftedIds } from '@renderer/features/session/composer/drafts'
import { hostAt, resolveSessionHost, taskHost } from '@renderer/lib/host'
import { useTasksStore } from '@renderer/stores/tasks'
import { useViewStore } from '@renderer/stores/view'

const REPORT_DELAY_MS = 500
const NEW_SUB_SESSION = `${NEW_SESSION_DRAFT_PREFIX}sub:`

/** What each connected host was last told of each kind, null before the first answer. */
const told = new Map<string | null, { drafts: string | null; tasks: string | null }>()
let timer: ReturnType<typeof setTimeout> | null = null
let subscribed = false

/** The drafted sessions owned by `hostId`, keeping host-scoped and local drafts strictly isolated. */
function draftsFor(hostId: string | null): string[] {
  const ids = new Set<string>()
  for (const id of draftedIds()) {
    // A new sub-session being written keeps its parent.
    const sessionId = id.startsWith(NEW_SUB_SESSION) ? id.slice(NEW_SUB_SESSION.length) : id
    if (!isTrackableSessionDraftId(sessionId)) continue
    const embedded = hostOfSessionKey(sessionId)
    if (embedded !== null) {
      if (embedded === hostId) ids.add(sessionId)
      continue
    }
    const owner = resolveSessionHost(sessionId)
    if (owner === hostId) ids.add(sessionId)
  }
  return [...ids].sort()
}

/** The task whose page is open, also under Settings or in a window out of sight. */
function openTask({ main }: ReturnType<typeof useViewStore.getState>): string | null {
  return main.kind === 'task' ? main.taskId : null
}

/** The tasks in use here on the host, and those whose host is not known. */
function tasksFor(hostId: string | null): string[] {
  const open = openTask(useViewStore.getState())
  const ids = new Set([
    ...draftedTaskIds(useTasksStore.getState().stepDrafts),
    ...(open === null ? [] : [open]),
  ])
  return [...ids]
    .filter((id) => {
      const owner = taskHost(id)
      return owner === null || owner === hostId
    })
    .sort()
}

function report(): void {
  timer = null
  for (const [hostId, before] of told) {
    const tell = (
      kind: keyof typeof before,
      ids: string[],
      send: (ids: string[]) => Promise<void>,
    ): void => {
      const key = ids.join('\n')
      if (key === before[kind]) return
      before[kind] = key
      send(ids).catch(() => {
        // An older host does not know the call; any other is told with the next change or connection.
        if (before[kind] === key) before[kind] = null
      })
    }
    tell('drafts', draftsFor(hostId), (sessionIds) =>
      hostAt(hostId, 'sessions.reportDrafts', { sessionIds }),
    )
    tell('tasks', tasksFor(hostId), (taskIds) => hostAt(hostId, 'tasks.reportInUse', { taskIds }))
  }
}

function schedule(): void {
  timer ??= setTimeout(report, REPORT_DELAY_MS)
}

/** A connection to the host opened: tells it this window's drafts, and each change from now on. */
export function draftReportHostOpened(hostId: string | null): void {
  told.set(hostId, { drafts: null, tasks: null })
  if (!subscribed) {
    subscribed = true
    subscribeDraftedIds(schedule)
    useViewStore.subscribe((state, before) => {
      if (openTask(state) !== openTask(before)) schedule()
    })
    useTasksStore.subscribe((state, before) => {
      if (state.stepDrafts !== before.stepDrafts) schedule()
    })
  }
  schedule()
}

export function draftReportHostClosed(hostId: string): void {
  told.delete(hostId)
}
