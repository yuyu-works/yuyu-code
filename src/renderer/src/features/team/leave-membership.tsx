import { useState } from 'react'
import type {
  LeaveMembershipResult,
  MembershipScope,
  TeamDetailSnapshot,
  TeamProjectSummary,
} from '@shared/teams'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import { toast } from '@renderer/components/ui/toast'
import { openNewSession, openTeamMembers } from '@renderer/stores/view'
import { RemoveQuestion } from './tasks/remove-question'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { Button } from './team-parts'

type Answer = LeaveMembershipResult

async function askToLeave(
  scope: MembershipScope,
  confirmedEmptyProjects: string[] | null,
): Promise<Answer> {
  const leave = window.kettu?.teams?.leave
  if (!leave) return { ok: false, code: 'desktop_only' }
  try {
    return await leave({ ...scope, confirmedEmptyProjects })
  } catch {
    return { ok: false, code: 'service' }
  }
}

/** On the signed-in member's own row. The team owner may still leave a project. */
export function LeaveMembership({
  detail,
  project,
  disabled,
}: {
  detail: TeamDetailSnapshot
  project?: TeamProjectSummary
  disabled: boolean
}) {
  const { t } = useTeamWorkspaceText()
  const [checking, setChecking] = useState(false)
  const [asked, setAsked] = useState<{ scope: MembershipScope; answer: Answer } | null>(null)
  const { teamId, instanceId, myAccountId, restoreReplayMode } = detail.summary
  const projectId = project?.projectId ?? null
  const name = project ? (project.name ?? project.code) : detail.summary.name
  const action = t(project ? 'teamWorkspace.leave.project' : 'teamWorkspace.leave.team')
  const close = () => setAsked(null)

  const check = async () => {
    setChecking(true)
    const scope = { instanceId, myAccountId, teamId, projectId }
    const answer: Answer = restoreReplayMode
      ? { ok: false, code: 'restore_replay_mode' }
      : await askToLeave(scope, null)
    setAsked({ scope, answer })
    setChecking(false)
  }

  const confirm = async (): Promise<boolean> => {
    if (!asked?.answer.ok) return false
    const answer = await askToLeave(
      asked.scope,
      asked.answer.data.map(({ id }) => id),
    )
    if (!answer.ok) {
      setAsked({ scope: asked.scope, answer })
      return false
    }
    close()
    if (answer.cleanupPending) {
      toast(t('teamWorkspace.leave.cleanupPending'), undefined, { tone: 'warning' })
    }
    if (project) openTeamMembers(teamId)
    else openNewSession(null, null)
    return true
  }

  const reason = (failure: Extract<Answer, { ok: false }>) => {
    switch (failure.code) {
      case 'team_owner':
        return t('teamWorkspace.leave.owner')
      case 'last_member':
        return t('teamWorkspace.leave.alone')
      case 'last_lead': {
        const names = detail.projects
          .filter((p) => failure.projectIds?.includes(p.projectId))
          .map((p) => p.name ?? p.code)
        return [t('teamWorkspace.leave.lead'), ...names].join('\n')
      }
      case 'project_changed':
        return t('teamWorkspace.leave.changed')
      default:
        return formatTeamError(t, failure.code)
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled || checking}
        loading={checking}
        onClick={() => void check()}
      >
        {action}
      </Button>
      {asked && (
        <AlertDialog open onOpenChange={(open) => !open && close()}>
          <AlertDialogContent size="form" className="yy-team-remove-box wrap-anywhere">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t(project ? 'teamWorkspace.leave.projectTitle' : 'teamWorkspace.leave.teamTitle', {
                  name,
                })}
              </AlertDialogTitle>
            </AlertDialogHeader>
            {asked.answer.ok ? (
              <>
                <AlertDialogDescription>
                  {t(project ? 'teamWorkspace.leave.projectBody' : 'teamWorkspace.leave.teamBody')}
                </AlertDialogDescription>
                {asked.answer.data.length > 0 && (
                  <div className="text-small text-warning">
                    <p>{t('teamWorkspace.leave.empty')}</p>
                    <ul className="list-inside list-disc">
                      {asked.answer.data.map(({ id, code }) => (
                        <li key={id}>
                          {detail.projects.find((p) => p.projectId === id)?.name ?? code}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <RemoveQuestion
                  of="membership"
                  scope={asked.scope}
                  teams={[teamId]}
                  action={action}
                  onCancel={close}
                  onRemove={confirm}
                />
              </>
            ) : (
              <>
                <AlertDialogDescription className="whitespace-pre-line" role="alert">
                  {reason(asked.answer)}
                </AlertDialogDescription>
                <div className="yy-team-buttons">
                  <Button size="md" variant="secondary" onClick={close}>
                    {t('teamWorkspace.common.back')}
                  </Button>
                </div>
              </>
            )}
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  )
}
