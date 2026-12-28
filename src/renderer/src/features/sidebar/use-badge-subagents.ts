import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import { childSummaries, subagentsForRow, useSessionsStore } from '@renderer/stores/sessions'
import { useViewStore } from '@renderer/stores/view'
import { activeSubagent } from './subagents'

const NONE: SessionSummary[] = []

/** The sub-agents of these sessions, or none while a badge has none to list. */
export function useBadgeSubagents(sessionIds: readonly string[], away: boolean): SessionSummary[] {
  const subagents = useSessionsStore(
    useShallow((s) =>
      away
        ? NONE
        : sessionIds.flatMap((id) =>
            subagentsForRow(id, (parentId) => childSummaries(s.byId, parentId)),
          ),
    ),
  )
  const showFinished = useViewStore((s) => s.showFinishedSubagents)
  return showFinished || subagents.some(activeSubagent) ? subagents : NONE
}

/** The requests of these sub-agents, which wait on the row their badge is on. */
export function waitsOf(subagents: readonly SessionSummary[]): number {
  return subagents.reduce((n, child) => n + child.permissionCount, 0)
}
