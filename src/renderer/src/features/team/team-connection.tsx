// Says why a team shows what was saved, since when, and what to do about it.

import { useTranslation } from 'react-i18next'
import {
  InformationCircleIcon,
  Login01Icon,
  RefreshIcon,
  WifiOff01Icon,
} from '@hugeicons/core-free-icons'
import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import type { TeamSummary } from '@shared/teams'
import { clockTime, daysBefore, monthDayTime } from '@renderer/lib/format'
import { isWeb } from '@renderer/lib/platform'
import { useNow } from '@renderer/lib/use-now'
import { cancelSignIn, signIn, useAccountStore } from '@renderer/stores/account'
import { cancelInstanceSignIn, signInInstance, useInstancesStore } from '@renderer/stores/instances'
import { syncSingleTeam, useTeamsStore } from '@renderer/stores/teams'
import { companySignInProblem, ownSignInProblem } from './server-sign-in'
import { useTeamText, useTeamWorkspaceText } from './team-i18n'
import { Button, TeamIcon } from './team-parts'

/**
 * `waiting`: this computer has asked to be let in. `showsSaved`: whether the page under the notice
 * shows any of what was saved.
 */
export function TeamConnectionNotice({
  summary,
  waiting = false,
  showsSaved = true,
}: {
  summary: TeamSummary
  waiting?: boolean
  showsSaved?: boolean
}) {
  const { t } = useTeamWorkspaceText()
  const { t: ty } = useTeamText()
  const { t: ts } = useTranslation('settings')
  const now = useNow()
  const { connection, instanceId, instanceName: server, instanceOrigin, syncedAt, teamId } = summary
  const official = instanceId === OFFICIAL_INSTANCE_ID
  const syncing = useTeamsStore((s) => s.syncing)
  const ownStatus = useAccountStore((s) => s.status)
  const session = useInstancesStore((s) => s.snapshot?.accounts[instanceId])
  const clientVersion = useInstancesStore((s) => s.snapshot?.clientVersion ?? '')
  const signingIn = (official ? ownStatus : session)?.state === 'signing-in'

  if (connection === 'online') return null

  const signedOut = connection === 'signed-out'
  const problem = !signedOut
    ? null
    : official
      ? ownSignInProblem(ty, ts, ownStatus)
      : companySignInProblem(
          ty,
          { id: instanceId, name: server, origin: instanceOrigin },
          session,
          clientVersion,
        )
  const body = ((): string | null => {
    if (connection === 'partial') return showsSaved ? t('teamWorkspace.common.partlyRead') : null
    if (waiting) {
      return signedOut
        ? t('teamWorkspace.common.signedOutWaiting')
        : t('teamWorkspace.common.awayWaiting', { server })
    }
    if (syncedAt === null || !showsSaved) {
      return signedOut ? null : t('teamWorkspace.common.away', { server })
    }
    const today = daysBefore(syncedAt, now) === 0
    const time = today ? clockTime(syncedAt) : monthDayTime(syncedAt)
    if (signedOut) {
      return today
        ? t('teamWorkspace.common.signedOutSavedAt', { time })
        : t('teamWorkspace.common.signedOutSavedOn', { time })
    }
    return today
      ? t('teamWorkspace.common.awaySavedAt', { server, time })
      : t('teamWorkspace.common.awaySavedOn', { server, time })
  })()

  return (
    <div
      className="yy-team-banner mb-4"
      data-tone={connection === 'partial' ? undefined : 'warn'}
      role="status"
    >
      <TeamIcon
        icon={
          signedOut ? Login01Icon : connection === 'offline' ? WifiOff01Icon : InformationCircleIcon
        }
        size={16}
      />
      <div className="yy-team-banner__content">
        {signedOut && <b>{problem?.title ?? ty('teamInstances.home.expiredTitle', { server })}</b>}
        {problem && <span>{problem.body}</span>}
        {body && <span>{body}</span>}
        {signedOut && isWeb && !official && (
          <span>{ty('teamInstances.addServer.webSignInNote', { server })}</span>
        )}
        {signedOut && signingIn && <span>{ty('teamInstances.account.signingIn')}</span>}
      </div>
      {!signedOut ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={syncing}
          icon={<TeamIcon icon={RefreshIcon} size={14} />}
          onClick={() => void syncSingleTeam(instanceId, teamId)}
        >
          {t('teamWorkspace.common.retry')}
        </Button>
      ) : signingIn ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void (official ? cancelSignIn() : cancelInstanceSignIn(instanceId))}
        >
          {ty('teamInstances.account.cancelSignIn')}
        </Button>
      ) : (
        (official || !isWeb) && (
          <Button
            size="sm"
            variant="secondary"
            onClick={
              problem?.fix?.run ?? (() => void (official ? signIn() : signInInstance(instanceId)))
            }
          >
            {problem?.fix?.text ?? ty('teamInstances.common.signIn')}
          </Button>
        )
      )}
    </div>
  )
}
