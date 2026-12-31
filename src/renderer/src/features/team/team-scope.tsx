import type { ReactNode, SyntheticEvent } from 'react'
import { Button } from '@renderer/components/affect/button'
import { useTeamsStore } from '@renderer/stores/teams'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { openTeam } from './team-landing'

/** Keep the old page and its dialogs out of the new team, even during a deferred render. */
export function TeamScope({ teamId, children }: { teamId: string; children: ReactNode }) {
  const { t } = useTeamWorkspaceText()
  const opening = useTeamsStore((s) => s.opening)
  const epoch = useTeamsStore((s) => s.switchEpoch)
  const active = useTeamsStore((s) => s.snapshot?.activeTeamId)
  if (opening) {
    const team = opening.name
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        {opening.failed ? (
          <>
            <p role="alert">{t('teamWorkspace.common.teamReadFailed', { team })}</p>
            {opening.rateLimitMs !== undefined && (
              <p>
                {formatTeamError(t, { code: 'rate_limited', retryAfterMs: opening.rateLimitMs })}
              </p>
            )}
            <Button onClick={() => void openTeam(opening.teamId)}>
              {t('teamWorkspace.common.retry')}
            </Button>
          </>
        ) : (
          <p role="status">{t('teamWorkspace.common.loadingTeam', { team })}</p>
        )}
      </div>
    )
  }
  if (active !== teamId) return null

  const check = (event: SyntheticEvent) => {
    const now = useTeamsStore.getState()
    if (now.opening || now.switchEpoch !== epoch || now.snapshot?.activeTeamId !== teamId) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  return (
    <div
      key={epoch}
      className="contents"
      onClickCapture={check}
      onSubmitCapture={check}
      onKeyDownCapture={check}
    >
      {children}
    </div>
  )
}
