// What the Marketplace's lists and search are built from, on the computer shown.

import { useEffect, useMemo } from 'react'
import { catalogHasItems } from '@shared/marketplace-discover'
import { PROTOCOL_BRIDGE_PLUGIN_ID } from '@shared/native-plugins'
import { useMarketplaceCatalogOffHere } from '@renderer/features/settings/use-cloud-off-here'
import { isWeb } from '@renderer/lib/platform'
import { LOCAL_SCOPE, useHostScope } from '@renderer/stores/host-scope'
import type { DiscoverSources } from './discover-model'
import { useMarketplaceScopeInfo } from './multi-host'
import { useNativePlugins } from './native-plugin-hooks'
import { useWorkflows } from './workflow-actions'

const EMPTY_COMMUNITY_PAGES: DiscoverSources['communityPages'] = {}
// Featured picks stay hidden until our Marketplace service supports them.
import { MARKETPLACE_FEATURED as SHOW_FEATURED } from '@shared/yuyu/features'

export function useDiscoverSources(): DiscoverSources {
  const { hostId, useMarketplaceStore } = useHostScope()
  const { hasMultipleComputers } = useMarketplaceScopeInfo()
  const catalogOff = useMarketplaceCatalogOffHere()
  const scopedCatalog = useMarketplaceStore((s) => s.catalog)
  const scopedCatalogError = useMarketplaceStore((s) => s.catalogError)
  const scopedCatalogLoading = useMarketplaceStore((s) => s.catalogLoading)
  const localCatalog = LOCAL_SCOPE.useMarketplaceStore((s) => s.catalog)
  const localCatalogError = LOCAL_SCOPE.useMarketplaceStore((s) => s.catalogError)
  const localCatalogLoading = LOCAL_SCOPE.useMarketplaceStore((s) => s.catalogLoading)
  const catalog = scopedCatalog ?? (hostId !== null ? localCatalog : null)
  const catalogError =
    scopedCatalog !== null
      ? scopedCatalog.error
      : (scopedCatalogError ??
        (hostId !== null ? (localCatalog?.error ?? localCatalogError) : null))
  const catalogLoading = scopedCatalogLoading || (hostId !== null && localCatalogLoading)
  const catalogPending =
    (!catalog && !scopedCatalogError && (hostId === null || !localCatalogError)) ||
    (!catalogHasItems(catalog) && !catalogError && catalogLoading)

  const scopedSkills = useMarketplaceStore((s) => s.skills)
  const scopedSkillsError = useMarketplaceStore((s) => s.skillsError)
  const scopedSkillsLoading = useMarketplaceStore((s) => s.skillsLoading)
  const localSkills = LOCAL_SCOPE.useMarketplaceStore((s) => s.skills)
  const localSkillsError = LOCAL_SCOPE.useMarketplaceStore((s) => s.skillsError)
  const localSkillsLoading = LOCAL_SCOPE.useMarketplaceStore((s) => s.skillsLoading)
  const skills = scopedSkills ?? (hostId !== null ? localSkills : null)
  const skillsError =
    scopedSkills !== null
      ? scopedSkills.error
      : (scopedSkillsError ?? (hostId !== null ? (localSkills?.error ?? localSkillsError) : null))
  const skillsLoading = scopedSkillsLoading || (hostId !== null && localSkillsLoading)
  const skillsPending =
    (!skills && !scopedSkillsError && (hostId === null || !localSkillsError)) ||
    ((skills?.catalog.length ?? 0) === 0 && !skillsError && skillsLoading)

  const scopedSearch = useMarketplaceStore((s) => s.search)
  const localSearch = LOCAL_SCOPE.useMarketplaceStore((s) => s.search)
  const search = scopedSearch ?? (hostId !== null ? localSearch : null)

  const { entries: workflows, loaded: workflowsLoaded, error: workflowsError } = useWorkflows()
  const workflowsPending = !workflowsLoaded
  const nativeAll = useNativePlugins()
  const nativePlugins = useMemo(
    // The protocol converter installs itself when a provider needs it, so it is never offered.
    // With 2+ computers, keep desktop native plugins visible on remote targets so rows can show
    // "Not on <platform>" or "Install on <name> itself" instead of disappearing.
    () =>
      !isWeb
        ? hostId === null
          ? nativeAll.plugins.filter((p) => p.compatible && p.id !== PROTOCOL_BRIDGE_PLUGIN_ID)
          : hasMultipleComputers
            ? nativeAll.plugins.filter((p) => p.id !== PROTOCOL_BRIDGE_PLUGIN_ID)
            : []
        : [],
    [hostId, hasMultipleComputers, nativeAll.plugins],
  )
  const featuredPicks = useMarketplaceStore((s) => s.featuredPicks)
  useEffect(() => {
    if (SHOW_FEATURED && !catalogOff) void useMarketplaceStore.getState().loadFeatured()
  }, [catalogOff, useMarketplaceStore])
  const rawCommunityPages = useMarketplaceStore((s) => s.communityPages)
  const localCommunityPages = LOCAL_SCOPE.useMarketplaceStore((s) => s.communityPages)
  const mergedCommunityPages = useMemo(() => {
    if (catalogOff) return EMPTY_COMMUNITY_PAGES
    if (hostId === null) return rawCommunityPages
    return { ...localCommunityPages, ...rawCommunityPages }
  }, [catalogOff, hostId, localCommunityPages, rawCommunityPages])

  return useMemo(
    () => ({
      catalog,
      catalogError,
      catalogPending,
      skills,
      skillsError,
      skillsPending,
      workflows,
      workflowsError,
      workflowsPending,
      nativePlugins,
      search,
      communityPages: mergedCommunityPages,
      catalogOff,
      ...(SHOW_FEATURED && featuredPicks && !catalogOff ? { featuredPicks } : {}),
    }),
    [
      featuredPicks,
      catalog,
      catalogError,
      catalogPending,
      skills,
      skillsError,
      skillsPending,
      workflows,
      workflowsError,
      workflowsPending,
      nativePlugins,
      search,
      mergedCommunityPages,
      catalogOff,
    ],
  )
}
