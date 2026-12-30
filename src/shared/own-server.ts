// Whether an agent's sessions reach Kettu's own MCP server, and how, decided in one place: over
// HTTP, or through the stdio bridge for an agent that takes no MCP over HTTP.

import type { AgentStatus } from './agent-host'
import { harnessOf, type AgentId } from './agents'

export type OwnServerRoute = 'http' | 'bridge'

export function rejectsSessionMcp(agentId: AgentId, mcpHttp?: boolean | null): boolean {
  const harness = harnessOf(agentId)
  return harness === 'openclaw' || (harness === 'profer' && mcpHttp !== true)
}

/**
 * Null when nothing reaches it. `bridge` says whether this build has the bridge and the agent's
 * process has not refused it; whether the user has the server on for the agent is not asked here.
 */
export function ownServerRoute(
  agentId: AgentId,
  takes: { mcpHttp?: boolean | null; mcpStdio?: boolean | null },
  bridge: boolean,
): OwnServerRoute | null {
  // It refuses a session that names any server.
  if (rejectsSessionMcp(agentId, takes.mcpHttp)) return null
  if (takes.mcpHttp) return 'http'
  return takes.mcpStdio && bridge ? 'bridge' : null
}

/** An agent's status as any host reports it, an older one without what it did not know yet. */
interface ReportedAgent {
  kettuServer?: AgentStatus['kettuServer']
  capabilities?: { mcpHttp?: boolean | null }
}

/** Whether the agent can be handed the server at all; one that never ran counts as able. */
export function takesOwnServer({ kettuServer, capabilities }: ReportedAgent): boolean {
  return capabilities?.mcpHttp !== false || kettuServer?.bridged === true
}

/** Whether the agent's sessions reach the server: it takes it, and the user has it on. */
export function reachesOwnServer(status: ReportedAgent): boolean {
  return status.kettuServer?.runs !== false && takesOwnServer(status)
}
