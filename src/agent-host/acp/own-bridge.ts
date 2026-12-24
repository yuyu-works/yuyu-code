// An agent that refuses the stdio bridge to Kettu's own server opens its sessions without it, so
// Kettu's tools never cost the user a session.

import { createRedactor } from '@shared/log/redact'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { AgentRequestError, type McpServer } from '../connection'
import { BRIDGE_ENV } from '../marketplace/servers'
import { INVALID_PARAMS, isRecord } from '../mcp-router/jsonrpc'
import { SERVICE_BRIDGE_NAME, SERVICE_NAME } from '../service-name'

/**
 * Why the agent turned a session down that opens without the bridge: it refused it, or its servers
 * did not start in time, which names none of them. Null for any other failure, such as the sign-in
 * it asks for: a second request could leave a second session behind.
 */
function turnedDown(error: AgentRequestError): 'refused' | 'slow' | null {
  if (error.kind !== 'agent_error') return null
  const { reason, servers } = isRecord(error.data) ? error.data : {}
  const failed: unknown[] = Array.isArray(servers) ? servers : []
  const named = failed.some((item) => (isRecord(item) ? item.name : item) === SERVICE_NAME)
  if (error.code === INVALID_PARAMS || named) return 'refused'
  return reason === 'mcp_start_timeout' ? 'slow' : null
}

/** Any server's stdio bridge, which ends once the host lets its session go. */
const isBridge = (server: McpServer): boolean =>
  server.type === 'stdio' && server.env.some(({ name }) => name === BRIDGE_ENV.token)

const isOwnBridge = (server: McpServer): server is Extract<McpServer, { type: 'stdio' }> =>
  server.type === 'stdio' && server.args.includes(SERVICE_BRIDGE_NAME)

export class OwnBridge {
  private refusedOnce = false

  constructor(private readonly log: (level: 'warn', message: string) => void) {}

  /** The agent refused it, so the later sessions of its process are not handed it either. */
  get refused(): boolean {
    return this.refusedOnce
  }

  /** Whether a session opened for these servers has a bridge. */
  bridges(servers: readonly McpServer[] = []): boolean {
    return servers.some((server) => isBridge(server) && !(this.refusedOnce && isOwnBridge(server)))
  }

  /** Opens a session by `send`, once more without the bridge when that may be what failed it. */
  async open<T>(
    servers: readonly McpServer[] | undefined,
    send: (servers: readonly McpServer[]) => Promise<T>,
  ): Promise<T> {
    const all = servers ?? []
    const own = all.find(isOwnBridge)
    if (!own) return send(all)
    const rest = all.filter((server) => server !== own)
    if (this.refusedOnce) return send(rest)
    try {
      return await send(all)
    } catch (error) {
      if (!(error instanceof AgentRequestError)) throw error
      const why = turnedDown(error)
      if (!why) throw error
      const opened = await send(rest)
      if (why === 'refused') this.refusedOnce = true
      // An agent may quote what it refused, which holds the session's token.
      const mask = createRedactor({ secrets: () => own.env.map(({ value }) => value) })
      this.log(
        'warn',
        why === 'refused'
          ? `it refused ${PRODUCT_NAME}'s own MCP server, so its sessions open without ${PRODUCT_NAME}'s tools: ${mask(error.message)}`
          : `its MCP servers did not start in time, so this session opened without ${PRODUCT_NAME}'s tools`,
      )
      return opened
    }
  }
}
