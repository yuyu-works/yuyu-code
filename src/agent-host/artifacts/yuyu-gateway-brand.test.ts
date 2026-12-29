// An agent that gets the short list reads the host's own tools through the gateway, find_tools and
// the guide's topics; they say Yuyu Code there as tools/list does. So does what an agent reads
// about the artifact types.

import { afterEach, describe, expect, it } from 'vitest'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { builtinToolName } from '@shared/yuyu/tool-labels'
import { GUIDE_TOOL } from '../guide/guide'
import { SSH_TOOLS } from '../ssh/tools'
import { FIND_TOOL, findTools, GATEWAY_TOOL, type ToolListing } from '../tool-gateway'
import { ArtifactService, type ArtifactServiceDeps } from './service'
import { TOOL_GROUPS } from './tool-groups'
import { ArtifactTypes } from './types/registry'

// Kettu as a word of its own, as brandText replaces it: not kettu://, KETTU_*, X-Kettu-Key or
// call_kettu_tool, which the code still uses.
const KETTU = /(?<![\w/\\@#.-])Kettu(?![\w/\\]|-[A-Z])/

const services: ArtifactService[] = []

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()))
})

/**
 * A service with every part on but SSH, whose tools are listed once the user sets up a server, and
 * plugins, whose tools come from the user: no tool runs here, so the parts need nothing more.
 */
async function everythingOn(): Promise<ArtifactService> {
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
async function call(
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

const viaGateway = (service: ArtifactService, args: unknown): ReturnType<typeof call> =>
  call(service, 'tools/call', { name: GATEWAY_TOOL, arguments: args }, 'core')

const texts = (result: CallToolResult): string =>
  result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

describe("the host's tools through the gateway", () => {
  it('are described as tools/list declares them, with Yuyu Code for Kettu', async () => {
    const service = await everythingOn()
    const { tools = [] } = await call(service, 'tools/list', {})
    expect(tools.length).toBeGreaterThan(50)
    for (const tool of tools) {
      const text = texts(await viaGateway(service, { tool: tool.name }))
      expect(text).toContain(`${tool.name}: ${tool.description}`)
      expect(text).toContain(JSON.stringify(tool.inputSchema))
      expect(text, tool.name).not.toMatch(KETTU)
    }
    const memory = texts(await viaGateway(service, { tool: 'forget_memory' }))
    expect(memory).toContain("Yuyu Code's memory")
  })

  it('are found with Yuyu Code for Kettu', async () => {
    const service = await everythingOn()
    service.servers('s1', '/repo', 'core')
    service.routerAccess('s1', '/repo', null)!.gate(['srv-ext'])
    const found = texts(
      await call(
        service,
        'tools/call',
        { name: FIND_TOOL, arguments: { query: 'memory' } },
        'core',
      ),
    )
    expect(found).toContain('tool "forget_memory"')
    expect(found).toContain("Yuyu Code's memory")
    expect(found).not.toMatch(KETTU)
    const named = texts(
      await call(service, 'tools/call', { name: FIND_TOOL, arguments: { query: 'yuyu' } }, 'core'),
    )
    expect(named).not.toContain('tool "forget_memory"')
  })

  // Dozens of them say Yuyu Code, which a search for "code" would match, crowding out the tools
  // of the servers behind the gateway that are about code.
  it('are not found by the product name', async () => {
    const service = await everythingOn()
    const { tools = [] } = await call(service, 'tools/list', {})
    const own = tools.filter((tool) => tool.description?.includes('Yuyu Code'))
    expect(own.length).toBeGreaterThan(10)
    const sandbox = { name: 'execute_code', description: 'Runs code.', inputSchema: {} } as Tool
    const found = texts(
      findTools('code', [
        ...own.map((tool) => ({ server: null, tool })),
        { server: 'sandbox', tool: sandbox },
      ]),
    )
    // The tools whose name or description says code besides the product name.
    const aboutCode = own.filter((tool) =>
      `${tool.name} ${tool.description!.replaceAll('Yuyu Code', '')}`
        .toLowerCase()
        .includes('code'),
    )
    const names = [...found.matchAll(/^- (?:server "\w+", )?tool "(\w+)"/gm)].map(
      ([, name]) => name,
    )
    expect(names).toEqual([...aboutCode.map((tool) => tool.name), 'execute_code'])
  })

  it("are listed with a guide topic's text with Yuyu Code for Kettu", async () => {
    const service = await everythingOn()
    const { tools = [] } = await call(service, 'tools/list', {})
    const guide = tools.find((tool) => tool.name === GUIDE_TOOL)
    const topics = (guide?.inputSchema.properties?.topic as { enum?: string[] } | undefined)?.enum
    expect(topics?.length).toBeGreaterThan(5)
    let named = false
    for (const topic of topics ?? []) {
      const text = texts(await viaGateway(service, { tool: GUIDE_TOOL, arguments: { topic } }))
      const listed = text.split('\n\n## The tools\n\n')[1] ?? ''
      expect(listed, topic).not.toMatch(KETTU)
      named ||= listed.includes('Yuyu Code')
    }
    expect(named).toBe(true)
  })
})

describe('what an agent reads about an artifact type', () => {
  it('says Yuyu Code shows and converts it', async () => {
    const service = await everythingOn()
    const document = texts(
      await call(service, 'tools/call', {
        name: 'read_artifact_type',
        arguments: { type: 'document' },
      }),
    )
    expect(document).toContain('Yuyu Code shows it')
    const sheet = texts(
      await call(service, 'tools/call', {
        name: 'read_artifact_type',
        arguments: { type: 'sheet' },
      }),
    )
    expect(sheet).toContain('Yuyu Code converts it')
    for (const text of [document, sheet]) expect(text).not.toMatch(KETTU)
  })

  it('says Yuyu Code in every type and reference page', () => {
    for (const type of new ArtifactTypes().list()) {
      const pages = Object.values(type.references).flatMap((page) => [page.title, page.text])
      for (const text of [type.title, type.summary, type.guidance, ...pages]) {
        expect(text, type.name).not.toMatch(KETTU)
      }
    }
  })
})

describe('built-in tool display aliases (#2227 rule 6)', () => {
  it('never collides with registered built-in tool names after builtinToolName', async () => {
    const service = await everythingOn()
    const { tools = [] } = await call(service, 'tools/list', {})
    const allNames = [
      ...new Set([
        ...tools.map((tool) => tool.name),
        ...TOOL_GROUPS.keys(),
        ...SSH_TOOLS.map((tool) => tool.name),
        GUIDE_TOOL,
        GATEWAY_TOOL,
        FIND_TOOL,
      ]),
    ]
    expect(allNames.length).toBeGreaterThan(50)
    expect(allNames).not.toContain('read_guide')
    expect(allNames).not.toContain('call_tool')

    const byDisplay = new Map<string, string>()
    for (const raw of allNames) {
      const shown = builtinToolName(raw)
      const existing = byDisplay.get(shown)
      expect(existing, `display name collision: ${raw} and ${existing} -> ${shown}`).toBeUndefined()
      byDisplay.set(shown, raw)
    }
  })
})
