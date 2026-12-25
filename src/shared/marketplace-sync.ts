// Pure filtering and scope rules for browsing cloud sync backend plugins in Marketplace.

import type { CommunityItem } from './market-community'

export type MarketplacePluginFilter = 'all' | 'sync'

/** Server query sent when browsing third-party cloud sync backend plugins in Marketplace. */
export const SYNC_PLUGINS_MARKETPLACE_QUERY = 'sync'

export type SyncPluginCandidate = Pick<CommunityItem, 'kind' | 'slug' | 'tags'>

const SYNC_SLUG_RE = /^sync-/i
const SYNC_TAG_RE = /^(?:sync-backend|cloud-sync)$/i

/** Returns the Marketplace community directory scope for the Plugins tab under `filter`. */
export function pluginsCommunityScope(filter: MarketplacePluginFilter): {
  kind: 'agent-plugin'
  q?: string
} {
  return filter === 'sync'
    ? { kind: 'agent-plugin', q: SYNC_PLUGINS_MARKETPLACE_QUERY }
    : { kind: 'agent-plugin' }
}

/** Whether a Marketplace community listing is a third-party cloud sync backend plugin. */
export function isSyncBackendCommunityPlugin(item: SyncPluginCandidate): boolean {
  if (item.kind !== 'agent-plugin') return false
  if (SYNC_SLUG_RE.test(item.slug.trim())) return true
  return item.tags?.some((tag) => SYNC_TAG_RE.test(tag.trim())) ?? false
}

/** Filters native and community plugins for the Plugins tab and decides whether the catalog gate replaces the list. */
export function filterPluginsForPage<TNative, TCommunity extends SyncPluginCandidate>(options: {
  filter: MarketplacePluginFilter
  catalogOff: boolean
  nativePlugins: readonly TNative[]
  communityItems: readonly TCommunity[]
}): {
  showCatalogGate: boolean
  nativePlugins: TNative[]
  communityItems: TCommunity[]
} {
  if (options.filter !== 'sync') {
    return {
      showCatalogGate: false,
      nativePlugins: [...options.nativePlugins],
      communityItems: [...options.communityItems],
    }
  }
  if (options.catalogOff) {
    return {
      showCatalogGate: true,
      nativePlugins: [],
      communityItems: [],
    }
  }
  return {
    showCatalogGate: false,
    nativePlugins: [],
    communityItems: options.communityItems.filter(isSyncBackendCommunityPlugin),
  }
}
