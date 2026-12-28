// A session's and an agent's state as the tools name it, and who may act on whom.

import type { AgentStatus } from '@shared/agent-host'
import { resolveToolAgentStatus, type AgentToolProviderReadiness } from '@shared/host-dispatch'
import type { StartedSessionLimits } from '@shared/started-sessions'
import type { SessionStatus } from '@shared/thread'
import type {
  ToolSessionStatus,
  ToolAgentStatus,
  ToolSession,
  StartCandidate,
  StartLimitInfo,
} from './types'

export const TOOL_STATUSES: ToolSessionStatus[] = [
  'starting',
  'ready',
  'running',
  'awaiting_permission',
  'failed',
  'closed',
]

export const WORKING: ReadonlySet<SessionStatus> = new Set([
  'starting',
  'running',
  'awaiting_permission',
])

export function toolStatus(status: SessionStatus): ToolSessionStatus {
  return status === 'auth_required' ? 'failed' : status
}

export const AGENT_STATUSES: ToolAgentStatus[] = [
  'ready',
  'needs_sign_in',
  'installing',
  'not_installed',
  'failed',
]

/** The agent's status for the tools, or null for one New session never offers: turned off or hidden. */
export function toolAgentStatus(
  status: AgentStatus,
  providerState?: AgentToolProviderReadiness,
): ToolAgentStatus | null {
  return resolveToolAgentStatus(status, providerState)
}

/** The caller, or a session it started. One level only: a started session's own child is out. */
export function canTarget(
  session: Pick<ToolSession, 'id' | 'startedBy'>,
  callerId: string,
): boolean {
  return session.id === callerId || session.startedBy === callerId
}

/** What ties a session to those above it; leaving its parent for the top level cuts none of it. */
type SessionLinks = Pick<ToolSession, 'startedBy' | 'parentId' | 'formerParentId'>

const linksOf = (session: Partial<SessionLinks>) => [
  session.startedBy,
  session.parentId,
  session.formerParentId,
]

/**
 * Whether `targetId` is an ancestor of `callerId`, so a sub-session cannot stop its parent.
 */
export function isAncestorOf(
  callerId: string,
  targetId: string,
  lookup: (sessionId: string) => (Pick<ToolSession, 'id'> & SessionLinks) | null,
): boolean {
  if (callerId === targetId) return false
  const visited = new Set<string>([callerId])
  const queue: string[] = [callerId]
  while (queue.length > 0) {
    const currentId = queue.shift()!
    const current = lookup(currentId)
    if (!current) continue
    for (const nextId of linksOf(current)) {
      if (!nextId) continue
      if (nextId === targetId) return true
      if (!visited.has(nextId)) {
        visited.add(nextId)
        queue.push(nextId)
      }
    }
  }
  return false
}

/**
 * Whether `callerId` may stop the target: never itself, an ancestor or a Bot's main chat; its own
 * subtree and other sessions it works with are fine.
 */
export function canStop(
  target: Pick<ToolSession, 'id' | 'startedBy' | 'parentId' | 'origin'>,
  callerId: string,
  lookup: (sessionId: string) => (Pick<ToolSession, 'id'> & SessionLinks) | null,
): boolean {
  if (target.id === callerId) return false
  if (target.origin === 'bot_main') return false
  if (isAncestorOf(callerId, target.id, lookup)) return false
  return true
}

/**
 * What a Bot's session may do with a session: anything its own Bot's sessions allow (`own`), only
 * read and message one of the user's own sessions (`user`, once a grant covers its project), or
 * nothing (`none`): other Bots' sessions, workflow steps, routine runs, No project chats and
 * archived sessions of the user.
 */
export type BotReach = 'own' | 'user' | 'none'

/**
 * Whether `target` is a workflow step session belonging to a task initiated by `botId`.
 * Both the coordinator's live step index and the session's origin must agree. An old remote
 * summary identifying a user conversation must not give a Bot workflow privileges.
 */
export function isBotOwnedWorkflowStep(
  target: Pick<ToolSession, 'id' | 'origin' | 'botId'>,
  botId: string,
  initiatorSessionId: string | null | undefined,
  lookupBotId: (sessionId: string) => string | null,
  lookupSession?: (
    sessionId: string,
  ) => (Pick<ToolSession, 'botId'> & Partial<SessionLinks>) | null,
): boolean {
  if (target.botId || target.origin !== 'task' || !initiatorSessionId) return false
  const seen = new Set<string>()
  const queue: (string | null | undefined)[] = [initiatorSessionId]
  let owned = false
  while (queue.length > 0) {
    const id = queue.shift()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const owner = lookupBotId(id)
    const ancestor = lookupSession?.(id)
    if ((owner && owner !== botId) || (ancestor?.botId && ancestor.botId !== botId)) return false
    if (owner === botId || ancestor?.botId === botId) owned = true
    if (ancestor) queue.push(...linksOf(ancestor))
  }
  return owned
}

export function botReach(
  target: Pick<ToolSession, 'id' | 'origin' | 'archived' | 'botId' | 'scratch'> &
    Partial<SessionLinks>,
  botId: string,
  lookup?: (sessionId: string) => (Pick<ToolSession, 'botId'> & SessionLinks) | null,
  options?: { allowArchivedUser?: boolean; isOwnWorkflowStep?: boolean },
): BotReach {
  if (target.origin === 'task' || options?.isOwnWorkflowStep !== undefined) {
    return target.origin === 'task' && !target.botId && options?.isOwnWorkflowStep ? 'own' : 'none'
  }
  if (target.botId === botId) return 'own'
  if (target.botId) return 'none'
  // A sub-session one of the Bot's sessions started is the Bot's too.
  if (lookup) {
    const seen = new Set<string>([target.id])
    const queue = linksOf(target)
    while (queue.length > 0) {
      const id = queue.shift()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const ancestor = lookup(id)
      if (!ancestor) continue
      if (ancestor.botId === botId) return 'own'
      queue.push(...linksOf(ancestor))
    }
  }
  if ((target.origin ?? 'user') !== 'user' || target.scratch) return 'none'
  if (target.archived && !options?.allowArchivedUser) return 'none'
  return 'user'
}

/** Checks whether a starter exceeded optional child session limits (null means unlimited). */
export function startLimit(
  callerId: string,
  sessions: readonly StartCandidate[],
  limits: Pick<StartedSessionLimits, 'working'> & { unarchived?: number | null },
): StartLimitInfo | null {
  const started = sessions.filter((session) => session.startedBy === callerId)
  if (limits.working !== null) {
    const working = started.filter((session) => WORKING.has(session.status)).length
    if (working >= limits.working) return { kind: 'working', limit: limits.working }
  }
  if (limits.unarchived !== undefined && limits.unarchived !== null) {
    const unarchived = started.filter((session) => session.archived === false).length
    if (unarchived >= limits.unarchived) {
      return { kind: 'unarchived', limit: limits.unarchived, count: unarchived }
    }
  }
  return null
}
