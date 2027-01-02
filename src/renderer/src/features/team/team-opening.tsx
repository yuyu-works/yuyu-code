// A chosen team of which nothing was read yet: its name, and how reading it goes.

import { RefreshIcon, UserGroupIcon } from '@hugeicons/core-free-icons'
import { readChosenTeam, useTeamsStore } from '@renderer/stores/teams'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import {
  Button,
  TeamCard,
  TeamCardSkeleton,
  TeamIcon,
  TeamPageLayout,
  TeamQuiet,
} from './team-parts'

export default function TeamOpening() {
  const { t } = useTeamWorkspaceText()
  const opening = useTeamsStore((s) => s.opening)
  if (!opening) return null
  const { name, failure } = opening
  // `service` also stands for a read that failed without a reason.
  const reason =
    failure && failure.code !== 'service'
      ? formatTeamError(t, failure)
      : t('teamWorkspace.common.notRead')
  return (
    <TeamPageLayout
      glyph={UserGroupIcon}
      title={name}
      state={failure ? undefined : t('teamWorkspace.common.loadingTeam')}
    >
      {failure ? (
        <TeamCard>
          <div role="alert">
            <TeamQuiet text={reason}>
              <Button
                size="sm"
                variant="secondary"
                icon={<TeamIcon icon={RefreshIcon} size={14} />}
                onClick={() => void readChosenTeam(opening)}
              >
                {t('teamWorkspace.common.retry')}
              </Button>
            </TeamQuiet>
          </div>
        </TeamCard>
      ) : (
        <TeamCardSkeleton rows={4} />
      )}
    </TeamPageLayout>
  )
}
