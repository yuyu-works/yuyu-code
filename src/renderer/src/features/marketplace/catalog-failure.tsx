// Marketplace unreachable / read-failure states: shared folded Details disclosure (using the app's
// Collapsible primitive) and full-page unreachable empty states with Retry.

import { useState } from 'react'
import { ArrowDown01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { EmptyState, Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@renderer/components/ui/collapsible'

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
