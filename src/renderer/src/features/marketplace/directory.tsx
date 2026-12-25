// Marketplace directory content: Discover home shelves, kind pages (Plugins, Skills, MCP servers,
// Workflows, Themes), unified Search results, and Installed view inside the rail layout.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { PartBoundary } from '@renderer/components/part-boundary'
import type { SkillRepository } from '@shared/marketplace'
import { ArrowLeft01Icon, ArrowRight01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PublishableKind } from '@shared/market-publish'
import {
  catalogHasItems,
  combineMarketErrorDetails,
  extractMarketErrorDetail,
} from '@shared/marketplace-discover'
import { pluginsCommunityScope, type MarketplacePluginFilter } from '@shared/marketplace-sync'
import { EmptyState, Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import {
  useCloudOffHere,
  useMarketplaceCatalogOffHere,
} from '@renderer/features/settings/use-cloud-off-here'
import { mediumAgo } from '@renderer/lib/format'
import { isWeb } from '@renderer/lib/platform'
import { useAccountStore } from '@renderer/stores/account'
import { loadHostThemes, useHostScope } from '@renderer/stores/host-scope'
import {
  SEARCH_MAX,
  SEARCH_MIN,
  communityScopeKey,
  type CommunityScope,
} from '@renderer/stores/marketplace'
import {
  setMarketplaceSubtab,
  type MarketplaceInstalledTab,
  type MarketplaceTab,
} from '@renderer/stores/view'
import { useHostAway } from '@renderer/stores/window-host'
import {
  avatarPackHostKey,
  EMPTY_AVATAR_PACKS,
  useAvatarPacksStore,
} from '@renderer/stores/avatar-packs'
import { AppearanceDiscoverView, type AppearanceFilter } from './avatar-packs-ui'
import { LocalCatalogOffCard } from './catalog-off-card'
import {
  buildDiscoverAllSections,
  buildDiscoverAllState,
  buildSearchBuckets,
  buildThemesGalleryModel,
  searchFailedEmpty,
  type CatalogSort,
  type DiscoverKind,
  type DiscoverSectionModel,
  type DiscoverSources,
  type SearchBuckets,
  type ThemeModeFilter,
} from './discover-model'
import { useDiscoverSources } from './discover-sources'
import {
  DiscoverRowColumns,
  DiscoverSearchView,
  FeaturedRow,
  McpKindPage,
  PagedRows,
  PluginsKindPage,
  SkillsKindPage,
  SortDropdown,
  WorkflowsKindPage,
} from './discover-views'
import { MarketPageHead, MarketRailToggleButton } from './market-rail'
import { useNativePluginsStore } from './native-plugin-hooks'
import { notifyMarketUpdateCheckCompleted } from './needs-inbox-store'
import { InstalledView, YourListingsPage } from './lazy-views'
import { useListMemory } from './list-memory'
import { MarketAway } from './parts'
import { CatalogFailedState } from './catalog-failure'
import { QuietNote, SkeletonSection } from './rows'
import { useInstalledSearchMatches, type InstalledSearchMatches } from './search-installed-hooks'

// Featured picks stay hidden until our Marketplace service supports them.
import { MARKETPLACE_FEATURED as SHOW_FEATURED } from '@shared/yuyu/features'
import { ThemesGalleryView } from './theme-gallery'
import { retryWorkflows, useWorkflows } from './workflow-actions'

const SEARCH_DELAY_MS = 260

const tabToPublishKind = (tab: MarketplaceTab): PublishableKind | null =>
  tab === 'plugins'
    ? 'agent-plugin'
    : tab === 'skills'
      ? 'skill'
      : tab === 'mcp'
        ? 'mcp-server'
        : tab === 'workflow'
          ? 'workflow'
          : tab === 'themes'
            ? 'theme'
            : null

function communityScopeFor(
  tab: MarketplaceTab,
  query: string,
  pluginFilter: MarketplacePluginFilter = 'all',
): CommunityScope {
  const kind = tabToPublishKind(tab)
  const q = query.slice(0, SEARCH_MAX)
  // Search always loads the unified community scope so kind filters show true counts across all kinds.
  if (q) return { q }
  if (tab === 'plugins') return pluginsCommunityScope(pluginFilter)
  return kind ? { kind } : {}
}

export function Directory({
  tab,
  subtab,
  forceSearch = false,
  onOpenAddGithub,
  onOpenImport,
}: {
  tab: MarketplaceTab
  subtab: MarketplaceInstalledTab
  forceSearch?: boolean
  onOpenAddGithub: () => void
  onOpenImport?: (targetHostId?: string | null) => void
}) {
  const { i18n } = useTranslation('marketplace')
  const scope = useHostScope()
  const hostAway = useHostAway(scope.hostId)
  const chosenOffline = hostAway !== null
  const { useMarketplaceStore } = scope
  const query = useMarketplaceStore((s) => s.query)
  const pluginFilter = useMarketplaceStore((s) => s.pluginFilter)
  const [expanded, setExpanded] = useListMemory<{ scopeKey: string; id: string } | null>(
    'section',
    null,
  )

  const q = query.trim()
  const isSearching = forceSearch || q.length > 0
  const isInstalledView = !isSearching && tab === 'installed'
  const discoverKind: DiscoverKind =
    tab === 'plugins' || tab === 'skills' || tab === 'mcp' || tab === 'workflow' || tab === 'themes'
      ? tab
      : 'all'

  // Prefetch secondary rail pages while idle to avoid skeleton flashes on first switch.
  useEffect(() => {
    const prefetch = () => {
      void InstalledView.preload().catch(() => {})
      void YourListingsPage.preload().catch(() => {})
    }
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 600 })
      return () => window.cancelIdleCallback(id)
    }
    const timer = window.setTimeout(prefetch, 150)
    return () => window.clearTimeout(timer)
  }, [])

  const [debouncedQuery, setDebouncedQuery] = useState(q)
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(q), q ? SEARCH_DELAY_MS : 0)
    return () => clearTimeout(timer)
  }, [q])

  const activeSearchQuery = isSearching ? debouncedQuery || q : ''

  const expandScopeKey = `${tab}|${activeSearchQuery}`
  const expandedSectionId = expanded?.scopeKey === expandScopeKey ? expanded.id : null
  const onExpandSection = (id: string | null) =>
    setExpanded(id ? { scopeKey: expandScopeKey, id } : null)

  const registry =
    isSearching && debouncedQuery.length >= SEARCH_MIN ? debouncedQuery.slice(0, SEARCH_MAX) : null

  useEffect(() => {
    const store = useMarketplaceStore.getState()
    if (registry === null) {
      store.clearSearch()
      return
    }
    if (
      store.search?.query === registry &&
      (store.search.result !== null || store.search.loading)
    ) {
      return
    }
    void store.find(registry)
  }, [registry, useMarketplaceStore])

  // Refresh community pages when account sign-in, cloud mode, or Local-mode catalog switch changes.
  const accountState = useAccountStore((s) => s.status?.state ?? null)
  const cloudOff = useCloudOffHere()
  const catalogOff = useMarketplaceCatalogOffHere()

  // A reset, as on an account change, empties the pages; they are read again then.
  const generation = useMarketplaceStore((s) => s.communityGeneration)
  const activeCommunityScope = communityScopeFor(
    isSearching ? 'all' : tab,
    activeSearchQuery,
    pluginFilter,
  )
  const communityKey = !isInstalledView ? communityScopeKey(activeCommunityScope) : null
  useEffect(() => {
    const store = useMarketplaceStore.getState()
    if (!activeCommunityScope.q) store.clearCommunitySearch()
    if (catalogOff) {
      if (Object.keys(store.communityPages).length > 0) {
        useMarketplaceStore.setState({ communityPages: {} })
      }
      return
    }
    if (communityKey !== null) {
      store.ensureCommunity(activeCommunityScope)
    }
    // communityKey tracks tab, pluginFilter, and activeSearchQuery together.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [communityKey, catalogOff, useMarketplaceStore, generation])

  const prevCatalogOff = useRef(catalogOff)
  useEffect(() => {
    const catalogToggled = prevCatalogOff.current !== catalogOff
    prevCatalogOff.current = catalogOff
    if (catalogOff) {
      if (Object.keys(useMarketplaceStore.getState().communityPages).length > 0) {
        useMarketplaceStore.setState({ communityPages: {} })
      }
      return
    }
    if (catalogToggled) {
      const store = useMarketplaceStore.getState()
      useMarketplaceStore.setState({ communityPages: {} })
      void store.loadCommunity({}, true)
      if (SHOW_FEATURED) void store.loadFeatured(true)
      if (communityKey !== null && communityKey !== communityScopeKey({})) {
        void store.loadCommunity(activeCommunityScope, true)
      }
      if (tab === 'themes') {
        void store.loadCommunity({ kind: 'avatar-pack' }, true)
      }
      void store.loadCommunityInstalled(true)
      return
    }
    if (scope.hostId !== null || accountState === null) return
    const expected = accountState === 'signed-in' && !cloudOff
    const store = useMarketplaceStore.getState()
    const stale = Object.values(store.communityPages).some(
      (page) => !page.loading && page.signedIn !== expected,
    )
    if (stale) {
      store.resetCommunity()
      void store.loadCommunity({}, true)
      if (communityKey !== null && communityKey !== communityScopeKey({})) {
        void store.loadCommunity(activeCommunityScope, true)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountState, cloudOff, catalogOff, scope.hostId, useMarketplaceStore])

  const discoverSources = useDiscoverSources()
  const searchBuckets = useMemo(
    () =>
      isSearching
        ? buildSearchBuckets(discoverSources, activeSearchQuery, registry, i18n.language)
        : null,
    [isSearching, discoverSources, activeSearchQuery, registry, i18n.language],
  )
  const installedMatches = useInstalledSearchMatches(isSearching ? activeSearchQuery : '')

  const checkingUpdates = useMarketplaceStore((s) => s.checkingUpdates)
  const singleLastCheckedAt = useMarketplaceStore((s) => s.lastCheckedAt)
  const nativePlugins = useNativePluginsStore((s) => s.plugins)
  const localDesktop = scope.hostId === null && !isWeb
  const latestCheckedAt = useMemo(() => {
    let latest = singleLastCheckedAt ?? 0
    if (localDesktop) {
      for (const np of nativePlugins) {
        if (np.lastCheckedAt && np.lastCheckedAt > latest) latest = np.lastCheckedAt
      }
    }
    return latest > 0 ? latest : null
  }, [singleLastCheckedAt, localDesktop, nativePlugins])

  const handleCheckAllUpdates = () => {
    if (chosenOffline) return
    notifyMarketUpdateCheckCompleted()
    const hasSkills = scope.useSettingsStore.getState().settings.marketplace.skills.length > 0
    void loadHostThemes(scope.hostId, true)
    void useMarketplaceStore.getState().checkAllUpdates({
      hasSkills,
      checkNative: localDesktop ? () => useNativePluginsStore.getState().checkUpdates() : undefined,
    })
  }

  return (
    <div className="ui-as-integrations k-mkt mx">
      <MarketAway>
        {isInstalledView ? (
          <PartBoundary fallback={<SkeletonSection />}>
            <InstalledView
              query=""
              subtab={subtab}
              onSubtabChange={(next) => setMarketplaceSubtab(next)}
              onOpenImport={onOpenImport ?? (() => {})}
              checkingUpdates={checkingUpdates}
              latestCheckedAt={latestCheckedAt}
              checkUpdatesDisabled={chosenOffline}
              onCheckAllUpdates={handleCheckAllUpdates}
            />
          </PartBoundary>
        ) : (
          <DiscoverBody
            kind={isSearching ? 'all' : discoverKind}
            query={isSearching ? q : ''}
            pluginFilter={pluginFilter}
            onPluginFilterChange={(next) => useMarketplaceStore.setState({ pluginFilter: next })}
            registry={registry}
            src={discoverSources}
            searchBuckets={searchBuckets}
            installedMatches={installedMatches}
            expandedSectionId={expandedSectionId}
            onExpandSection={onExpandSection}
            onOpenAddGithub={onOpenAddGithub}
          />
        )}
      </MarketAway>
    </div>
  )
}

function AppearanceKindPage({
  src,
  avatarPackPage,
  communityAvatarPacks,
}: {
  src: DiscoverSources
  avatarPackPage: DiscoverSources['communityPages'][string] | null
  communityAvatarPacks: DiscoverSources['communityPages'][string]['items']
}) {
  const { t, i18n } = useTranslation('marketplace')
  const scope = useHostScope()
  const catalogOff = useMarketplaceCatalogOffHere()
  const [filter, setFilter] = useListMemory<AppearanceFilter>('themes.filter', 'all')
  const [sort, setSort] = useListMemory<CatalogSort>('themes.sort', 'popular')
  const [mode, setMode] = useListMemory<ThemeModeFilter>('themes.mode', 'all')
  const installedAvatarCount = useAvatarPacksStore(
    (s) => (s.packsByHost[avatarPackHostKey(scope.hostId)] ?? EMPTY_AVATAR_PACKS).length,
  )

  const themesSummary = useMemo(() => {
    const model = buildThemesGalleryModel(
      src,
      { mode: 'all', sort, includeBuiltIn: scope.hostId === null },
      i18n.language,
    )
    return { count: model.modeCounts.all, isOpen: model.totalIsOpen }
  }, [src, sort, scope.hostId, i18n.language])

  const avatarSectionShowsFailed =
    filter !== 'themes' &&
    !catalogOff &&
    Boolean(avatarPackPage?.error) &&
    !avatarPackPage?.loading &&
    (avatarPackPage?.items.length ?? 0) === 0 &&
    installedAvatarCount === 0
  const hideTopNotes = filter === 'avatars' && avatarSectionShowsFailed

  return (
    <>
      <MarketPageHead
        title={t('page.tabs.themes')}
        subtitle={t('kindIntro.themes')}
        end={filter !== 'avatars' ? <SortDropdown sort={sort} onChange={setSort} /> : undefined}
      />
      {!hideTopNotes && (
        <DiscoverNotes
          kind="themes"
          registry={null}
          query=""
          searchFailed={false}
          src={src}
          appearanceFilter={filter}
          suppressAvatarError={avatarSectionShowsFailed}
        />
      )}
      <AppearanceDiscoverView
        filter={filter}
        onFilterChange={setFilter}
        communityAvatarPacks={communityAvatarPacks}
        avatarPackPage={catalogOff ? undefined : avatarPackPage}
        onRetryAvatarPacks={() =>
          scope.useMarketplaceStore.getState().loadCommunity({ kind: 'avatar-pack' }, true)
        }
        themesCount={themesSummary.count}
        themesCountOpen={themesSummary.isOpen}
        themesContent={
          <ThemesGalleryView
            src={src}
            sort={sort}
            mode={mode}
            onModeChange={setMode}
            showHeading={filter === 'all'}
          />
        }
      />
    </>
  )
}

function DiscoverBody({
  kind,
  query,
  pluginFilter,
  onPluginFilterChange,
  registry,
  src,
  searchBuckets,
  installedMatches,
  expandedSectionId,
  onExpandSection,
  onOpenAddGithub,
}: {
  kind: DiscoverKind
  query: string
  pluginFilter: MarketplacePluginFilter
  onPluginFilterChange: (next: MarketplacePluginFilter) => void
  registry: string | null
  src: DiscoverSources
  searchBuckets: SearchBuckets | null
  installedMatches: InstalledSearchMatches
  expandedSectionId: string | null
  onExpandSection: (id: string | null) => void
  onOpenAddGithub: () => void
}) {
  const { t, i18n } = useTranslation('marketplace')
  const locale = i18n.language
  const { useMarketplaceStore } = useHostScope()
  const catalogOff = useMarketplaceCatalogOffHere()
  const isSearching = query.length > 0

  const generation = useMarketplaceStore((s) => s.communityGeneration)
  useEffect(() => {
    if (kind === 'themes' && !catalogOff) {
      void useMarketplaceStore.getState().loadCommunity({ kind: 'avatar-pack' })
    }
  }, [kind, catalogOff, useMarketplaceStore, generation])

  const avatarPackPage = useMemo(() => {
    if (catalogOff) return null
    const scopeKey = communityScopeKey({ kind: 'avatar-pack' })
    return src.communityPages[scopeKey] ?? null
  }, [catalogOff, src.communityPages])

  const communityAvatarPacks = useMemo(() => avatarPackPage?.items ?? [], [avatarPackPage])

  const sections = useMemo(() => {
    if (isSearching || kind !== 'all') return []
    return buildDiscoverAllSections(src, locale, { omitFeatured: !SHOW_FEATURED || catalogOff })
  }, [isSearching, kind, src, locale, catalogOff])

  const discoverState = useMemo(
    () => (isSearching || kind !== 'all' ? null : buildDiscoverAllState(src, sections)),
    [isSearching, kind, src, sections],
  )

  const expandedSection = expandedSectionId
    ? (sections.find((s) => s.id === expandedSectionId) ?? null)
    : null

  const discoverNotes = (
    <DiscoverNotes
      kind={kind}
      registry={registry}
      query={query}
      communityScope={
        searchBuckets?.communityScope ??
        (kind === 'plugins' ? pluginsCommunityScope(pluginFilter) : undefined)
      }
      searchFailed={
        searchBuckets !== null && searchFailedEmpty(searchBuckets, installedMatches.total)
      }
      src={src}
    />
  )

  const retryDiscoverHome = async () => {
    const store = useMarketplaceStore.getState()
    const tasks: Promise<unknown>[] = []
    if (discoverState?.catalogError) tasks.push(store.loadCatalog(true))
    if (discoverState?.communityError && !catalogOff) tasks.push(store.loadCommunity({}, true))
    if (discoverState && discoverState.skillsErrors.length > 0) {
      const hasTop = discoverState.skillsErrors.some((entry) => entry.repoId === null)
      if (hasTop) {
        tasks.push(store.loadSkills(true))
      } else {
        const failedRepos = [
          ...new Set(
            discoverState.skillsErrors
              .map((entry) => entry.repoId)
              .filter((id): id is string => id !== null),
          ),
        ]
        for (const repoId of failedRepos) tasks.push(store.loadSkillRepository(repoId, true))
      }
    }
    if (tasks.length === 0) {
      tasks.push(store.loadCatalog(true), store.loadSkills(true))
      if (!catalogOff) tasks.push(store.loadCommunity({}, true))
    }
    await Promise.all(tasks)
  }

  return (
    <>
      {isSearching && searchBuckets ? (
        <DiscoverSearchView
          query={query}
          buckets={searchBuckets}
          installedMatches={installedMatches}
          onOpenAddGithub={onOpenAddGithub}
          notes={discoverNotes}
        />
      ) : kind === 'skills' ? (
        <SkillsKindPage src={src} notes={discoverNotes} />
      ) : kind === 'mcp' ? (
        <McpKindPage src={src} notes={discoverNotes} />
      ) : kind === 'plugins' ? (
        <PluginsKindPage
          src={src}
          filter={pluginFilter}
          onFilterChange={onPluginFilterChange}
          notes={discoverNotes}
        />
      ) : kind === 'workflow' ? (
        <WorkflowsKindPage src={src} notes={discoverNotes} />
      ) : kind === 'themes' ? (
        <AppearanceKindPage
          src={src}
          avatarPackPage={avatarPackPage}
          communityAvatarPacks={communityAvatarPacks}
        />
      ) : expandedSection ? (
        <section className="mx-dsec">
          <div className="mx-crumb-row">
            <MarketRailToggleButton />
            <button type="button" className="mx-back" onClick={() => onExpandSection(null)}>
              <Icon icon={ArrowLeft01Icon} size={14} />
              <span>{t('v2.spaces.discover')}</span>
            </button>
          </div>
          <div className="mx-sechead" style={{ marginTop: 12 }}>
            <h2>{t(expandedSection.titleKey as 'sections.featured')}</h2>
            {expandedSection.showCount && (
              <span className="mx-sechead__n">{expandedSection.entries.length}</span>
            )}
            {expandedSection.subtitleKey && (
              <span className="mx-sechead__sub">
                {t(expandedSection.subtitleKey as 'redesign.sections.featuredSub')}
              </span>
            )}
          </div>
          {discoverNotes}
          <PagedRows
            list="section"
            entries={expandedSection.entries}
            scopeKey={expandedSection.id}
            tab="all"
          />
          {expandedSection.hasMorePages && expandedSection.communityScope && (
            <div className="mx-loadmore">
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  void useMarketplaceStore
                    .getState()
                    .loadMoreCommunity(expandedSection.communityScope!)
                }
              >
                {t('more.load')}
              </Button>
            </div>
          )}
        </section>
      ) : (
        <>
          <MarketPageHead title={t('v2.spaces.discover')} subtitle={t('rail.discoverSubtitle')} />

          {discoverState?.viewState !== 'failed' && discoverNotes}

          {catalogOff && <LocalCatalogOffCard discover />}

          {discoverState?.viewState === 'loading' ? (
            <SkeletonSection />
          ) : discoverState?.viewState === 'failed' ? (
            <CatalogFailedState
              title={t('catalog.discoverFailedTitle')}
              text={t('catalog.failedText')}
              detail={combineMarketErrorDetails(
                [
                  { label: t('notes.sourceMcpCatalog'), error: discoverState.catalogError },
                  { label: t('page.title'), error: discoverState.communityError },
                  ...discoverState.skillsErrors.map((entry) => ({
                    label: entry.repoId ?? t('page.tabs.skills'),
                    error: entry.error,
                  })),
                ],
                locale,
              )}
              onRetry={retryDiscoverHome}
            />
          ) : sections.length === 0 ? (
            <div className="ui-as-rise ui-as-int-empty">
              <EmptyState title={t('catalog.emptyTitle')} text={t('catalog.emptyText')} />
            </div>
          ) : (
            <>
              {sections.map((section) => (
                <DiscoverSection
                  key={section.id}
                  section={section}
                  kind="all"
                  onSeeAll={() => onExpandSection(section.id)}
                />
              ))}
            </>
          )}
        </>
      )}
    </>
  )
}

function DiscoverSection({
  section,
  kind,
  onSeeAll,
}: {
  section: DiscoverSectionModel
  kind: DiscoverKind
  onSeeAll: () => void
}) {
  const { t } = useTranslation('marketplace')
  const { useMarketplaceStore } = useHostScope()
  const isFeatured = section.id === 'featured'
  const limit = section.previewLimit
  const shown = limit ? section.entries.slice(0, limit) : section.entries
  const hasOverflow =
    !isFeatured &&
    (Boolean(limit && section.entries.length > limit) || Boolean(limit && section.hasMorePages))

  return (
    <section className="mx-dsec" style={isFeatured ? { marginTop: 22 } : undefined}>
      <div className="mx-sechead">
        <h2>{t(section.titleKey as 'sections.featured')}</h2>
        {section.showCount && section.entries.length > 0 && (
          <span className="mx-sechead__n">
            {section.hasMorePages
              ? t('sections.countOpen', { count: section.entries.length })
              : section.entries.length}
          </span>
        )}
        {section.subtitleKey && (
          <span className="mx-sechead__sub">
            {t(section.subtitleKey as 'redesign.sections.featuredSub')}
          </span>
        )}
        {hasOverflow && (
          <div className="mx-sechead__end">
            <button type="button" className="mx-more" onClick={onSeeAll}>
              <span>{t('redesign.sections.seeAll')}</span>
              <Icon icon={ArrowRight01Icon} size={14} />
            </button>
          </div>
        )}
      </div>

      {isFeatured ? (
        <FeaturedRow entries={shown} pending={section.pending} tab={kind} />
      ) : (
        <DiscoverRowColumns entries={shown} pending={section.pending} tab={kind} />
      )}

      {!limit && section.hasMorePages && section.communityScope && (
        <div className="mx-loadmore">
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void useMarketplaceStore.getState().loadMoreCommunity(section.communityScope!)
            }
          >
            {t('more.load')}
          </Button>
        </div>
      )}
    </section>
  )
}

function DiscoverNotes({
  kind,
  registry,
  query,
  communityScope,
  searchFailed,
  src,
  appearanceFilter = 'all',
  suppressAvatarError = false,
}: {
  kind: DiscoverKind
  registry: string | null
  query: string
  communityScope?: CommunityScope
  /** The page itself says that the search failed, and why. */
  searchFailed: boolean
  src: DiscoverSources
  appearanceFilter?: AppearanceFilter
  suppressAvatarError?: boolean
}) {
  const { t, i18n } = useTranslation('marketplace')
  const scope = useHostScope()
  const { useMarketplaceStore } = scope
  const catalogError = useMarketplaceStore((s) => s.catalogError)
  const skillsError = useMarketplaceStore((s) => s.skillsError)
  const store = useMarketplaceStore.getState
  const workflows = useWorkflows()
  const notes: ReactNode[] = []

  if (searchFailed) return null

  const showSkills = kind === 'all' || kind === 'skills'
  const showMcp = kind === 'all' || kind === 'mcp'
  const hasRepoErrors = (src.skills?.repositories ?? []).some((r) => r.error !== null)
  const rawSkillsError = skillsError ?? src.skills?.error ?? null

  if (showSkills && rawSkillsError && !hasRepoErrors) {
    const rawError = rawSkillsError
    notes.push(
      <QuietNote
        key="skills"
        detail={extractMarketErrorDetail(rawError)}
        action={<Retry onRetry={() => store().loadSkills(true)} />}
      >
        {t('notes.skillsBrief')}
      </QuietNote>,
    )
  }
  if (showSkills) {
    // One note for each reason, since a network's trouble or GitHub's limit fails many at once.
    const failed = new Map<string, SkillRepository[]>()
    for (const r of src.skills?.repositories ?? []) {
      if (r.error !== null) {
        const key = extractMarketErrorDetail(r.error) ?? r.error
        failed.set(key, [...(failed.get(key) ?? []), r])
      }
    }
    for (const [detail, repositories] of failed) {
      const [first] = repositories
      if (!first) continue
      const retry = async () => {
        await Promise.all(repositories.map((r) => store().loadSkillRepository(r.id, true)))
      }
      notes.push(
        <QuietNote key={`skills:${detail}`} detail={detail} action={<Retry onRetry={retry} />}>
          {repositories.length > 1
            ? t('notes.skillRepositoriesBrief', { count: repositories.length })
            : t(first.read ? 'notes.skillRepositoryStaleBrief' : 'notes.skillRepositoryBrief', {
                repository: first.id,
              })}
        </QuietNote>,
      )
    }
  }
  if (showMcp && (catalogError || src.catalog?.error)) {
    const fetchedAt = src.catalog?.fetchedAt ?? null
    const rawCatalogError = catalogError ?? src.catalog?.error ?? null
    notes.push(
      <QuietNote
        key="catalog"
        detail={extractMarketErrorDetail(rawCatalogError)}
        action={<Retry onRetry={() => store().loadCatalog(true)} />}
      >
        {!catalogHasItems(src.catalog)
          ? t('notes.catalogBrief')
          : fetchedAt === null
            ? t('catalog.stale')
            : t('catalog.staleSince', { ago: mediumAgo(fetchedAt) })}
      </QuietNote>,
    )
  }
  if (
    (kind === 'all' || kind === 'workflow') &&
    workflows.error &&
    workflows.entries.length === 0
  ) {
    notes.push(
      <QuietNote
        key="workflows"
        detail={extractMarketErrorDetail(workflows.error)}
        action={<Retry onRetry={() => retryWorkflows(scope)} />}
      >
        {t('workflow.readFailedTitle')}
      </QuietNote>,
    )
  }
  if (kind === 'themes' && !query) {
    const themeScope: CommunityScope = { kind: 'theme' }
    const avatarScope: CommunityScope = { kind: 'avatar-pack' }
    const themeError =
      appearanceFilter === 'avatars'
        ? null
        : (src.communityPages[communityScopeKey(themeScope)]?.error ?? null)
    const avatarError =
      appearanceFilter === 'themes' || suppressAvatarError
        ? null
        : (src.communityPages[communityScopeKey(avatarScope)]?.error ?? null)
    const failedScopes: { scope: CommunityScope; label: string; error: string }[] = []
    if (themeError) {
      failedScopes.push({ scope: themeScope, label: t('appearance.subThemes'), error: themeError })
    }
    if (avatarError) {
      failedScopes.push({
        scope: avatarScope,
        label: t('appearance.avatarPacksHeading'),
        error: avatarError,
      })
    }
    if (failedScopes.length > 0) {
      const retryAppearance = async () => {
        await Promise.all(failedScopes.map((entry) => store().loadCommunity(entry.scope, true)))
      }
      const message =
        failedScopes.length === 2
          ? t('notes.communityBrief')
          : themeError
            ? t('notes.themesBrief')
            : t('notes.avatarPacksBrief')
      notes.push(
        <QuietNote
          key="community"
          detail={combineMarketErrorDetails(
            failedScopes.map((entry) => ({ label: entry.label, error: entry.error })),
            i18n.language,
          )}
          action={<Retry onRetry={retryAppearance} />}
        >
          {message}
        </QuietNote>,
      )
    }
  } else {
    const community = communityScope ?? communityScopeFor(kind, query)
    const communityFailure = src.communityPages[communityScopeKey(community)]?.error ?? null
    if (communityFailure && !searchFailed) {
      notes.push(
        <QuietNote
          key="community"
          detail={extractMarketErrorDetail(communityFailure)}
          action={<Retry onRetry={() => store().loadCommunity(community, true)} />}
        >
          {t('notes.communityBrief')}
        </QuietNote>,
      )
    }
  }
  const search = registry !== null && src.search?.query === registry ? src.search : null
  const searchError = search?.error ?? search?.result?.error ?? null
  if (showMcp && searchError && !searchFailed && registry !== null) {
    notes.push(
      <QuietNote
        key="search"
        detail={extractMarketErrorDetail(searchError)}
        action={<Retry onRetry={() => store().find(registry)} />}
      >
        {t('notes.searchBrief')}
      </QuietNote>,
    )
  }

  return notes.length > 0 ? <div className="k-mkt-notes">{notes}</div> : null
}

function Retry({ onRetry }: { onRetry: () => Promise<void> }) {
  const { t } = useTranslation('common')
  const [busy, setBusy] = useState(false)
  return (
    <Button
      size="sm"
      variant="ghost"
      loading={busy}
      icon={<Icon icon={RefreshIcon} size={14} />}
      onClick={() => {
        setBusy(true)
        void onRetry().finally(() => setBusy(false))
      }}
    >
      {t('actions.retry')}
    </Button>
  )
}
