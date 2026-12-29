import { afterEach } from 'vitest'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { ArtifactService, type ArtifactServiceDeps } from '../artifacts/service'
import { TOOL_GROUPS } from '../artifacts/tool-groups'
import { GUIDE_TOOL } from '../guide/guide'
import { SSH_TOOLS } from '../ssh/tools'
import { FIND_TOOL, GATEWAY_TOOL, type ToolListing } from '../tool-gateway'

const services: ArtifactService[] = []

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()))
})

/**
 * A service with every part on but SSH, whose tools are listed once the user sets up a server, and
 * plugins, whose tools come from the user: no tool runs here, so the parts need nothing more.
 */
export async function everythingOn(): Promise<ArtifactService> {
  const deps = {
    log: () => {},
    plan: {},
    suggest: { note: () => true },
    sessions: {},
    memory: { service: { enabled: true } },
    market: { on: true },
    computer: { call: () => Promise.reject(new Error('not in this test')) },
    workflow: { library: { suggest: true }, isStep: () => false },
    genui: {},
    inbox: {},
    fileAccess: {},
    skills: { of: () => [] },
    extensions: {},
    settings: {},
    routines: {},
    mcp: {},
    bots: {},
    decision: {},
  } as unknown as ArtifactServiceDeps
  const service = new ArtifactService(deps)
  services.push(service)
  await service.start()
  return service
}

/** What the service answers session s1's agent, given every tool or the short list. */
export async function call(
  service: ArtifactService,
  method: string,
  params: unknown,
  listing: ToolListing = 'all',
): Promise<{ tools?: Tool[] } & CallToolResult> {
  const [server] = service.servers('s1', '/repo', listing, true, true)
  if (!server || server.type !== 'http') throw new Error('No server')
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const body = (await response.json()) as {
    result?: { tools?: Tool[] } & CallToolResult
    error?: { message: string }
  }
  if (!body.result) throw new Error(body.error?.message ?? 'No result')
  return body.result
}

export async function registeredToolNames(): Promise<string[]> {
  const service = await everythingOn()
  const { tools = [] } = await call(service, 'tools/list', {})
  return [
    ...new Set([
      ...tools.map((tool) => tool.name),
      ...TOOL_GROUPS.keys(),
      ...SSH_TOOLS.map((tool) => tool.name),
      GUIDE_TOOL,
      GATEWAY_TOOL,
      FIND_TOOL,
    ]),
  ]
}
