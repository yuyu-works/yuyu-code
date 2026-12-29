// ArtifactService owns the connections and revokes them with their session grants.

import type { McpServer } from '../connection'
import { BRIDGE_ENV } from '../marketplace/servers'
import { SERVICE_BRIDGE_NAME, SERVICE_NAME } from '../service-name'

/** Builds Kettu's HTTP or stdio-bridge MCP server entry (URL and token stay strictly in env for stdio). */
export function buildServiceEntry(params: {
  url: string
  token: string
  prompt: string
  autoAllow: string[]
  autoModeAllow: string[]
  toolsRevision: number
  bridge?: { command: string; origin: string } | null
}): McpServer[] {
  const { url, token, prompt, autoAllow, autoModeAllow, toolsRevision, bridge } = params
  if (bridge) {
    return [
      {
        type: 'stdio',
        name: SERVICE_NAME,
        command: bridge.command,
        args: ['mcp', 'connect', SERVICE_BRIDGE_NAME],
        env: [
          { name: BRIDGE_ENV.url, value: bridge.origin },
          { name: BRIDGE_ENV.token, value: token },
          ...(toolsRevision > 0
            ? [{ name: 'KETTU_MCP_TOOLS_REVISION', value: String(toolsRevision) }]
            : []),
        ],
        autoAllow,
        autoModeAllow,
        prompt,
        secret: true,
      },
    ]
  }
  return [
    {
      type: 'http',
      name: SERVICE_NAME,
      url,
      headers: [
        { name: 'Authorization', value: `Bearer ${token}` },
        ...(toolsRevision > 0
          ? [{ name: 'X-Kettu-Tools-Revision', value: String(toolsRevision) }]
          : []),
      ],
      autoAllow,
      autoModeAllow,
      prompt,
      secret: true,
    },
  ]
}
