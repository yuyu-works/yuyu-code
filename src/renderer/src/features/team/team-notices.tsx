// What stands above more than one team page: changes everyone should hear about, a pause, and
// how far a browser goes.

import {
  Alert02Icon,
  InformationCircleIcon,
  SecurityCheckIcon,
  Shield01Icon,
} from '@hugeicons/core-free-icons'
import type { TeamDetailSnapshot, TeamSummary } from '@shared/teams'
import { openTeamDevices } from '@renderer/stores/view'
import { useTeamWorkspaceText } from './team-i18n'
import { Button, TeamIcon } from './team-parts'
import { personName } from './team-status-format'
import { restoreStep } from './team-ui-model'

export function TeamPeopleNotices({ detail }: { detail: TeamDetailSnapshot }) {
  const { t } = useTeamWorkspaceText(!detail.summary.company)
  const { companyRecoveryNotice: moved, summary } = detail
  return (
    <>
      {summary.company && moved && (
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

/**
 * On a page whose actions are refused while the team is paused or its server is being restored.
 * Devices & security says why, and what to do.
 */
export function TeamPausedNotice({ summary }: { summary: TeamSummary }) {
  const { t } = useTeamWorkspaceText(!summary.company)
  const step = restoreStep(summary)
  const isPaused = summary.lockState.level !== 'none' && step !== 'wait'
  if (!isPaused && !step) return null
  return (
    <div
      className="yy-team-banner mb-4"
      data-tone={isPaused ? 'bad' : 'warn'}
      role={isPaused ? 'alert' : 'status'}
    >
      <TeamIcon icon={Alert02Icon} size={16} />
      <div className="yy-team-banner__content">
        <b>
          {isPaused
            ? t('teamWorkspace.devices.lockedTitle')
            : step === 'wait'
              ? t('teamWorkspace.restore.waitTitle')
              : t('teamWorkspace.restore.title')}
        </b>
      </div>
      <Button size="sm" variant="secondary" onClick={() => openTeamDevices(summary.teamId)}>
        {t('teamWorkspace.nav.goToDevices')}
      </Button>
    </div>
  )
}

export function TeamWebNotice({ text }: { text?: string }) {
  const { t } = useTeamWorkspaceText()
  return (
    <div className="yy-team-banner mb-4">
      <TeamIcon icon={InformationCircleIcon} size={16} />
      <div className="yy-team-banner__content">
        {text ?? t('teamWorkspace.common.webShrinkBanner')}
      </div>
    </div>
  )
}
