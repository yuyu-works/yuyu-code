// Marketplace unreachable / read-failure states: shared folded Details disclosure (using the app's
// Collapsible primitive) and full-page unreachable empty states with Retry.

import { useState } from 'react'
import { ArrowDown01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { combineMarketErrorDetails, extractMarketErrorDetail } from '@shared/marketplace-discover'
import { EmptyState, Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@renderer/components/ui/collapsible'
import { useMarketplaceCatalogOffHere } from '@renderer/features/settings/use-cloud-off-here'
import { useHostScope } from '@renderer/stores/host-scope'
import { communityScopeKey } from '@renderer/stores/marketplace'
import type {
  DiscoverSources,
  McpPageModel,
  SimpleKindPageModel,
  SkillsPageModel,
} from './discover-model'
import { retryWorkflows } from './workflow-actions'

/** Technical error details tucked behind the shared Collapsible disclosure. */
export function ErrorDetailsDisclosure({ detail }: { detail: string | null | undefined }) {
  const { t } = useTranslation('marketplace')
  if (!detail) return null
  return (
    <Collapsible className="k-mkt-details">
      <CollapsibleTrigger className="mx-moreopts__toggle k-mkt-details__toggle focus-ring">
        <Icon icon={ArrowDown01Icon} size={13} />
        <span>{t('notes.details')}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="k-mkt-details__body">
        <pre className="k-mkt-details__code" data-selectable="">
          {detail}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Full-page unreachable state with Retry and folded technical Details. */
export function CatalogFailedState({
  title,
  text,
  detail,
  onRetry,
}: {
  title: string
  text: string
  detail?: string | null
  onRetry: () => Promise<void>
}) {
  const { t } = useTranslation('common')
  const [busy, setBusy] = useState(false)
  return (
    <div className="ui-as-rise ui-as-int-empty">
      <EmptyState
        title={title}
        text={text}
        action={
          <div className="k-mkt-failed-actions">
            <Button
              size="sm"
              variant="secondary"
              loading={busy}
              icon={<Icon icon={RefreshIcon} size={14} />}
              onClick={() => {
                setBusy(true)
                void onRetry().finally(() => setBusy(false))
              }}
            >
              {t('actions.retry')}
            </Button>
            <ErrorDetailsDisclosure detail={detail} />
          </div>
        }
      />
    </div>
  )
}

/** Unreachable state for the MCP servers kind page. */
export function McpCatalogFailed({ model }: { model: McpPageModel }) {
  const { t, i18n } = useTranslation('marketplace')
  const { useMarketplaceStore } = useHostScope()
  const catalogOff = useMarketplaceCatalogOffHere()
  return (
    <CatalogFailedState
      title={model.catalogError ? t('catalog.failedTitle') : t('notes.communityBrief')}
      text={t('catalog.failedText')}
      detail={combineMarketErrorDetails(
        [
          { label: t('notes.sourceMcpCatalog'), error: model.catalogError },
          { label: t('page.title'), error: model.communityError },
        ],
        i18n.language,
      )}
      onRetry={async () => {
        const store = useMarketplaceStore.getState()
        const tasks: Promise<unknown>[] = []
        if (model.catalogError) tasks.push(store.loadCatalog(true))
        if (!catalogOff && model.communityError) {
          tasks.push(store.loadCommunity(model.communityScope, true))
        }
        if (tasks.length === 0) {
          tasks.push(store.loadCatalog(true))
          if (!catalogOff) tasks.push(store.loadCommunity(model.communityScope, true))
        }
        await Promise.all(tasks)
      }}
    />
  )
}

/** Unreachable state for the Plugins kind page. */
export function PluginsCatalogFailed({ model }: { model: SimpleKindPageModel }) {
  const { t } = useTranslation('marketplace')
  const { useMarketplaceStore } = useHostScope()
  return (
    <CatalogFailedState
      title={t('notes.communityBrief')}
      text={t('catalog.failedText')}
      detail={extractMarketErrorDetail(model.error)}
      onRetry={() => useMarketplaceStore.getState().loadCommunity(model.communityScope, true)}
    />
  )
}

/** Unreachable state for the Workflows kind page. */
export function WorkflowsCatalogFailed({
  model,
  src,
}: {
  model: SimpleKindPageModel
  src: DiscoverSources
}) {
  const { t, i18n } = useTranslation('marketplace')
  const scope = useHostScope()
  const communityError = src.communityPages[communityScopeKey(model.communityScope)]?.error
  return (
    <CatalogFailedState
      title={
        src.workflowsError && !communityError
          ? t('workflow.readFailedTitle')
          : t('notes.communityBrief')
      }
      text={t('catalog.failedText')}
      detail={combineMarketErrorDetails(
        [
          { label: t('page.title'), error: communityError },
          { label: t('page.tabs.workflow'), error: src.workflowsError },
        ],
        i18n.language,
      )}
      onRetry={async () => {
        const tasks: Promise<unknown>[] = []
        if (!src.catalogOff && communityError) {
          tasks.push(scope.useMarketplaceStore.getState().loadCommunity(model.communityScope, true))
        }
        if (src.workflowsError) {
          tasks.push(retryWorkflows(scope))
        }
        if (tasks.length === 0) {
          if (!src.catalogOff) {
            tasks.push(
              scope.useMarketplaceStore.getState().loadCommunity(model.communityScope, true),
            )
          }
          tasks.push(retryWorkflows(scope))
        }
        await Promise.all(tasks)
      }}
    />
  )
}

/** Unreachable state for the Skills kind page. */
export function SkillsCatalogFailed({ model }: { model: SkillsPageModel }) {
  const { t, i18n } = useTranslation('marketplace')
  const { useMarketplaceStore } = useHostScope()
  const catalogOff = useMarketplaceCatalogOffHere()
  return (
    <CatalogFailedState
      title={
        model.skillsErrors.length > 0 ? t('notes.skillsFailedTitle') : t('notes.communityBrief')
      }
      text={t('catalog.failedText')}
      detail={combineMarketErrorDetails(
        [
          ...model.skillsErrors.map((entry) => ({
            label: entry.repoId ?? t('page.tabs.skills'),
            error: entry.error,
          })),
          { label: t('page.title'), error: model.communityError },
        ],
        i18n.language,
      )}
      onRetry={async () => {
        const store = useMarketplaceStore.getState()
        const tasks: Promise<unknown>[] = []
        const hasTopError = model.skillsErrors.some((entry) => entry.repoId === null)
        const failedRepos = [
          ...new Set(
            model.skillsErrors
              .map((entry) => entry.repoId)
              .filter((id): id is string => id !== null),
          ),
        ]
        if (hasTopError) {
          tasks.push(store.loadSkills(true))
        } else {
          for (const repoId of failedRepos) {
            tasks.push(store.loadSkillRepository(repoId, true))
          }
        }
        if (!catalogOff && model.communityError) {
          tasks.push(store.loadCommunity(model.communityScope, true))
        }
        if (tasks.length === 0) {
          tasks.push(store.loadSkills(true))
          if (!catalogOff) tasks.push(store.loadCommunity(model.communityScope, true))
        }
        await Promise.all(tasks)
      }}
    />
  )
}
