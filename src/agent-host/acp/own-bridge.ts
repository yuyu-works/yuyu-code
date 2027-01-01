// An agent that refuses the stdio bridge to Kettu's own server opens its sessions without it, so
// Kettu's tools never cost the user a session.

import { createRedactor } from '@shared/log/redact'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { AgentRequestError, type McpServer, type SessionOptions } from '../connection'
import { writtenKeys } from '../marketplace/servers'
import { INVALID_PARAMS, isRecord } from '../mcp-router/jsonrpc'
import { SERVICE_BRIDGE_NAME, SERVICE_NAME } from '../service-name'
import { unavailableMode } from './doubao-mode'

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

const isOwnBridge = (server: McpServer): server is Extract<McpServer, { type: 'stdio' }> =>
  server.type === 'stdio' && server.args.includes(SERVICE_BRIDGE_NAME)

export class OwnBridge {
  private refusedOnce = false

  constructor(private readonly log: (level: 'warn', message: string) => void) {}

  /** The agent refused it, so the later sessions of its process are not handed it either. */
  get refused(): boolean {
    return this.refusedOnce
  }

  /** Opens a session by `send`, once more without the bridge when that may be what failed it. */
  async open<T>(
    { mcpServers: all = [], givenUp }: Pick<SessionOptions, 'mcpServers' | 'givenUp'>,
    send: (servers: readonly McpServer[]) => Promise<T>,
    doubaoLoad = false,
  ): Promise<T> {
    const own = all.find(isOwnBridge)
    if (!own) return send(all)
    const rest = all.filter((server) => server !== own)
    if (this.refusedOnce) return send(rest)
    try {
      return await send(all)
    } catch (error) {
      if (!(error instanceof AgentRequestError)) throw error
      if (doubaoLoad && unavailableMode(error)) throw error
      const why = turnedDown(error)
      if (!why || givenUp?.()) throw error
      const opened = await send(rest)
      if (why === 'refused') this.refusedOnce = true
      // An agent may quote its servers: their environment holds the session's token, and the keys
      // of those it runs itself.
      const mask = createRedactor({ secrets: () => all.flatMap((server) => writtenKeys(server)) })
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
