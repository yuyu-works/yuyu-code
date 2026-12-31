import { useMemo, useState } from 'react'
import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import { siteUrl } from '@shared/yuyu/brand'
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
import { openNewSession, openTeamMembers, useViewStore } from '@renderer/stores/view'
import { manageCopies } from './tasks/left'
import { RemoveQuestion } from './tasks/remove-question'
import { formatTeamError, useTeamText, useTeamWorkspaceText } from './team-i18n'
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
  const { t } = useTeamWorkspaceText(!detail.summary.company)
  const { t: tt, i18n } = useTeamText()
  const [checking, setChecking] = useState(false)
  const [asked, setAsked] = useState<{ scope: MembershipScope; answer: Answer } | null>(null)
  const { teamId, instanceId, myAccountId, restoreReplayMode } = detail.summary
  const projectId = project?.projectId ?? null
  const sameScope =
    asked?.scope.instanceId === instanceId &&
    asked.scope.teamId === teamId &&
    asked.scope.myAccountId === myAccountId &&
    asked.scope.projectId === projectId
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

  const target = useMemo(() => {
    if (!asked?.answer.ok) return null
    return {
      of: 'membership' as const,
      ...asked.scope,
      confirmedEmptyProjects: asked.answer.data.map(({ id }) => id),
    }
  }, [asked])

  const onAnswer = (answer: Answer) => {
    if (!asked) return
    if (!answer.ok) {
      setAsked({ scope: asked.scope, answer })
      return
    }
    close()
    if (answer.cleanupPending) {
      toast(t('teamWorkspace.leave.cleanupPending'), undefined, { tone: 'warning' })
    }
    if (project) openTeamMembers(teamId)
    else openNewSession(null, null)
  }

  const confirm = async () => {
    if (!asked || !target || checking) return
    setChecking(true)
    const page = useViewStore.getState().main
    const answer = await askToLeave(asked.scope, target.confirmedEmptyProjects)
    if (page === useViewStore.getState().main) onAnswer(answer)
    setChecking(false)
  }

  const reason = (failure: Extract<Answer, { ok: false }>) => {
    switch (failure.code) {
      case 'team_owner':
        return detail.summary.membersCurrent && detail.summary.memberCount === 1
          ? t('teamWorkspace.leave.ownerOnly')
          : t('teamWorkspace.leave.owner')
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
        return formatTeamError(t, failure)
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
      {asked && sameScope && (
        <AlertDialog open onOpenChange={(open) => !open && !checking && close()}>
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
                {manageCopies && target ? (
                  <RemoveQuestion
                    target={target}
                    action={action}
                    onCancel={close}
                    onAnswer={onAnswer}
                  />
                ) : (
                  <div className="yy-team-buttons">
                    <Button
                      autoFocus
                      size="md"
                      variant="secondary"
                      disabled={checking}
                      onClick={close}
                    >
                      {tt('teamInstances.common.cancel')}
                    </Button>
                    <Button
                      size="md"
                      variant="destructive"
                      disabled={checking}
                      loading={checking}
                      onClick={() => void confirm()}
                    >
                      {action}
                    </Button>
                  </div>
                )}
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
                  {!project &&
                    asked.answer.code === 'team_owner' &&
                    instanceId === OFFICIAL_INSTANCE_ID && (
                      <Button
                        size="md"
                        onClick={() =>
                          window.open(
                            siteUrl('/account/teams/', i18n.language),
                            '_blank',
                            'noreferrer',
                          )
                        }
                      >
                        {t('teamWorkspace.leave.openTeams')}
                      </Button>
                    )}
                </div>
              </>
            )}
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  )
}
