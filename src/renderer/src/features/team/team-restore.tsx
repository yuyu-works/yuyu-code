// After the company's server went back to a backup: whose computers bring the records back, how
// that went, and which shared content is only there in an older version now.

import { Alert02Icon, CheckmarkCircle02Icon } from '@hugeicons/core-free-icons'
import type { TeamDetailSnapshot, TeamRestoreReport, TeamRolledBackItem } from '@shared/teams'
import type { ConfirmRequest } from './confirm-dialog'
import {
  type TeamWorkspaceKey,
  type TeamWorkspaceTranslate,
  useTeamWorkspaceText,
} from './team-i18n'
import { Button, TeamIcon } from './team-parts'
import { personName } from './team-status-format'
import { restoreStep, restoreWaitsFor } from './team-ui-model'

function projectName({ projects }: TeamDetailSnapshot, projectId: string): string {
  const project = projects.find((p) => p.projectId === projectId)
  return project?.name ?? project?.code ?? projectId.slice(0, 8)
}

/** `report`: how comparing the records went, once that was done here. */
export function TeamRestoreNotice({
  detail,
  report,
  disabled,
  onCompare,
}: {
  detail: TeamDetailSnapshot
  report: TeamRestoreReport | null
  disabled: boolean
  onCompare: () => void
}) {
  const { t } = useTeamWorkspaceText(!detail.summary.company)
  const step = restoreStep(detail.summary)
  if (!step) {
    const held = detail.projects.filter((project) => project.restorePending)
    if (!held.length) return null
    return (
      <div className="yy-team-banner mb-4" data-tone="warn" role="status">
        <TeamIcon icon={Alert02Icon} size={16} />
        <div className="yy-team-banner__content">
          {held.map(({ projectId }) => (
            <b key={projectId}>
              {t('teamWorkspace.restore.projectPaused', {
                project: projectName(detail, projectId),
              })}
            </b>
          ))}
          <span>{t('teamWorkspace.restore.compareProject')}</span>
        </div>
      </div>
    )
  }
  if (step === 'wait') {
    return (
      <div className="yy-team-banner mb-4" data-tone="warn" role="status">
        <TeamIcon icon={Alert02Icon} size={16} />
        <div className="yy-team-banner__content">
          <b>{t('teamWorkspace.restore.waitTitle')}</b>
          <span>{t('teamWorkspace.restore.waitBody')}</span>
        </div>
      </div>
    )
  }
  const { ownerId, others } = restoreWaitsFor(detail)
  const person = (accountId: string | null) =>
    accountId === detail.summary.myAccountId
      ? t('teamWorkspace.common.you')
      : personName(t, detail, accountId)
  return (
    <>
      <div className="yy-team-banner mb-4" data-tone="warn" role="status">
        <TeamIcon icon={Alert02Icon} size={16} />
        <div className="yy-team-banner__content">
          <b>{t('teamWorkspace.restore.title')}</b>
          <span>{t('teamWorkspace.restore.body')}</span>
          <span>{t('teamWorkspace.restore.waitsHeading')}</span>
          <ul className="yy-team-banner__list">
            <li>{t('teamWorkspace.restore.waitsOwner', { owner: person(ownerId) })}</li>
            {others.map(({ projectId, leadIds }) => {
              const project = projectName(detail, projectId)
              const leads = leadIds.map(person).join(t('teamWorkspace.common.comma'))
              return (
                <li key={projectId}>
                  {leadIds.length === 0
                    ? t('teamWorkspace.restore.waitsNobody', { project })
                    : leadIds.length === 1
                      ? t('teamWorkspace.restore.waitsLead', { project, lead: leads })
                      : t('teamWorkspace.restore.waitsLeads', { project, leads })}
                </li>
              )
            })}
          </ul>
          <span>{t('teamWorkspace.restore.waitsSince')}</span>
        </div>
        <Button size="sm" disabled={disabled} onClick={onCompare}>
          {t('teamWorkspace.devices.replayBtn')}
        </Button>
      </div>
      {report && <RestoreResult detail={detail} report={report} />}
    </>
  )
}

const LEFT_TEXT: Record<TeamRestoreReport['left'][number]['reason'], TeamWorkspaceKey> = {
  absent: 'teamWorkspace.restore.leftAbsent',
  conflict: 'teamWorkspace.restore.leftConflict',
  refused: 'teamWorkspace.restore.leftRefused',
}

function RestoreResult({
  detail,
  report: { applied: count, left },
}: {
  detail: TeamDetailSnapshot
  report: TeamRestoreReport
}) {
  const { t } = useTeamWorkspaceText(!detail.summary.company)
  const isWhole = left.length === 0
  return (
    <div className="yy-team-banner mb-4" data-tone={isWhole ? 'ok' : 'warn'} role="status">
      <TeamIcon icon={isWhole ? CheckmarkCircle02Icon : Alert02Icon} size={16} />
      <div className="yy-team-banner__content">
        {isWhole
          ? count > 0
            ? t('teamWorkspace.restore.broughtBack', { count })
            : t('teamWorkspace.restore.nothingMissing')
          : count > 0
            ? t('teamWorkspace.restore.someLeft', { count })
            : t('teamWorkspace.restore.noneBack')}
        {!isWhole && (
          <ul className="yy-team-banner__list">
            {left.map(({ projectId, reason }) => (
              <li key={projectId ?? 'team'}>
                {projectId
                  ? t(LEFT_TEXT[reason], { project: projectName(detail, projectId) })
                  : t('teamWorkspace.restore.leftTeam')}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

const RECORD_TEXT: Record<Exclude<TeamRolledBackItem['kind'], 'resource'>, TeamWorkspaceKey> = {
  'project-info': 'teamWorkspace.restore.projectInfo',
  repo: 'teamWorkspace.restore.repo',
  activations: 'teamWorkspace.restore.activations',
  withdrawals: 'teamWorkspace.restore.withdrawals',
}

function wentBackText(
  t: TeamWorkspaceTranslate,
  detail: TeamDetailSnapshot,
  { kind, id, projectId, known, found }: TeamRolledBackItem,
): string {
  const nameOf = () => {
    if (kind !== 'resource') return t(RECORD_TEXT[kind])
    const resource = detail.resources.find((r) => r.resourceId === id)
    if (!resource) return t('teamWorkspace.restore.unnamed')
    const { name } = resource
    return resource.kind === 'skill'
      ? t('teamWorkspace.restore.skill', { name })
      : t('teamWorkspace.restore.prompt', { name })
  }
  const what = projectId
    ? t('teamWorkspace.restore.inProject', {
        what: nameOf(),
        project: projectName(detail, projectId),
      })
    : kind === 'withdrawals'
      ? t('teamWorkspace.restore.teamWithdrawals')
      : nameOf()
  return found > 0
    ? t('teamWorkspace.restore.wentBackOlder', { what, known, found })
    : t('teamWorkspace.restore.wentBackGone', { what })
}

/** What went back in a team with its projects, or in one project, and going on with that. */
export function RolledBackNotice({
  detail,
  items,
  disabled,
  confirm,
  onGoOn,
  onResync,
}: {
  detail: TeamDetailSnapshot
  items: TeamRolledBackItem[]
  disabled: boolean
  confirm: (request: ConfirmRequest) => void
  onGoOn: () => void
  onResync: () => void
}) {
  const { t } = useTeamWorkspaceText(!detail.summary.company)
  const askToGoOn = () =>
    confirm({
      title: t('teamWorkspace.restore.goOnTitle'),
      body: items.every((item) => item.kind === 'resource')
        ? t('teamWorkspace.restore.goOnBody')
        : t('teamWorkspace.restore.goOnBodyLists'),
      action: t('teamWorkspace.restore.goOnBtn'),
      run: onGoOn,
    })
  return (
    <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
      <TeamIcon icon={Alert02Icon} size={16} />
      <div className="yy-team-banner__content">
        <b>{t('teamWorkspace.restore.wentBackTitle')}</b>
        <span>{t('teamWorkspace.restore.wentBackBody')}</span>
        <ul className="yy-team-banner__list">
          {items.map((item) => (
            <li key={`${item.kind}:${item.id}`}>{wentBackText(t, detail, item)}</li>
          ))}
        </ul>
      </div>
      <div className="yy-team-buttons">
        <Button size="sm" disabled={disabled} onClick={askToGoOn}>
          {t('teamWorkspace.restore.goOnBtn')}
        </Button>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={onResync}>
          {t('teamWorkspace.devices.resyncBtn')}
        </Button>
      </div>
    </div>
  )
}
