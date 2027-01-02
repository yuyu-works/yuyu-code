import { Alert02Icon } from '@hugeicons/core-free-icons'
import { useTeamWorkspaceText } from './team-i18n'
import { Button, TeamIcon } from './team-parts'
import type { useTeamDraft } from './use-team-draft'

export function TeamDraftNotice({ draft }: { draft: ReturnType<typeof useTeamDraft> }) {
  const { t } = useTeamWorkspaceText()
  const { issue } = draft
  if (!issue) return null
  return (
    <div className="yy-team-banner mb-4" data-tone="warn" role="alert">
      <TeamIcon icon={Alert02Icon} size={16} />
      <div className="yy-team-banner__content">
        {typeof issue === 'string' ? (
          t(`teamWorkspace.draft.${issue}`)
        ) : (
          <>
            <b>{t('teamWorkspace.draft.conflict')}</b>
            <details>
              <summary>{t('teamWorkspace.draft.compare')}</summary>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap">
                {[issue.name, issue.description, issue.kind, issue.summary, issue.body]
                  .filter(Boolean)
                  .join('\n')}
              </pre>
            </details>
            <div className="yy-team-buttons">
              <Button size="sm" variant="secondary" onClick={() => draft.resolve(issue, false)}>
                {t('teamWorkspace.draft.load')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => draft.resolve(issue, true)}>
                {t('teamWorkspace.draft.keep')}
              </Button>
            </div>
          </>
        )}
      </div>
      {issue === 'failed' && (
        <Button size="sm" variant="secondary" onClick={draft.retry}>
          {t('teamWorkspace.draft.retry')}
        </Button>
      )}
    </div>
  )
}
