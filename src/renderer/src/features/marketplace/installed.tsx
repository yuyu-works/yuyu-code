// Marketplace › Installed: everything the computer shown has, on one page. The kinds are filters
// on top, and what waits for the user is one button beside them, so nothing pushes the page down.

import { ErrorDetailsDisclosure } from './catalog-failure'
import { extractMarketErrorDetail } from '@shared/marketplace-discover'
import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { Alert02Icon, LaptopIcon, Store01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { SortableMarketCategory } from '@shared/marketplace-discover'
import type { MatrixKind } from '@shared/marketplace-computers'
import { Icon } from '@renderer/components/affect/app-shell'
import { avatarPackHostKey, useAvatarPacksStore } from '@renderer/stores/avatar-packs'
import {
  loadHostThemes,
  remoteThemesReadState,
  subscribeHostThemes,
  useHostScope,
} from '@renderer/stores/host-scope'
import { loadCards } from '@renderer/stores/market-cards'
import {
  openMarketplace,
  setMarketplaceTab,
  type MarketplaceInstalledTab,
} from '@renderer/stores/view'
import { BuiltInPage, BuiltInShelf } from './builtin'
import { AwayShelf } from './installed-away'
import { CardsBeside } from './installed-cards'
import { FoundShelf } from './installed-found'
import { useFoundElsewhere } from './installed-parts'
import { LooksList } from './installed-looks'
import { RowBones } from './installed-bones'
import { HereRow, RowList } from './installed-rows'
import { SkillsList } from './installed-skills'
import { KIND_TAB, useHereThings, type HereThing } from './installed-things'
import { useInstalledWork, type InstalledWork } from './installed-work'
import { KIND_ORDER, MARKET_REPLY_CARDS } from './market-kinds'
import {
  FilterBar,
  MarketButton,
  MarketEmpty,
  PageHeading,
  Shelf,
  type MarketFilter,
} from './market-ui'
import { useHereWord } from './market-numbers'
import { useMarketplaceScopeInfo } from './multi-host'
import { TodoButton, type UpdateCheck } from './needs-inbox'
import { useHeard } from './needs-inbox-heard'
import { closeMarketInbox } from './needs-inbox-store'
import { compareItem } from './published-keys'
import { useInstalledListings } from './use-item-text'
import { retryWorkflows, useWorkflows } from './workflow-actions'

/** The kinds that can be put on another computer from here; a look follows the user by itself. */
const AWAY_KIND: Partial<Record<SortableMarketCategory, MatrixKind>> = {
  mcp: 'mcp',
  skills: 'skills',
  workflow: 'workflows',
  plugins: 'plugins',
}

/** Reads what the page shows of the computer it is about, once it is opened there. */
function useInstalledReads(): void {
  const { hostId, useMarketplaceStore, useMcpStore } = useHostScope()
  useEffect(() => {
    void useMcpStore.getState().load()
    void useAvatarPacksStore.getState().refresh(hostId)
    if (MARKET_REPLY_CARDS) void loadCards(hostId)
    const store = useMarketplaceStore.getState()
    store.visitAuxiliary({ installed: true })
    if (!store.skills && !store.skillsLoading) void store.loadSkills(false, true)
    void store.loadLocalSkillSources()
    if (!store.terminal) void store.loadTerminal()
    if (!store.discovery && !store.discoveryLoading) void store.loadDiscovery()
  }, [hostId, useMarketplaceStore, useMcpStore])
  useInstalledListings()
}

export function InstalledView({
  shows,
  onShow,
  onImport,
  check,
}: {
  shows: MarketplaceInstalledTab
  onShow: (next: MarketplaceInstalledTab) => void
  /** Imports everything the agents keep for themselves. */
  onImport: (hostId?: string | null) => void
  check: UpdateCheck
}) {
  const { t } = useTranslation('marketplace')
  const { hostId, useMarketplaceStore } = useHostScope()
  const { hasMultipleComputers } = useMarketplaceScopeInfo()
  const here = useHereWord()
  useInstalledReads()
  const all = useHereThings({ builtIn: true })
  // Kettu's own look was not installed, so it counts nowhere and stands only among the looks.
  const things = useMemo(
    () => all.filter((thing) => thing.is !== 'theme' || thing.theme !== null),
    [all],
  )
  const work = useInstalledWork(things)
  const heard = useHeard()
  const found = useFoundElsewhere()
  const reading = useMarketplaceStore((s) => s.plugins === null && !s.pluginsError)
  const { loaded: flowsRead } = useWorkflows()
  useEffect(() => closeMarketInbox, [])

  const filters: MarketFilter[] = KIND_ORDER.map((kind) => {
    const ofKind = things.filter((thing) => thing.kind === kind)
    return {
      id: KIND_TAB[kind],
      label: t(`market.kinds.${kind}`),
      count: ofKind.length,
    }
  })
  filters.push({ id: 'builtin', label: t('market.kinds.builtin') })

  const kind = KIND_ORDER.find((id) => KIND_TAB[id] === shows) ?? null
  return (
    <>
      <PageHeading
        title={t('market.nav.installed')}
        line={t('market.installed.line', { computer: here })}
        end={
          hasMultipleComputers && (
            <MarketButton
              onClick={() => openMarketplace({ item: compareItem(), tab: 'installed' })}
            >
              <Icon icon={LaptopIcon} size={15} />
              {t('market.computers.compare')}
            </MarketButton>
          )
        }
      />
      <FilterBar
        className="mkt-installed-filters"
        label={t('market.nav.installed')}
        filters={filters}
        value={shows === 'all' ? null : shows}
        onChange={(next) => onShow((next as MarketplaceInstalledTab | null) ?? 'all')}
        end={<TodoButton work={work} heard={heard} things={things} check={check} />}
      />
      <div className="mkt-list">
        {shows === 'builtin' ? (
          <BuiltInPage />
        ) : kind ? (
          <>
            <OneKind
              kind={kind}
              things={(kind === 'themes' ? all : things).filter((thing) => thing.kind === kind)}
              work={work}
              reading={kind === 'plugins' ? reading : kind === 'workflow' && !flowsRead}
            />
            {kind === 'cards' && <CardsBeside things={things} />}
            {(kind === 'mcp' || kind === 'skills') && (
              <FoundShelf found={found} only={kind} onImportAll={() => onImport(hostId)} />
            )}
            {hasMultipleComputers && AWAY_KIND[kind] && (
              <AwayShelf key={kind} kind={AWAY_KIND[kind]} />
            )}
          </>
        ) : (
          <>
            {things.length === 0 && !reading && flowsRead && <Nothing kind={null} />}
            {KIND_ORDER.map((id) => {
              const list = things.filter((thing) => thing.kind === id)
              const waits =
                list.length === 0 && (id === 'plugins' ? reading : id === 'workflow' && !flowsRead)
              return (
                (list.length > 0 || waits) && (
                  <Shelf key={id} title={t(`market.kinds.${id}`)} note={waits ? null : list.length}>
                    <Rows things={list} work={work} reading={waits} />
                  </Shelf>
                )
              )
            })}
            <ReadTrouble />
            <FoundShelf found={found} onImportAll={() => onImport(hostId)} />
            <BuiltInShelf />
          </>
        )}
      </div>
      {work.dialogs}
    </>
  )
}

function Rows({
  things,
  work,
  reading = false,
}: {
  things: readonly HereThing[]
  work: InstalledWork
  reading?: boolean
}) {
  if (reading) return <RowBones rows={3} />
  return (
    <RowList>
      {things.map((thing) => (
        <HereRow key={thing.key} thing={thing} work={work} />
      ))}
    </RowList>
  )
}

function OneKind({
  kind,
  things,
  work,
  reading,
}: {
  kind: SortableMarketCategory
  things: readonly HereThing[]
  work: InstalledWork
  reading: boolean
}) {
  const { hostId } = useHostScope()
  if (kind === 'themes') {
    if (hostId && things.length === 0) {
      return <RemoteLooks hostId={hostId} offline={work.offline} />
    }
    return <LooksList things={things} work={work} />
  }
  if (things.length === 0 && !reading) {
    return <ReadTrouble of={kind} otherwise={<Nothing kind={kind} />} />
  }
  if (kind === 'skills') {
    return <SkillsList things={things.filter((thing) => thing.is === 'skill')} work={work} />
  }
  return (
    <>
      <ReadTrouble of={kind} />
      <Rows things={things} work={work} reading={reading && things.length === 0} />
    </>
  )
}

function RemoteLooks({ hostId, offline }: { hostId: string; offline: boolean }) {
  const { t } = useTranslation('marketplace')
  const themes = useSyncExternalStore(
    (notify) => subscribeHostThemes(hostId, notify),
    () => remoteThemesReadState(hostId),
  )
  const key = avatarPackHostKey(hostId)
  const packs = useAvatarPacksStore((s) =>
    s.loadingByHost[key]
      ? 'loading'
      : s.failedByHost[key]
        ? 'failed'
        : s.packsByHost[key]
          ? 'loaded'
          : 'unread',
  )
  if (offline) return <MarketEmpty icon={LaptopIcon} title={t('computers.why.offline')} />
  if (themes === 'failed' || packs === 'failed') {
    return (
      <MarketEmpty icon={Alert02Icon} title={t('market.failed.some')}>
        <MarketButton
          onClick={() => {
            if (themes === 'failed') void loadHostThemes(hostId, true)
            if (packs === 'failed') void useAvatarPacksStore.getState().refresh(hostId)
          }}
        >
          {t('market.failed.retry')}
        </MarketButton>
      </MarketEmpty>
    )
  }
  if (themes !== 'loaded' || packs !== 'loaded') return <RowBones rows={3} />
  return (
    <MarketEmpty icon={Store01Icon} title={t('market.installed.noLooks')}>
      <MarketButton onClick={() => openMarketplace({ tab: 'installed', subtab: 'all' })}>
        {t('market.installed.showAll')}
      </MarketButton>
    </MarketEmpty>
  )
}

/** What could not be read is said so, or it would look uninstalled. */
function ReadTrouble({
  of,
  otherwise = null,
}: {
  of?: SortableMarketCategory
  otherwise?: ReactNode
}) {
  const { t } = useTranslation('marketplace')
  const scope = useHostScope()
  const { useMarketplaceStore } = scope
  const plugins = useMarketplaceStore((s) => s.pluginsError)
  const { error: flows } = useWorkflows()
  const [error, retry] =
    plugins && (!of || of === 'plugins')
      ? [plugins, () => useMarketplaceStore.getState().loadPlugins()]
      : flows && (!of || of === 'workflow')
        ? [flows, () => retryWorkflows(scope)]
        : []
  if (!error) return otherwise
  return (
    <div className="k-alert mkt-alert" data-tone="amber" role="status">
      <Icon icon={Alert02Icon} size={16} />
      <div className="k-alert__body">
        <b>{t('market.failed.some')}</b>
        <ErrorDetailsDisclosure detail={extractMarketErrorDetail(error)} />
      </div>
      <MarketButton onClick={() => void retry?.()}>{t('market.failed.retry')}</MarketButton>
    </div>
  )
}

function Nothing({ kind }: { kind: SortableMarketCategory | null }) {
  const { t } = useTranslation('marketplace')
  const where = kind ? t(`market.kinds.${kind}`) : t('page.title')
  return (
    <MarketEmpty icon={Store01Icon} title={t('market.installed.empty')}>
      <MarketButton look="main" onClick={() => setMarketplaceTab(kind ?? 'all')}>
        {t('market.installed.browse', { kind: where })}
      </MarketButton>
    </MarketEmpty>
  )
}
