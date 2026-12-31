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
import { openSettings } from '@renderer/stores/view'
import { companySignInProblem, ownSignInProblem } from './server-sign-in'
import { formatTeamError, useTeamText, useTeamWorkspaceText } from './team-i18n'
import { Button, TeamIcon } from './team-parts'
import { isKeptSignIn } from './team-status-format'

const ENDS_SOON_MS = 60 * 60_000

export function TeamUpdateNotice() {
  const { t } = useTeamWorkspaceText()
  const { t: ty } = useTeamText()
  return (
    <div className="yy-team-banner mb-4" data-tone="warn" role="status">
      <TeamIcon icon={InformationCircleIcon} size={16} />
      <div className="yy-team-banner__content">
        {t('teamWorkspace.errors.client_upgrade_required')}
      </div>
      <Button size="sm" variant="secondary" onClick={() => openSettings('about')}>
        {ty('teamInstances.common.checkForUpdates')}
      </Button>
    </div>
  )
}

/** An hour ahead: when the user has to sign in to a company server again. */
export function SignInEndsSoon({
  className,
  instanceId,
  server,
}: {
  className: string
  instanceId: string
  server: string
}) {
  const { t } = useTeamText()
  const now = useNow()
  const endsAt = useInstancesStore((s) => s.snapshot?.accounts[instanceId]?.sessionEndsAt)
  if (endsAt == null || endsAt - now >= ENDS_SOON_MS) return null
  return (
    <p className={`yy-team-ends-soon ${className}`}>
      {t('teamInstances.home.endsSoon', { server, time: clockTime(endsAt) })}
      <button
        type="button"
        className="yy-team-inline-link"
        onClick={() => void signInInstance(instanceId)}
      >
        {t('teamInstances.home.signInNow')}
      </button>
    </p>
  )
}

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

  if (summary.updateRequired) return <TeamUpdateNotice />

  // Why nothing of the team came has a notice of its own.
  if (connection === 'online' || summary.missingInRestore) {
    return <SignInEndsSoon className="mb-4" instanceId={instanceId} server={server} />
  }

  const signedOut = connection === 'signed-out'
  const signInAgain = () => {
    // A pending recovery may see a 401 before the account store has noticed the expiry.
    if (summary.pendingRecovery && official && signedOut && ownStatus?.state === 'signed-in') {
      openSettings('account')
    } else if (official) {
      void signIn()
    } else {
      void signInInstance(instanceId)
    }
  }
  // Its server can be reached, and signing in again in the browser may be all it takes.
  const unconfirmed = connection === 'offline' && session?.failure === 'sign-in-unconfirmed'
  // So it may where the server only turns every renewal down.
  const canSignInAgain =
    unconfirmed ||
    (connection === 'offline' && session?.failure === 'service' && isKeptSignIn(session))
  const problem =
    !signedOut && !unconfirmed
      ? null
      : official
        ? ownSignInProblem(ty, ts, ownStatus)
        : companySignInProblem(ty, { name: server, origin: instanceOrigin }, session, clientVersion)
  const body = ((): string | null => {
    if (summary.deviceNotAllowed) return formatTeamError(t, 'device_not_allowed')
    if (connection === 'partial') return showsSaved ? t('teamWorkspace.common.partlyRead') : null
    if (waiting && !unconfirmed) {
      return signedOut
        ? t('teamWorkspace.common.signedOutWaiting')
        : t('teamWorkspace.common.awayWaiting', { server })
    }
    if (syncedAt === null || !showsSaved) {
      return signedOut || unconfirmed ? null : t('teamWorkspace.common.away', { server })
    }
    const today = daysBefore(syncedAt, now) === 0
    const time = today ? clockTime(syncedAt) : monthDayTime(syncedAt)
    if (signedOut) {
      return today
        ? t('teamWorkspace.common.signedOutSavedAt', { time })
        : t('teamWorkspace.common.signedOutSavedOn', { time })
    }
    if (unconfirmed) {
      return today
        ? t('teamWorkspace.common.savedAt', { time })
        : t('teamWorkspace.common.savedOn', { time })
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
        {(signedOut || unconfirmed) && (
          <b>{problem?.title ?? ty('teamInstances.home.expiredTitle', { server })}</b>
        )}
        {problem && <span>{problem.body}</span>}
        {body && <span>{body}</span>}
        {signedOut && isWeb && !official && (
          <span>{ty('teamInstances.addServer.webSignInNote', { server })}</span>
        )}
        {signingIn && <span>{ty('teamInstances.account.signingIn')}</span>}
      </div>
      {signingIn ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void (official ? cancelSignIn() : cancelInstanceSignIn(instanceId))}
        >
          {ty('teamInstances.account.cancelSignIn')}
        </Button>
      ) : (
        <div className="yy-team-buttons">
          {!signedOut && (
            <Button
              size="sm"
              variant="secondary"
              disabled={syncing}
              icon={<TeamIcon icon={RefreshIcon} size={14} />}
              onClick={() => void syncSingleTeam(instanceId, teamId)}
            >
              {t('teamWorkspace.common.retry')}
            </Button>
          )}
          {(signedOut || canSignInAgain) && (official || !isWeb) && (
            <Button size="sm" variant="secondary" onClick={problem?.fix?.run ?? signInAgain}>
              {problem?.fix?.text ??
                ty(signedOut ? 'teamInstances.common.signIn' : 'teamInstances.common.signInAgain')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
