// What a run that waits for the user asks for, in a line. A routine's view says only that its run
// waits, so this reads the run's session for the request, as the Overview's inbox does. Until it
// is read, and from a computer that does not answer, there is nothing to say.

import { useEffect, useReducer } from 'react'
import { pendingRequests, type PendingRequest } from '@shared/pending-requests'
import type { RoutineView } from '@shared/routines'
import { relativePath } from '@renderer/lib/format'
import { hostAt, routineHost } from '@renderer/lib/host'
import { displayServerName } from '@shared/yuyu/tool-labels'
import { toolTitle } from '@renderer/lib/host-words'
import { currentLocale, i18n } from '@renderer/lib/i18n'
import { useSessionsStore } from '@renderer/stores/sessions'
import { firstLine, routineState } from './model'

const KEPT = 50
/** The requests read so far, by the wait they were read in. */
const read = new Map<string, PendingRequest>()

function keep(wait: string, request: PendingRequest): void {
  read.set(wait, request)
  for (const oldest of read.keys()) {
    if (read.size <= KEPT) break
    read.delete(oldest)
  }
}

function toolAsk(request: Extract<PendingRequest, { kind: 'tool' }>, root: string | null): string {
  const { tool, permission } = request
  if (permission.plan) return i18n.t('routines:rows.ask.plan')
  if (permission.elicitation) {
    return (
      firstLine(permission.elicitation.message) ||
      displayServerName(permission.elicitation.server, currentLocale())
    )
  }
  const question = permission.questions?.[0]?.question ?? tool.question
  if (question) return firstLine(question)
  if (tool.toolKind === 'execute') {
    const command = (tool.rawInput ?? toolTitle(tool).replace(/^run\s+/i, '')).trim()
    return i18n.t('routines:rows.ask.run', { command: command.split('\n')[0] })
  }
  const at = tool.locations[0]?.path
  if (at) {
    const path = root === null ? at : relativePath(at, root)
    if (tool.toolKind === 'edit') return i18n.t('routines:rows.ask.edit', { path })
    if (tool.toolKind === 'delete') return i18n.t('routines:rows.ask.remove', { path })
    if (tool.toolKind === 'read') return i18n.t('routines:rows.ask.read', { path })
  }
  return toolTitle(tool)
}

function askWords(request: PendingRequest, root: string | null): string | null {
  switch (request.kind) {
    case 'tool':
      return toolAsk(request, root)
    case 'decision':
      return firstLine(request.title)
    case 'file_access': {
      const path = request.paths[0]
      if (!path) return null
      return i18n.t(
        request.access === 'read' ? 'routines:rows.ask.read' : 'routines:rows.ask.edit',
        {
          path,
        },
      )
    }
    default:
      return null
  }
}

/** What the routine's waiting run asks for, or null while it is not known. */
export function useRunAsk(routine: RoutineView, away: boolean): string | null {
  const run = routine.activeRun
  const state = routineState(routine)
  const sessionId = state.kind === 'waiting' ? (run?.sessionId ?? null) : null
  // An answer to one of several requests leaves the run waiting, with another count of them.
  const count = useSessionsStore((s) =>
    sessionId === null ? undefined : s.byId[sessionId]?.permissionCount,
  )
  const wait =
    state.kind === 'waiting' && sessionId !== null
      ? [routine.id, run?.id, state.since, count].join(' ')
      : null
  const [, redraw] = useReducer((n: number) => n + 1, 0)

  useEffect(() => {
    if (wait === null || sessionId === null || away || read.has(wait)) return
    let shown = true
    hostAt(routineHost(routine.id), 'sessions.requests', { sessionId }).then(
      ({ entries }) => {
        const [request] = pendingRequests(entries)
        if (!request) return
        keep(wait, request)
        if (shown) redraw()
      },
      // The row says that the run waits all the same.
      () => {},
    )
    return () => {
      shown = false
    }
  }, [wait, sessionId, away, routine.id])

  const request = wait === null ? undefined : read.get(wait)
  return request ? askWords(request, routine.projectPath) : null
}
