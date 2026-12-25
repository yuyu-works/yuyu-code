// What a search with nothing to show says: that nothing matches, or that a place it asks did not
// answer, which leaves open whether something does.

import { useState } from 'react'
import { RefreshIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { EmptyState, Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { combineMarketErrorDetails } from '@shared/marketplace-discover'
import { useHostScope } from '@renderer/stores/host-scope'
import type { SearchBuckets } from './discover-model'
import { ErrorDetailsDisclosure } from './catalog-failure'

function useClearSearch(): () => void {
  const { useMarketplaceStore } = useHostScope()
  return () => useMarketplaceStore.setState({ query: '' })
}

export function SearchNothing({ title, text }: { title: string; text: string }) {
  const { t } = useTranslation('marketplace')
  const clear = useClearSearch()
  return (
    <EmptyState
      title={title}
      text={text}
      action={
        <Button size="sm" variant="secondary" onClick={clear}>
          {t('search.clear')}
        </Button>
      }
    />
  )
}

export function SearchFailed({ query, buckets }: { query: string; buckets: SearchBuckets }) {
  const { t, i18n } = useTranslation('marketplace')
  const { t: tc } = useTranslation('common')
  const { useMarketplaceStore } = useHostScope()
  const clear = useClearSearch()
  const [busy, setBusy] = useState(false)
  const search = useMarketplaceStore((s) => s.search)
  const registryError = search?.error ?? search?.result?.error ?? null

  const retry = async () => {
    const store = useMarketplaceStore.getState()
    setBusy(true)
    try {
      await Promise.all([
        buckets.registry === 'failed' && search ? store.find(search.query) : null,
        buckets.communityError !== null && buckets.communityScope
          ? store.loadCommunity(buckets.communityScope, true)
          : null,
      ])
    } finally {
      setBusy(false)
    }
  }

  const detail = combineMarketErrorDetails(
    [
      { label: t('page.title'), error: buckets.communityError },
      {
        label: t('notes.sourceMcpCatalog'),
        error: buckets.registry === 'failed' ? registryError : null,
      },
    ],
    i18n.language,
  )
  return (
    <EmptyState
      title={t('search.failedTitle')}
      text={t('search.failedTextBrief', { query })}
      action={
        <div className="k-mkt-failed-actions">
          <div className="mk4-search-acts">
            <Button
              size="sm"
              variant="secondary"
              loading={busy}
              icon={<Icon icon={RefreshIcon} size={14} />}
              onClick={() => void retry()}
            >
              {tc('actions.retry')}
            </Button>
            <Button size="sm" variant="ghost" onClick={clear}>
              {t('search.clear')}
            </Button>
          </div>
          <ErrorDetailsDisclosure detail={detail} />
        </div>
      }
    />
  )
}
