// Changes of owner and devices that everyone in a team should hear about.

import { SecurityCheckIcon, Shield01Icon } from '@hugeicons/core-free-icons'
import type { TeamDetailSnapshot } from '@shared/teams'
import { useTeamWorkspaceText } from './team-i18n'
import { TeamIcon } from './team-parts'
import { personName } from './team-status-format'

export function TeamPeopleNotices({ detail }: { detail: TeamDetailSnapshot }) {
  const { t } = useTeamWorkspaceText()
  const { companyRecoveryNotice: moved, summary } = detail
  return (
    <>
      {moved && (
        <div className="yy-team-banner mb-4" data-tone="warn" role="alert">
          <TeamIcon icon={Shield01Icon} size={16} />
          <div className="yy-team-banner__content">
            <b>{t('teamWorkspace.members.companyRecoveryNoticeTitle')}</b>
            <span>
              {t('teamWorkspace.members.companyRecoveryNoticeBody', {
                from: moved.fromOwnerName ?? t('teamWorkspace.common.personAccount'),
                to: moved.toOwnerName ?? t('teamWorkspace.common.personAccount'),
              })}
            </span>
          </div>
        </div>
      )}
      {summary.deviceResetNotices.map((notice) => (
        <div key={notice.accountId} className="yy-team-banner mb-4" data-tone="warn" role="status">
          <TeamIcon icon={SecurityCheckIcon} size={16} />
          <div className="yy-team-banner__content">
            <b>
              {t('teamWorkspace.members.deviceResetNoticeTitle', {
                name: personName(t, detail, notice.accountId, notice.displayName),
              })}
            </b>
            <span>{t('teamWorkspace.members.deviceResetNoticeBody')}</span>
          </div>
        </div>
      ))}
    </>
  )
}
