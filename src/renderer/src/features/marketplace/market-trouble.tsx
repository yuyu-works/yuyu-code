// The one line that says a part of the Marketplace could not be read. Whatever failed, it is a
// single bar with one way to try again, so trouble never pushes the page away.

import { useState } from 'react'
import { Alert02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { combineMarketErrorDetails } from '@shared/marketplace-discover'
import { ErrorDetailsDisclosure } from './catalog-failure'
import { collectSkillErrors } from './discover-model'
import { PACKS_SCOPE, RECENT_SCOPE } from './kind-model'
import { useHostScope } from '@renderer/stores/host-scope'
import { communityScopeKey, type CommunityScope } from '@renderer/stores/marketplace'
import type { DiscoverKind, DiscoverSources } from './discover-model'
import { MarketButton } from './market-ui'
import { retryWorkflows } from './workflow-actions'

interface Failure {
  label: string
  error: string
  retry: () => Promise<unknown> | void
}

export function MarketTrouble({
  kind,
  home = false,
  registry = null,
  community,
  src,
}: {
  kind: DiscoverKind
  /** On Discover, which lists little of each kind, only what empties it is worth a line. */
  home?: boolean
  /** What the MCP Registry was asked for, on the page of a search. */
  registry?: string | null
  community: CommunityScope
  src: DiscoverSources
}) {
  const { t, i18n } = useTranslation('marketplace')
  const scope = useHostScope()
  const { useMarketplaceStore } = scope
  const [busy, setBusy] = useState(false)
  const store = useMarketplaceStore.getState

  const failures: Failure[] = []
  const scopes = [community]
  if (home) scopes.push(RECENT_SCOPE, { kind: 'theme' })
  if (home || (kind === 'themes' && !community.q)) scopes.push(PACKS_SCOPE)
  if (!src.catalogOff) {
    for (const part of scopes) {
      const error = src.communityPages[communityScopeKey(part)]?.error
      if (error)
        failures.push({
          label: t('page.title'),
          error,
          retry: () => store().loadCommunity(part, true),
        })
    }
  }
  const down = failures.length > 0
  if (kind === 'all' || kind === 'skills') {
    for (const { repoId, error } of collectSkillErrors(src)) {
      failures.push({
        label: repoId ?? t('page.tabs.skills'),
        error,
        retry: () =>
          repoId ? store().loadSkillRepository(repoId, true) : store().loadSkills(true),
      })
    }
  }
  const catalogError = src.catalogError ?? src.catalog?.error
  if ((kind === 'all' || kind === 'mcp') && catalogError) {
    failures.push({
      label: t('notes.sourceMcpCatalog'),
      error: catalogError,
      retry: () => store().loadCatalog(true),
    })
  }
  if ((kind === 'all' || kind === 'workflow') && src.workflowsError) {
    failures.push({
      label: t('market.kinds.workflow'),
      error: src.workflowsError,
      retry: () => retryWorkflows(scope),
    })
  }
  const search = registry !== null && src.search?.query === registry ? src.search : null
  const searchError = search?.error ?? search?.result?.error ?? null
  if (registry !== null && searchError) {
    failures.push({
      label: t('notes.sourceMcpCatalog'),
      error: searchError,
      retry: () => store().find(registry),
    })
  }

  const [first] = failures
  if (!first) return null
  const retry = () => {
    setBusy(true)
    void Promise.allSettled(failures.map((failure) => failure.retry())).finally(() =>
      setBusy(false),
    )
  }
  return (
    <div className="k-alert mkt-alert" data-tone="amber" role="status">
      <Icon icon={Alert02Icon} size={16} />
      <div className="k-alert__body">
        <b>{t(down ? 'market.failed.title' : 'market.failed.some')}</b>
        <small>{t('market.failed.line')}</small>
        <ErrorDetailsDisclosure detail={combineMarketErrorDetails(failures, i18n.language)} />
      </div>
      <MarketButton busy={busy} onClick={retry}>
        {t('market.failed.retry')}
      </MarketButton>
    </div>
  )
}
