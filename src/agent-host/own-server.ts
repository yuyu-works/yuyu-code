// How an agent's sessions reach Kettu's own MCP server, decided in one place: over HTTP, or through
// the stdio bridge for an agent that takes no MCP over HTTP.

import { harnessOf, type AgentId } from '@shared/agents'
import type { AgentInit } from './connection'

export type OwnServerRoute = 'http' | 'bridge'

/**
 * Null when nothing reaches it. `bridge` says whether this build has the bridge and the agent's
 * process has not refused it; whether the user has the server on for the agent is not asked here.
 */
export function ownServerRoute(
  agentId: AgentId,
  takes: { [K in 'mcpHttp' | 'mcpStdio']?: AgentInit['capabilities'][K] | null },
  bridge: boolean,
): OwnServerRoute | null {
  // It refuses a session that names any server.
  if (harnessOf(agentId) === 'openclaw') return null
  if (takes.mcpHttp) return 'http'
  return takes.mcpStdio && bridge ? 'bridge' : null
}
