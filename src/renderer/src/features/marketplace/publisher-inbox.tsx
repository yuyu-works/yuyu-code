// Feedback on the publisher's works, with unanswered issues first.

import { Message01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
import type { MarketListingRef } from '@shared/market-people'
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
import type { MarketListingRef, MarketTipReceived, MarketTipsReceived } from '@shared/market-people'
import { Icon } from '@renderer/components/affect/app-shell'
import { toast } from '@renderer/components/ui/toast'
import { SettingSwitch } from '@renderer/features/settings/controls'
import { sessionLinkProps } from '@renderer/features/session/open-link'
import { errorMessage } from '@renderer/lib/host'
import { currentLocale } from '@renderer/lib/i18n'
import { useAccountStore } from '@renderer/stores/account'
import { useHostScope } from '@renderer/stores/host-scope'
=======
import type { MarketListingRef, MarketTipReceived, MarketTipsReceived } from '@shared/market-people'
import { DropdownMenuSeparator } from '@renderer/components/ui/dropdown-menu'
import { Icon } from '@renderer/components/affect/app-shell'
import { toast } from '@renderer/components/ui/toast'
import { SettingSwitch } from '@renderer/features/settings/controls'
import { sessionLinkProps } from '@renderer/features/session/open-link'
import { errorMessage } from '@renderer/lib/host'
import { currentLocale } from '@renderer/lib/i18n'
import { useAccountStore } from '@renderer/stores/account'
import { useHostScope } from '@renderer/stores/host-scope'
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
import { IssueRow } from './feedback-parts'
import { filterIssues, isOpenIssue, useIssueFilters } from './feedback-words'
import { IssueBones } from './feedback-tab'
import { ItemUnread } from './item-frame'
import { useListMemory } from './list-memory'
import { FilterBar, MarketChoice, MarketEmpty, MarketPick } from './market-ui'
import { glideMarketRows } from './market-rows'
import { usePeople } from './people-data'
import { usePublishView } from './publish-view'
import { useWorkName } from './use-work'

/** Every word about every work, the unanswered first. */
export function MyFeedback() {
  const { t } = useTranslation('marketplace')
  const { data, absent, error, pending, reload } = usePeople({ do: 'my-issues' })
  const of = usePublishView((s) => s.of)
  const [filter, setFilter] = useListMemory<string | null>('publish.issues', null)
  const all = data?.items ?? []
  const issues = all
    .filter((issue) => !of || issue.listing.id === of)
    .sort(
      (a, b) =>
        Number(b.state === 'new') - Number(a.state === 'new') ||
        Number(isOpenIssue(b)) - Number(isOpenIssue(a)) ||
        b.hits - a.hits,
    )
  const filters = useIssueFilters(issues)
  if (pending) return <IssueBones />
  if (error && !data) {
    return <ItemUnread title={t('market.feedback.unread')} error={error} retry={reload} />
  }
  if (absent || (all.length === 0 && !of)) {
    return (
      <MarketEmpty
        small
        icon={Message01Icon}
        title={t('market.feedback.none')}
        line={t('market.feedback.noneOwn')}
      />
    )
  }
  const shown = filterIssues(issues, filter)
  return (
    <>
      <FilterBar
        label={t('market.item.tabFeedback')}
        filters={filters}
        value={filter}
        onChange={setFilter}
        end={<WorkPick works={all.map((issue) => issue.listing)} />}
      />
      <div ref={glideMarketRows} className="mkt-have">
        {shown.map((issue) => (
          <IssueRow key={issue.id} issue={issue} mine />
        ))}
        {shown.length === 0 && <p className="mkt-empty">{t('market.feedback.noneHere')}</p>}
      </div>
    </>
  )
}

/** Shows one work's alone. */
function WorkPick({ works }: { works: readonly MarketListingRef[] }) {
  const { t } = useTranslation('marketplace')
  const workName = useWorkName()
  const of = usePublishView((s) => s.of)
  const each = [...new Map(works.map((work) => [work.id, work])).values()]
  const chosen = each.find((work) => work.id === of)
  const show = (id: string | null) => usePublishView.setState({ of: id })
  return (
    <MarketPick
      label={chosen ? workName(chosen) : t('market.feedback.allWorks')}
      menuLabel={t('market.feedback.allWorks')}
    >
      {(close) => (
        <>
          <MarketChoice
            on={of === null}
            label={t('market.feedback.allWorks')}
            onSelect={() => {
              close()
              show(null)
            }}
          />
          <DropdownMenuSeparator />
          {each.map((work) => (
            <MarketChoice
              key={work.id}
              on={of === work.id}
              label={workName(work)}
              onSelect={() => {
                close()
                show(work.id)
              }}
            />
          ))}
        </>
      )}
    </MarketPick>
  )
}
