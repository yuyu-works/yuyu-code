import type { SettingsCall, SettingsSnapshot } from '@shared/host-control'
import { listingIdOf } from '@shared/market-community'
import {
  serverName,
  specInputs,
  type CatalogServer,
  type MarketServer,
  type MarketSkill,
} from '@shared/marketplace'
import { keptTool, type SuggestedTool } from '@shared/workflow'
import { notFound } from '../errors'
import { t } from '../i18n'
import type { MarketCatalogService } from '../marketplace/catalog'
import type { MarketCommunityService } from '../marketplace/community'
import type { MarketSkillsService } from '../marketplace/skills'

export class WorkflowMarketTools {
  constructor(
    private readonly marketCommunity: Pick<MarketCommunityService, 'listing'>,
    private readonly marketCatalog: Pick<MarketCatalogService, 'search'>,
    private readonly marketSkills: Pick<MarketSkillsService, 'skills' | 'add'>,
    private readonly settingsCall: (call: SettingsCall) => Promise<SettingsSnapshot>,
  ) {}

  /**
   * The Marketplace entry a workflow names a tool by, as its card shows it: a Kettu Marketplace
   * listing, an MCP Registry server or a skill of the catalog; null when there is none.
   */
  async resolve(kind: 'mcp' | 'skill', ref: string): Promise<SuggestedTool | null> {
    const listing = listingIdOf(ref)
    if (kind === 'mcp') {
      let server: CatalogServer | null
      if (listing) {
        const found = await this.marketCommunity.listing(listing)
        server =
          found.state === 'listed' && found.listing.kind === 'mcp-server' ? found.server : null
      } else {
        server = (await this.marketCatalog.search(ref)).items.find((s) => s.id === ref) ?? null
      }
      if (!server) return null
      const setup =
        server.spec.type === 'http' && server.spec.oauth
          ? 'sign-in'
          : specInputs(server.spec).some((input) => input.required)
            ? 'keys'
            : 'none'
      return {
        kind,
        ref,
        title: server.title,
        description: server.description || null,
        server,
        skill: null,
        setup,
      }
    }
    if (listing) {
      const found = await this.marketCommunity.listing(listing)
      if (found.state !== 'listed' || found.listing.kind !== 'skill') return null
      return {
        kind,
        ref,
        title: found.listing.name,
        description: found.listing.description || null,
        server: null,
        skill: { kind: 'kettu', id: listing },
        setup: 'none',
      }
    }
    const skill = (await this.marketSkills.skills()).catalog.find((s) => s.id === ref)
    if (!skill) return null
    return {
      kind,
      ref,
      title: skill.name,
      description: skill.description || null,
      server: null,
      skill: { kind: 'catalog', id: ref },
      setup: 'none',
    }
  }

  /**
   * Installs a tool a workflow card's Start names, for every agent as the Marketplace installs by
   * default, or turns on the one Kettu keeps off. The change is an edit of the list its owner
   * holds, so it never writes over another install made meanwhile.
   */
  async install(tool: SuggestedTool): Promise<void> {
    const { marketplace } = (await this.settingsCall({ kind: 'read' })).file
    if (tool.kind === 'skill') {
      const own = keptTool(marketplace.skills, tool.ref)
      if (own?.on) return
      let entry: MarketSkill
      if (own) {
        entry = { ...own, on: true }
      } else {
        if (!tool.skill) throw notFound(t('workflow.toolGone', { name: tool.title }))
        entry = { ...(await this.marketSkills.add(tool.skill)), agents: 'all', on: true }
      }
      await this.settingsCall({
        kind: 'change',
        patch: { marketplace: { skillsEdit: { put: [entry] } } },
      })
      return
    }
    const own = keptTool(marketplace.mcp, tool.ref)
    if (own?.on) return
    let entry: MarketServer
    if (own) {
      entry = { ...own, on: true }
    } else {
      const server = tool.server
      if (!server) throw notFound(t('workflow.toolGone', { name: tool.title }))
      const kettu = listingIdOf(server.id) !== null
      entry = {
        id: server.id,
        name: serverName(kettu ? server.title : server.id, marketplace.mcp, server.title),
        title: server.title,
        source: kettu ? 'kettu' : 'registry',
        version: server.version,
        spec: server.spec,
        agents: 'all',
        on: true,
      }
    }
    await this.settingsCall({
      kind: 'change',
      patch: { marketplace: { mcpEdit: { put: [entry] } } },
    })
  }
}
