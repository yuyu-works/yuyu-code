import { expect, it } from 'vitest'
import type { CatalogServer, MarketServer } from '@shared/marketplace'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { WorkflowMarketTools } from './workflow-market-tools'

it('uses the registry title when a workflow installs a generic MCP server id', async () => {
  const server: CatalogServer = {
    id: 'com.cloudflare.mcp/mcp',
    title: 'Cloudflare Docs',
    publisher: 'Cloudflare',
    official: true,
    description: '',
    version: '1.0.0',
    updated: null,
    repository: null,
    website: null,
    brand: null,
    spec: {
      type: 'http',
      transport: 'streamable-http',
      url: 'https://example.com/mcp',
      headers: [],
    },
  }
  const added: MarketServer[] = []
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected community or skill call')
  }
  const tools = new WorkflowMarketTools(
    { listing: unused },
    { search: async (query) => ({ query, items: [server], error: null }) },
    { skills: unused, add: unused },
    async (call) => {
      if (call.kind === 'change') added.push(...(call.patch.marketplace?.mcpEdit?.put ?? []))
      return { file: DEFAULT_SETTINGS, desktop: true, facts: {} }
    },
  )
  const tool = await tools.resolve('mcp', server.id)
  if (!tool) throw new Error('Expected the registry entry')
  await tools.install(tool)
  expect(added).toMatchObject([{ id: server.id, name: 'cloudflare-docs', source: 'registry' }])
})
