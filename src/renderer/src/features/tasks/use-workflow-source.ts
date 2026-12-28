import { useCallback, useEffect, useState } from 'react'
import type { SessionSummary } from '@shared/agent-host'
import type { TaskSummary } from '@shared/workflow'
import { hostOfPath } from '@renderer/lib/host-paths'
import { hydrateSessionSummaryResult } from '@renderer/stores/archived-sessions'
import { isAway, useOtherHost, type OtherHost } from '@renderer/stores/hosts'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'

/** The conversation a workflow started from, once it was read. */
export function useWorkflowSource(task: TaskSummary): SessionSummary | undefined {
  const id = task.from?.sessionId
  const home = hostOfPath(task.projectPath)
  return useSessionsStore((s) => {
    const source = id ? s.byId[id] : undefined
    return source && hostOfSession(source) === home ? source : undefined
  })
}

/** What became of the conversation a workflow started from. */
export type SourceState =
  /** It never started from one. */
  | { kind: 'none' }
  /** Its host is too old to have kept where it started. */
  | { kind: 'missing' }
  | { kind: 'checking' }
  | { kind: 'here'; session: SessionSummary }
  | { kind: 'archived'; session: SessionSummary }
  /**
   * Its computer is away; the conversation is as this computer last saw it, if it did. So is a
   * workflow that never had one.
   */
  | { kind: 'away'; host: OtherHost; session: SessionSummary | undefined }
  | { kind: 'deleted' }
  /** Asking for it failed, which says nothing about it. */
  | { kind: 'unknown'; retry: () => void }

/** Looks the conversation up on its host when no list has it, so only an answer makes it gone. */
export function useSourceState(task: TaskSummary | undefined): SourceState {
  const id = task?.from?.sessionId
  const hostId = task ? hostOfPath(task.projectPath) : null
  const host = useOtherHost(hostId)
  const away = isAway(host?.connection ?? null)
  const session = useSessionsStore((s) => {
    const source = id ? s.byId[id] : undefined
    return source && hostOfSession(source) === hostId ? source : undefined
  })
  const [asked, setAsked] = useState<{ id: string; found: 'not_found' | 'error' }>()
  const [tries, setTries] = useState(0)
  const retry = useCallback(() => {
    setAsked(undefined)
    setTries((n) => n + 1)
  }, [])
  const known = !!session
  const reached = host?.connection.state
  useEffect(() => {
    if (!id || known || away) return
    let live = true
    void hydrateSessionSummaryResult(id, hostId, { force: true }).then((result) => {
      if (live && result.status !== 'found') setAsked({ id, found: result.status })
    })
    return () => {
      live = false
    }
  }, [id, hostId, known, away, reached, tries])
  if (!task) return { kind: 'none' }
  if (away && host) return { kind: 'away', host, session }
  if (task.from === null) return { kind: 'none' }
  if (!id) return { kind: 'missing' }
  if (session) return { kind: session.archivedAt == null ? 'here' : 'archived', session }
  if (asked?.id !== id) return { kind: 'checking' }
  return asked.found === 'not_found' ? { kind: 'deleted' } : { kind: 'unknown', retry }
}
