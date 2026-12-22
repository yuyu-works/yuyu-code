// Showing sub-sessions at the top level: which of them may move.

import type { SessionSummary } from './agent-host'

type Placed = Pick<SessionSummary, 'origin' | 'parentId'>

/**
 * Whether a session may leave its parent for the top level. Only the user's own sessions under
 * another of the user's do: subagents, workflow steps and a Bot's work stay with what runs them.
 */
export function canShowAtTopLevel(session: Placed, parent: Placed | undefined): boolean {
  return session.parentId !== null && session.origin === 'user' && parent?.origin === 'user'
}
