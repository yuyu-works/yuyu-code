// Inline notice when the official marketplace is unavailable on an internal-only company server (Section 10).

import { Store01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useTeamText } from './team-i18n'
import { TeamCard, TeamIcon, TeamPageLayout } from './team-parts'

export default function MarketBlockedPage() {
  const { t } = useTeamText()
  const { t: tm } = useTranslation('marketplace')
  return (
    <TeamPageLayout glyph={Store01Icon} title={tm('page.title')}>
      <TeamCard>
        <div className="yy-team-status-hero">
          <div className="yy-team-status-hero__head">
            <TeamIcon icon={Store01Icon} size={18} />
            <h1>{tm('page.title')}</h1>
          </div>
          <p className="yy-team-status-hero__body">{t('teamInstances.home.marketBlocked')}</p>
        </div>
      </TeamCard>
    </TeamPageLayout>
  )
}
