// Full-page Team Project view & New Project wizard (Frame A5):
// Create project (with optional YPRK checked by default), signed repository registration,
// local folder inspection & binding (same-name fork detection, allowedGitHosts, never sent to server),
// and project member management (including leaderless owner promotion).

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert02Icon,
  FolderAddIcon,
  GitBranchIcon,
  Key01Icon,
  Shield01Icon,
  StackStarIcon,
} from '@hugeicons/core-free-icons'
import type {
  CreateProjectResult,
  LocalRepoBindingRecord,
  PreparedRecoveryCode,
  TeamDetailSnapshot,
} from '@shared/teams'
import { randomId } from '@shared/random-id'
import { canShow } from '@renderer/app/history'
import { Spinner } from '@renderer/components/ui/spinner'
import { Switch } from '@renderer/components/ui/switch'
import { isWeb } from '@renderer/lib/platform'
import {
  syncSingleTeam,
  useIsWebShrinkOnly,
  useTeamDetail,
  useTeamsStore,
} from '@renderer/stores/teams'
import {
  goBack,
  openNewSession,
  openTeamDevices,
  openTeamProject,
  openTeamResources,
  useViewStore,
} from '@renderer/stores/view'
import { RecoveryCodeConfirmPanel } from './recovery-code-panel'
import { OwnDeviceGate } from './own-device-card'
import { useTeamDraft } from './use-team-draft'
import { TeamDraftNotice } from './team-draft-notice'
import { TeamConnectionNotice } from './team-connection'
import { TeamPausedNotice, TeamWebNotice } from './team-notices'
import { RolledBackNotice } from './team-restore'
import { formatResyncError, formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { useConfirmDialog } from './confirm-dialog'
import { LeaveMembership } from './leave-membership'
import { emptyText, personName } from './team-status-format'
import {
  buildConfirmedGroups,
  isTeamAway,
  needsTeamDevice,
  recoveryAnswersMatch,
} from './team-ui-model'
import {
  Button,
  GroupNote,
  Head,
  Pill,
  SetInput,
  SettingSelect,
  TeamCard,
  TeamCardSkeleton,
  TeamFace,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMarks,
  TeamMono,
  TeamPageLayout,
  TeamQuiet,
  TeamSideCard,
} from './team-parts'

export interface TeamProjectPageProps {
  teamId: string
  projectId: string | null
}

export default function TeamProjectPage(props: TeamProjectPageProps) {
  const detail = useTeamDetail(props.teamId)
  const key = JSON.stringify([
    props.teamId,
    props.projectId,
    detail?.summary.instanceId,
    detail?.summary.myAccountId,
  ])
  return <Project key={key} {...props} detail={detail} />
}

function Project({
  teamId,
  projectId,
  detail,
}: TeamProjectPageProps & { detail: TeamDetailSnapshot | null }) {
  const loaded = useTeamsStore((s) => s.loaded)
  const syncing = useTeamsStore((s) => s.syncing)
  const { t } = useTeamWorkspaceText(detail?.summary.company === false)
  const isWebShrinkOnly = useIsWebShrinkOnly() || isWeb

  const [initialAttempt] = useState(randomId)
  const draft = useTeamDraft(
    projectId === null && !isWebShrinkOnly && detail?.summary.myDeviceStatus === 'approved'
      ? {
          form: 'project',
          instanceId: detail.summary.instanceId,
          myAccountId: detail.summary.myAccountId,
          teamId,
        }
      : null,
    { name: '', attemptId: initialAttempt },
  )
  const { name: projName, description: projDesc = '' } = draft.values
  const [editingInfo, setEditingInfo] = useState(false)
  const [enableRecovery, setEnableRecovery] = useState(true)
  const [existing, setExisting] = useState<CreateProjectResult | null>(null)
  const [prepared, setPrepared] = useState<PreparedRecoveryCode | null>(null)
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const nameRef = useRef<HTMLInputElement | null>(null)

  const [repoUrl, setRepoUrl] = useState('')
  const [repoDisplayName, setRepoDisplayName] = useState('')
  const [repoDefaultBranch, setRepoDefaultBranch] = useState('')
  const [inspectedBinding, setInspectedBinding] = useState<LocalRepoBindingRecord | null>(null)

  const [addAccountId, setAddAccountId] = useState('')
  const [addRole, setAddRole] = useState<'lead' | 'member'>('member')
  const [rotatePrepared, setRotatePrepared] = useState<PreparedRecoveryCode | null>(null)
  const [rotateAnswers, setRotateAnswers] = useState<Record<number, string>>({})

  const [repoOpen, setRepoOpen] = useState(false)
  const { dialog, confirm } = useConfirmDialog()

  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const leave = useCallback(() => {
    if (busy !== 'create-project' && prepared?.draftToken)
      void window.kettu?.teams?.cancelRecoveryDraft(prepared.draftToken)
    if (busy !== 'rot-commit' && rotatePrepared?.draftToken) {
      void window.kettu?.teams?.cancelRecoveryDraft(rotatePrepared.draftToken)
    }
    if (useViewStore.getState().history.back.length > 0) {
      goBack(canShow)
    } else {
      openNewSession(null, null)
    }
  }, [busy, prepared, rotatePrepared])

  useEffect(() => {
    if (projectId === null || editingInfo) nameRef.current?.focus()
  }, [projectId, editingInfo])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (projectId === null) {
        event.preventDefault()
        leave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [leave, projectId])

  if (!loaded) {
    return (
      <TeamPageLayout glyph={GitBranchIcon} title={t('teamWorkspace.project.titleFallback')}>
        <TeamCardSkeleton rows={4} />
      </TeamPageLayout>
    )
  }

  if (!detail) {
    return (
      <TeamPageLayout glyph={GitBranchIcon} title={t('teamWorkspace.project.titleFallback')}>
        <TeamCard>
          <div className="yy-team-status-hero">
            <p className="yy-team-status-hero__body">{t('teamWorkspace.common.emptyNoTeam')}</p>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  const isTeamManager = detail.summary.myRole === 'owner' || detail.summary.myRole === 'admin'
  const away = isTeamAway(detail.summary)
  const teamPaused = detail.summary.lockState.level !== 'none'

  if (needsTeamDevice(detail.summary)) {
    return (
      <TeamPageLayout
        glyph={GitBranchIcon}
        title={t('teamWorkspace.project.titleFallback')}
        notice={<TeamConnectionNotice summary={detail.summary} showsSaved={false} />}
      >
        <OwnDeviceGate detail={detail} />
      </TeamPageLayout>
    )
  }

  const projectFields = (
    <>
      <TeamLine title={t('teamWorkspace.project.nameLabel')}>
        <SetInput
          ref={nameRef}
          type="text"
          aria-label={t('teamWorkspace.project.nameLabel')}
          placeholder={t('teamWorkspace.project.namePlaceholder')}
          value={projName}
          disabled={busy === 'update-project' || busy === 'create-project' || busy === 'discard'}
          onChange={(e) => draft.change({ name: e.target.value })}
        />
      </TeamLine>
      <TeamLine title={t('teamWorkspace.project.descLabel')}>
        <SetInput
          type="text"
          aria-label={t('teamWorkspace.project.descLabel')}
          placeholder={t('teamWorkspace.project.descPlaceholder')}
          value={projDesc}
          disabled={busy === 'update-project' || busy === 'create-project' || busy === 'discard'}
          onChange={(e) => draft.change({ description: e.target.value })}
        />
      </TeamLine>
    </>
  )

  // --- Mode 1: Create new project ---
  if (projectId === null) {
    if (isWebShrinkOnly) {
      return (
        <TeamPageLayout
          backLabel={t('teamWorkspace.common.back')}
          onBack={leave}
          glyph={FolderAddIcon}
          title={t('teamWorkspace.project.titleNew')}
        >
          <TeamCard>
            <div className="yy-team-status-hero">
              <div className="yy-team-status-hero__head" data-tone="warn">
                <TeamIcon icon={Shield01Icon} size={18} />
                <h1>{t('teamWorkspace.common.desktopOnlyTitle')}</h1>
              </div>
              <p className="yy-team-status-hero__body">
                {t('teamWorkspace.common.desktopOnlyBody')}
              </p>
            </div>
          </TeamCard>
        </TeamPageLayout>
      )
    }

    if (!isTeamManager) {
      return (
        <TeamPageLayout
          backLabel={t('teamWorkspace.common.back')}
          onBack={leave}
          glyph={FolderAddIcon}
          title={t('teamWorkspace.project.titleNew')}
        >
          <TeamCard>
            <div className="yy-team-status-hero">
              <div className="yy-team-status-hero__head" data-tone="warn">
                <TeamIcon icon={Shield01Icon} size={18} />
                <h1>{t('teamWorkspace.common.noPermissionTitle')}</h1>
              </div>
              <p className="yy-team-status-hero__body">
                {t('teamWorkspace.common.noPermissionOwnerAdmin')}
              </p>
            </div>
          </TeamCard>
        </TeamPageLayout>
      )
    }

    const canSubmitCreate =
      !existing &&
      !draft.loading &&
      !draft.issue &&
      !detail.summary.deviceNotAllowed &&
      !away &&
      !teamPaused &&
      projName.trim().length > 0 &&
      (!enableRecovery || (prepared !== null && recoveryAnswersMatch(prepared, answers))) &&
      busy === null

    const handlePrepareYprk = async () => {
      const api = window.kettu?.teams
      if (!api) return
      setBusy('prepare-yprk')
      setError(null)
      try {
        const res = await api.prepareRecoveryCode(4)
        if (!res.ok || !res.data) {
          setError(formatTeamError(t, res.ok ? 'service' : res))
          return
        }
        setPrepared(res.data)
        setAnswers({})
      } catch {
        setError(formatTeamError(t, 'service'))
      } finally {
        setBusy(null)
      }
    }

    const handleCreateProject = async () => {
      const api = window.kettu?.teams
      if (!api || !canSubmitCreate) return
      const page = useViewStore.getState().main
      setBusy('create-project')
      setError(null)
      try {
        const attemptId = await draft.projectAttempt()
        if (!attemptId) return
        const res = await api.createProject({
          teamId,
          instanceId: detail.summary.instanceId,
          myAccountId: detail.summary.myAccountId,
          attemptId,
          name: projName.trim(),
          ...(projDesc.trim() ? { description: projDesc.trim() } : {}),
          enableProjectRecovery: enableRecovery,
          ...(enableRecovery && prepared
            ? {
                recoveryDraftToken: prepared.draftToken,
                confirmedGroups: buildConfirmedGroups(prepared, answers),
              }
            : {}),
        })
        if (!res.ok || !res.data) {
          setError(
            !res.ok && (res.message === 'project_draft_changed' || res.code === 'unauthorized')
              ? t('teamWorkspace.draft.projectReopen')
              : formatTeamError(t, res.ok ? 'service' : res),
          )
          return
        }
        if (res.data.previous) {
          if (!res.data.unusedCode) {
            setPrepared(null)
            setAnswers({})
          }
          setExisting(res.data)
          await syncSingleTeam(detail.summary.instanceId, teamId)
          return
        }
        draft.discard()
        await syncSingleTeam(detail.summary.instanceId, teamId)
        if (page === useViewStore.getState().main) openTeamProject(teamId, res.data.projectId)
      } catch {
        setError(formatTeamError(t, 'service'))
      } finally {
        setBusy(null)
      }
    }

    return (
      <TeamPageLayout
        backLabel={t('teamWorkspace.common.back')}
        onBack={leave}
        glyph={FolderAddIcon}
        title={t('teamWorkspace.project.titleNew')}
        notice={
          <>
            <TeamConnectionNotice summary={detail.summary} showsSaved={false} />
            <TeamPausedNotice summary={detail.summary} />
            {existing && (
              <div className="yy-team-banner" data-tone="warn" role="alert">
                <TeamIcon icon={Alert02Icon} size={16} />
                <div className="yy-team-banner__content">
                  {t(
                    existing.unusedCode
                      ? 'teamWorkspace.project.previousOtherCode'
                      : 'teamWorkspace.project.previousCreated',
                  )}
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy !== null}
                  onClick={() => {
                    draft.change({ attemptId: randomId() })
                    setExisting(null)
                  }}
                >
                  {t('teamWorkspace.project.createAnother')}
                </Button>
              </div>
            )}
          </>
        }
        dock={
          <>
            <span className="yy-team-dock-note" role="status">
              {existing
                ? t('teamWorkspace.project.previousReady')
                : !projName.trim()
                  ? t('teamWorkspace.project.nextName')
                  : !enableRecovery || (prepared && recoveryAnswersMatch(prepared, answers))
                    ? t('teamWorkspace.project.nextReady')
                    : prepared
                      ? t('teamWorkspace.create.nextVerify')
                      : t('teamWorkspace.create.nextCode')}
            </span>
            <span className="yy-team-dock-actions">
              <Button
                size="md"
                variant="secondary"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy('discard')
                  if (await draft.cancel()) leave()
                  setBusy(null)
                }}
              >
                {t('teamWorkspace.common.cancel')}
              </Button>
              <Button
                size="md"
                disabled={existing ? busy !== null : !canSubmitCreate}
                onClick={() => {
                  if (existing) openTeamProject(teamId, existing.projectId)
                  else void handleCreateProject()
                }}
              >
                {busy === 'create-project' ? (
                  <Spinner className="size-3.5" />
                ) : (
                  t(
                    existing
                      ? 'teamWorkspace.project.openPrevious'
                      : 'teamWorkspace.project.createBtn',
                  )
                )}
              </Button>
            </span>
          </>
        }
      >
        <TeamCard>
          {projectFields}
          <TeamLine
            title={t('teamWorkspace.project.asideRecoveryTitle')}
            note={t('teamWorkspace.project.enableRecoveryHint')}
          >
            <Switch
              aria-label={t('teamWorkspace.project.asideRecoveryTitle')}
              disabled={busy !== null || !!existing}
              checked={enableRecovery}
              onCheckedChange={(checked) => {
                setEnableRecovery(checked)
                if (!checked && prepared?.draftToken) {
                  void window.kettu?.teams?.cancelRecoveryDraft(prepared.draftToken)
                  setPrepared(null)
                }
              }}
            />
          </TeamLine>
          {enableRecovery && !prepared && !existing && (
            <TeamQuiet text={t('teamWorkspace.project.recoveryCodeOnce')}>
              <Button
                size="md"
                disabled={teamPaused || busy === 'prepare-yprk'}
                icon={<TeamIcon icon={Key01Icon} size={14} />}
                onClick={() => void handlePrepareYprk()}
              >
                {t('teamWorkspace.create.generateCode')}
              </Button>
            </TeamQuiet>
          )}
        </TeamCard>

        {enableRecovery && prepared && (
          <RecoveryCodeConfirmPanel
            prepared={prepared}
            answers={answers}
            onAnswerChange={(idx, val) => setAnswers((prev) => ({ ...prev, [idx]: val }))}
            onSubmitReady={() => void handleCreateProject()}
          />
        )}

        <TeamDraftNotice draft={draft} />
        {error && (
          <div className="yy-team-banner mt-4" data-tone="bad" role="alert">
            <TeamIcon icon={Alert02Icon} size={16} />
            <div className="yy-team-banner__content">{error}</div>
          </div>
        )}
      </TeamPageLayout>
    )
  }

  // --- Mode 2: Existing project detail & local repo binding ---
  const project = detail.projects.find((p) => p.projectId === projectId) ?? null
  if (!project) {
    return (
      <TeamPageLayout
        glyph={GitBranchIcon}
        title={t('teamWorkspace.project.titleFallback')}
        notice={<TeamConnectionNotice summary={detail.summary} />}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <p className="yy-team-status-hero__body">
              {emptyText(t, detail.summary, 'teamWorkspace.project.gone')}
            </p>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  const isLocked = project.lockState.level !== 'none'
  const isAlarm = project.lockState.level === 'alarm'
  // With the team paused as well, one answer under Devices & security covers both.
  const wentBack = isWebShrinkOnly ? [] : (project.lockState.rolledBack ?? [])
  const paused = teamPaused || isLocked
  const readOnly = away || paused
  const projectMembers = project.members
  const isLead = project.myRole === 'lead'
  const leads = projectMembers
    .filter((pm) => pm.role === 'lead')
    .map((pm) => personName(t, detail, pm.accountId, pm.displayName))
  const isOwnerLeaderless = project.leaderless && detail.summary.myRole === 'owner'
  // Only project leads have write access to a project.
  const canManageProjectDesktop =
    !isWebShrinkOnly && detail.summary.myDeviceStatus === 'approved' && isLead
  const updateMetadata = canManageProjectDesktop
    ? window.kettu?.teams?.updateProjectMetadata
    : undefined
  const infoReadOnly =
    readOnly ||
    project.writesPaused ||
    detail.summary.rekeyPending ||
    detail.summary.restoreReplayMode ||
    detail.summary.deviceNotAllowed
  const canShrinkProjectMember = isLead
  // With nobody left, only the project's own code opens it again, and only the owner may use it.
  const canRecover =
    !isWebShrinkOnly && project.hasProjectRecovery && detail.summary.myRole === 'owner'
  const nobodyText =
    canRecover || isWebShrinkOnly
      ? 'teamWorkspace.project.membersEmpty'
      : project.hasProjectRecovery
        ? 'teamWorkspace.project.membersEmptyAskOwner'
        : 'teamWorkspace.project.membersEmptyNoCode'

  const primaryRepo = project.repo
  const currentBinding = inspectedBinding ?? project.localBinding ?? null
  const activeProjectResources = detail.resources.filter(
    (r) =>
      r.withdrawn === null &&
      (r.activeProjectIds
        ? r.activeProjectIds.includes(project.projectId)
        : (r.projectId === project.projectId || r.scope === 'team') && r.active),
  )

  const handleUpdateProject = async () => {
    const name = projName.trim()
    const description = projDesc.trim()
    if (!updateMetadata || infoReadOnly || busy || !name) return
    const encoder = new TextEncoder()
    if (encoder.encode(name).length > 128 || encoder.encode(description).length > 2048) {
      setError(formatTeamError(t, 'validation'))
      return
    }
    setBusy('update-project')
    setError(null)
    try {
      // After a restore, the lead may need to publish the same text again.
      const res = await updateMetadata({
        teamId,
        projectId: project.projectId,
        name,
        ...(description ? { description } : {}),
      })
      if (res.ok) setEditingInfo(false)
      else setError(formatTeamError(t, res))
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleRegisterRepo = async () => {
    const api = window.kettu?.teams
    if (!api || !repoUrl.trim()) return
    setBusy('register-repo')
    setError(null)
    try {
      const hostLower = repoUrl.toLowerCase()
      const hostType = hostLower.includes('github.com')
        ? 'github'
        : hostLower.includes('gitlab')
          ? 'gitlab'
          : hostLower.includes('gitea')
            ? 'gitea'
            : 'custom'
      const res = await api.registerProjectRepo({
        teamId,
        projectId: project.projectId,
        hostType,
        remoteUrl: repoUrl.trim(),
        ...(repoDisplayName.trim() ? { displayName: repoDisplayName.trim() } : {}),
        ...(repoDefaultBranch.trim() ? { defaultBranch: repoDefaultBranch.trim() } : {}),
      })
      if (!res.ok) {
        setError(formatTeamError(t, res))
        return
      }
      setRepoOpen(false)
      setRepoUrl('')
      setRepoDisplayName('')
      setRepoDefaultBranch('')
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleChooseAndInspect = async () => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy('inspect-folder')
    setError(null)
    try {
      const folder = await window.kettu?.dialogs?.chooseRepository?.()
      if (!folder) return
      const res = await api.inspectLocalRepoFolder(teamId, project.projectId, folder)
      if (!res.ok || !res.data) {
        setError(formatTeamError(t, res.ok ? 'service' : res))
        return
      }
      setInspectedBinding(res.data)
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleBindFolder = async (folderPath: string) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy('bind-folder')
    setError(null)
    try {
      const res = await api.bindLocalRepoFolder(teamId, project.projectId, folderPath)
      if (!res.ok) {
        setError(formatTeamError(t, res))
        return
      }
      setInspectedBinding(null)
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleUnbindFolder = async () => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy('unbind-folder')
    setError(null)
    try {
      const res = await api.unbindLocalRepoFolder(teamId, project.projectId)
      if (!res.ok) setError(formatTeamError(t, res))
      else setInspectedBinding(null)
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleSetMemberRole = async (accountId: string, role: 'lead' | 'member') => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy(`pm-role:${accountId}`)
    setError(null)
    try {
      const res = await api.setProjectMemberRole({
        teamId,
        projectId: project.projectId,
        accountId,
        role,
      })
      if (!res.ok) setError(formatTeamError(t, res))
      else setAddAccountId('')
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleRemoveProjectMember = async (accountId: string) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy(`pm-rem:${accountId}`)
    setError(null)
    try {
      const res = await api.removeProjectMember(teamId, project.projectId, accountId)
      if (!res.ok) setError(formatTeamError(t, res))
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleResync = async () => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy('resync')
    setError(null)
    try {
      const res = await api.resyncScope(teamId, project.projectId)
      if (!res.ok) setError(formatResyncError(t, res))
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleGoOnWithOlder = async () => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy('go-on')
    setError(null)
    try {
      const res = await api.acceptRolledBack(teamId, wentBack)
      if (!res.ok) setError(formatResyncError(t, res))
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const rotationBlocked = !canManageProjectDesktop || readOnly || busy !== null
  const handleRotateProjectRecovery = async () => {
    const api = window.kettu?.teams
    // Enter in the verification fields must obey the same gate as the Save button.
    if (!api || rotationBlocked) return
    if (rotatePrepared && !recoveryAnswersMatch(rotatePrepared, rotateAnswers)) return
    setError(null)
    setBusy(rotatePrepared ? 'rot-commit' : 'rot-prep')
    try {
      if (!rotatePrepared) {
        const res = await api.prepareRecoveryCode(4)
        if (!res.ok || !res.data) return setError(formatTeamError(t, res.ok ? 'service' : res))
        setRotatePrepared(res.data)
        setRotateAnswers({})
        return
      }
      const res = await api.rotateProjectRecoveryCode({
        teamId,
        projectId: project.projectId,
        recoveryDraftToken: rotatePrepared.draftToken,
        confirmedGroups: buildConfirmedGroups(rotatePrepared, rotateAnswers),
      })
      if (!res.ok) return setError(formatTeamError(t, res))
      setRotatePrepared(null)
      setRotateAnswers({})
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const bindingStatusMeta = (binding: LocalRepoBindingRecord) => {
    switch (binding.status) {
      case 'bound':
        return { tone: 'success' as const, text: t('teamWorkspace.project.bindStatusMatched') }
      case 'fork-mismatch':
        return { tone: 'warning' as const, text: t('teamWorkspace.project.bindStatusFork') }
      case 'host-disallowed':
        return {
          tone: 'warning' as const,
          text: t('teamWorkspace.project.bindStatusHostDisallowed'),
        }
      case 'needs-sync':
        return { tone: 'neutral' as const, text: t('teamWorkspace.project.bindStatusNeedsFetch') }
      case 'needs-rebind':
        return { tone: 'warning' as const, text: t('teamWorkspace.project.bindStatusMissing') }
      default:
        return { tone: 'neutral' as const, text: t('teamWorkspace.project.bindNotBound') }
    }
  }

  const nonProjectTeamMembers = detail.members.filter(
    (m) => m.status === 'active' && !projectMembers.some((pm) => pm.accountId === m.accountId),
  )

  const aside = (
    <>
      <TeamSideCard
        title={t('teamWorkspace.project.asideResourcesTitle')}
        badge={<Pill tone="neutral">{activeProjectResources.length}</Pill>}
      >
        {activeProjectResources.length > 0 && (
          <TeamMarks
            items={activeProjectResources.map((r) => ({
              kind: 'info',
              glyph: StackStarIcon,
              text: `${r.name} ${t('teamWorkspace.resources.versionTag', { version: r.version })}`,
            }))}
          />
        )}
        <div className="grid justify-items-start gap-2 px-4 pt-1 pb-2">
          {activeProjectResources.length === 0 && (
            <p className="yy-team-status-hero__sub">
              {paused
                ? t('teamWorkspace.project.asideResourcesPaused')
                : emptyText(t, detail.summary, 'teamWorkspace.project.asideResourcesEmpty')}
            </p>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => openTeamResources(teamId, project.projectId)}
          >
            {isLead
              ? t('teamWorkspace.project.openResources')
              : t('teamWorkspace.project.viewResources')}
          </Button>
        </div>
      </TeamSideCard>

      <TeamSideCard
        title={t('teamWorkspace.project.asideRecoveryTitle')}
        badge={
          <Pill tone={project.hasProjectRecovery ? 'success' : 'neutral'}>
            {project.hasProjectRecovery
              ? t('teamWorkspace.project.asideRecoveryOn')
              : t('teamWorkspace.project.asideRecoveryOff')}
          </Pill>
        }
      >
        {canManageProjectDesktop && (
          <div className="px-4 pb-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={rotationBlocked || rotatePrepared !== null}
              onClick={() => void handleRotateProjectRecovery()}
            >
              {t('teamWorkspace.project.rotateProjectRecovery')}
            </Button>
          </div>
        )}
      </TeamSideCard>
    </>
  )

  return (
    <TeamPageLayout
      glyph={GitBranchIcon}
      title={project.name ?? project.code}
      state={project.description ? <span>{project.description}</span> : undefined}
      actions={
        updateMetadata &&
        !editingInfo && (
          <Button
            size="sm"
            variant="secondary"
            disabled={infoReadOnly || busy !== null}
            onClick={() => {
              draft.change({ name: project.name ?? '', description: project.description ?? '' })
              setError(null)
              setEditingInfo(true)
            }}
          >
            {t('teamWorkspace.restore.projectInfo')}
          </Button>
        )
      }
      aside={isWebShrinkOnly ? undefined : aside}
      wide
      notice={
        <>
          <TeamConnectionNotice summary={detail.summary} />
          <TeamPausedNotice summary={detail.summary} />
          {wentBack.length > 0 && !teamPaused && (
            <RolledBackNotice
              detail={detail}
              items={wentBack}
              disabled={away || busy !== null}
              confirm={confirm}
              onGoOn={() => void handleGoOnWithOlder()}
              onResync={() => void handleResync()}
            />
          )}
          {isLocked && wentBack.length === 0 && (
            <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.project.lockedTitle')}</b>
                <span>
                  {isAlarm
                    ? t('teamWorkspace.devices.lockedAlarmBody')
                    : t('teamWorkspace.project.lockedBody')}
                </span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={away || busy !== null}
                onClick={() => void handleResync()}
              >
                {t('teamWorkspace.devices.resyncBtn')}
              </Button>
            </div>
          )}
          {isWebShrinkOnly ? (
            <TeamWebNotice text={t('teamWorkspace.project.webNote')} />
          ) : isOwnerLeaderless ? (
            <div className="yy-team-banner mb-4" data-tone="warn">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                {t('teamWorkspace.project.leaderlessBanner')}
              </div>
            </div>
          ) : null}
        </>
      }
    >
      {error && (
        <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
          <TeamIcon icon={Alert02Icon} size={16} />
          <div className="yy-team-banner__content">{error}</div>
        </div>
      )}

      {updateMetadata && editingInfo && (
        <TeamCard className="mb-4">
          {projectFields}
          <div className="yy-team-buttons justify-end pr-3 pb-3 pl-4">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => {
                setEditingInfo(false)
                setError(null)
              }}
            >
              {t('teamWorkspace.common.cancel')}
            </Button>
            <Button
              size="sm"
              disabled={infoReadOnly || busy !== null || !projName.trim()}
              onClick={() => void handleUpdateProject()}
            >
              {t('teamWorkspace.common.save')}
            </Button>
          </div>
        </TeamCard>
      )}

      {rotatePrepared && (
        <TeamCard className="mb-4">
          {project.missingPreJoinKeys && (
            <p className="px-4 py-2 text-small text-warning">
              {t('teamWorkspace.errors.recoveryBeforeJoining')}
            </p>
          )}
          <RecoveryCodeConfirmPanel
            inCard
            prepared={rotatePrepared}
            answers={rotateAnswers}
            onAnswerChange={(idx, val) => setRotateAnswers((prev) => ({ ...prev, [idx]: val }))}
            onSubmitReady={() => void handleRotateProjectRecovery()}
          />
          <div className="yy-team-buttons justify-end pr-3 pb-3 pl-4">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => {
                void window.kettu?.teams?.cancelRecoveryDraft(rotatePrepared.draftToken)
                setRotatePrepared(null)
              }}
            >
              {t('teamWorkspace.common.cancel')}
            </Button>
            <Button
              size="sm"
              disabled={rotationBlocked || !recoveryAnswersMatch(rotatePrepared, rotateAnswers)}
              onClick={() => void handleRotateProjectRecovery()}
            >
              {t('teamWorkspace.common.save')}
            </Button>
          </div>
        </TeamCard>
      )}

      {!isWebShrinkOnly && (
        <>
          <Head title={t('teamWorkspace.project.repoHeading')} />
          <TeamCard>
            {primaryRepo ? (
              <TeamLine
                title={primaryRepo.displayName ?? primaryRepo.canonicalUrl}
                note={
                  <>
                    <TeamMono>{primaryRepo.canonicalUrl}</TeamMono>
                    {primaryRepo.defaultBranch && (
                      <>
                        {` · ${t('teamWorkspace.project.repoBranch')} `}
                        <TeamMono>{primaryRepo.defaultBranch}</TeamMono>
                      </>
                    )}
                  </>
                }
              >
                {canManageProjectDesktop && !repoOpen && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={readOnly}
                    onClick={() => setRepoOpen(true)}
                  >
                    {t('teamWorkspace.project.repoChange')}
                  </Button>
                )}
              </TeamLine>
            ) : (
              <TeamQuiet text={emptyText(t, detail.summary, 'teamWorkspace.project.repoEmpty')} />
            )}

            {canManageProjectDesktop && (!primaryRepo || repoOpen) && (
              <div className="k-row">
                <div className="grid gap-2 py-3 pr-3 pl-4">
                  <SetInput
                    type="text"
                    className="k-input--full"
                    spellCheck={false}
                    aria-label={t('teamWorkspace.project.repoUrlLabel')}
                    placeholder={t('teamWorkspace.project.repoUrlPlaceholder')}
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                  />
                  <div className="yy-team-input-row">
                    <SetInput
                      type="text"
                      className="k-input--full"
                      aria-label={t('teamWorkspace.project.repoNameLabel')}
                      placeholder={t('teamWorkspace.project.repoNameLabel')}
                      value={repoDisplayName}
                      onChange={(e) => setRepoDisplayName(e.target.value)}
                    />
                    <SetInput
                      type="text"
                      className="k-input--full"
                      spellCheck={false}
                      aria-label={t('teamWorkspace.project.repoBaselineLabel')}
                      placeholder={t('teamWorkspace.project.repoBaselineLabel')}
                      value={repoDefaultBranch}
                      onChange={(e) => setRepoDefaultBranch(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <span className="yy-team-status-hero__sub">
                      {t('teamWorkspace.project.repoUrlHint')}
                    </span>
                    <div className="yy-team-buttons ml-auto">
                      {repoOpen && (
                        <Button size="sm" variant="secondary" onClick={() => setRepoOpen(false)}>
                          {t('teamWorkspace.common.cancel')}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        disabled={readOnly || !repoUrl.trim() || busy !== null}
                        onClick={() => void handleRegisterRepo()}
                      >
                        {t('teamWorkspace.project.repoRegisterBtn')}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </TeamCard>

          <Head title={t('teamWorkspace.project.bindHeading')} />
          <TeamCard>
            <TeamLine
              title={
                currentBinding ? (
                  <TeamMono>{currentBinding.localPath}</TeamMono>
                ) : (
                  t('teamWorkspace.project.bindNotBound')
                )
              }
              note={
                currentBinding?.status === 'needs-sync'
                  ? t('teamWorkspace.project.bindFetchHint')
                  : primaryRepo
                    ? t('teamWorkspace.project.bindHint')
                    : t('teamWorkspace.project.bindNeedsRepo')
              }
            >
              {currentBinding && (
                <Pill tone={bindingStatusMeta(currentBinding).tone}>
                  {bindingStatusMeta(currentBinding).text}
                </Pill>
              )}
            </TeamLine>

            {currentBinding?.status === 'fork-mismatch' && primaryRepo && (
              <div className="pr-3 pb-3 pl-4">
                <div className="yy-team-banner" data-tone="bad" role="alert">
                  <TeamIcon icon={Alert02Icon} size={16} />
                  <div className="yy-team-banner__content">
                    {currentBinding.detectedRemoteUrl
                      ? t('teamWorkspace.project.bindForkWarning', {
                          remote: currentBinding.detectedRemoteUrl,
                          expected: primaryRepo.canonicalUrl,
                        })
                      : t('teamWorkspace.project.bindNoRemoteWarning', {
                          expected: primaryRepo.canonicalUrl,
                        })}
                  </div>
                </div>
              </div>
            )}

            {(primaryRepo || project.localBinding) && (
              <div className="k-row">
                <div className="ui-sg-row">
                  <div className="yy-team-buttons">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!primaryRepo || busy !== null}
                      icon={<TeamIcon icon={FolderAddIcon} size={14} />}
                      onClick={() => void handleChooseAndInspect()}
                    >
                      {t('teamWorkspace.project.bindChoose')}
                    </Button>
                    {inspectedBinding &&
                      (inspectedBinding.status === 'bound' ||
                        inspectedBinding.status === 'needs-sync') && (
                        <Button
                          size="sm"
                          disabled={busy !== null}
                          onClick={() => void handleBindFolder(inspectedBinding.localPath)}
                        >
                          {t('teamWorkspace.project.bindConfirm')}
                        </Button>
                      )}
                    {project.localBinding && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy !== null}
                        onClick={() => void handleUnbindFolder()}
                      >
                        {t('teamWorkspace.project.bindUnbind')}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </TeamCard>
        </>
      )}

      <Head title={t('teamWorkspace.project.membersHeading')} />
      <TeamCard>
        {canManageProjectDesktop &&
          !infoReadOnly &&
          project.pendingInvitees?.map((id) => (
            <TeamLine
              key={id}
              title={t('teamWorkspace.project.invitePending', { name: personName(t, detail, id) })}
            >
              <Button
                size="sm"
                disabled={busy !== null}
                onClick={() => void handleSetMemberRole(id, 'member')}
              >
                {t('teamWorkspace.project.membersAddBtn')}
              </Button>
            </TeamLine>
          ))}
        {canManageProjectDesktop && !infoReadOnly && project.pendingInviteesUnread && (
          <TeamQuiet
            text={
              project.pendingInvitees?.length
                ? t('teamWorkspace.project.invitePendingPartly')
                : t('teamWorkspace.project.invitePendingUnread')
            }
          >
            <Button
              size="sm"
              variant="secondary"
              disabled={syncing || busy !== null}
              onClick={() => void syncSingleTeam(detail.summary.instanceId, teamId)}
            >
              {t('teamWorkspace.common.retry')}
            </Button>
          </TeamQuiet>
        )}
        {canManageProjectDesktop && nonProjectTeamMembers.length > 0 && (
          <TeamLine title={t('teamWorkspace.project.membersAddLabel')}>
            <SettingSelect
              label={t('teamWorkspace.project.membersAddLabel')}
              placeholder={t('teamWorkspace.project.membersPick')}
              className="w-40!"
              value={addAccountId}
              options={nonProjectTeamMembers.map((m) => ({
                value: m.accountId,
                label: personName(t, detail, m.accountId),
              }))}
              onChange={setAddAccountId}
            />
            <SettingSelect
              label={t('teamWorkspace.project.membersRoleLabel')}
              className="w-28! min-w-0!"
              value={addRole}
              options={[
                { value: 'member', label: t('teamWorkspace.common.roleMember') },
                { value: 'lead', label: t('teamWorkspace.common.roleLead') },
              ]}
              onChange={setAddRole}
            />
            <Button
              size="sm"
              disabled={readOnly || !addAccountId || busy !== null}
              onClick={() => void handleSetMemberRole(addAccountId, addRole)}
            >
              {t('teamWorkspace.project.membersAddBtn')}
            </Button>
          </TeamLine>
        )}

        {projectMembers.length === 0 ? (
          // A project that was not read lists nobody either.
          <TeamQuiet
            text={
              project.empty
                ? emptyText(t, detail.summary, nobodyText)
                : t('teamWorkspace.common.notRead')
            }
          >
            {project.empty && canRecover && detail.summary.connection === 'online' && (
              <Button size="sm" variant="secondary" onClick={() => openTeamDevices(teamId)}>
                {t('teamWorkspace.project.membersEmptyRecoverBtn')}
              </Button>
            )}
          </TeamQuiet>
        ) : (
          projectMembers.map((pm) => {
            const labelName = personName(t, detail, pm.accountId, pm.displayName)
            const isSelfMember = pm.accountId === detail.summary.myAccountId
            const canToggleRole =
              !isSelfMember &&
              (canManageProjectDesktop ||
                (isOwnerLeaderless &&
                  !isWebShrinkOnly &&
                  detail.summary.myDeviceStatus === 'approved' &&
                  pm.role === 'member'))
            return (
              <TeamItem
                key={pm.accountId}
                mark={<TeamFace name={labelName} />}
                name={labelName}
                badge={
                  <span className="inline-flex items-center gap-1.5">
                    {isSelfMember && <Pill>{t('teamWorkspace.common.you')}</Pill>}
                    <Pill tone="neutral">
                      {pm.role === 'lead'
                        ? t('teamWorkspace.common.roleLead')
                        : t('teamWorkspace.common.roleMember')}
                    </Pill>
                  </span>
                }
              >
                <div className="yy-team-buttons">
                  {isSelfMember && !isWebShrinkOnly && (
                    <LeaveMembership
                      key={`${detail.summary.instanceId}/${teamId}/${projectId}`}
                      detail={detail}
                      project={project}
                      disabled={away || busy !== null}
                    />
                  )}
                  {canToggleRole && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={readOnly || busy !== null}
                      onClick={() =>
                        void handleSetMemberRole(
                          pm.accountId,
                          pm.role === 'lead' ? 'member' : 'lead',
                        )
                      }
                    >
                      {pm.role === 'lead'
                        ? t('teamWorkspace.project.makeProjectMember')
                        : t('teamWorkspace.project.makeLead')}
                    </Button>
                  )}
                  {canShrinkProjectMember && !isSelfMember && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={readOnly || busy !== null}
                      onClick={() =>
                        confirm({
                          title: t('teamWorkspace.project.removeMemberTitle', { name: labelName }),
                          body: t('teamWorkspace.project.removeMemberBody'),
                          action: t('teamWorkspace.project.removeProjectMember'),
                          run: () => void handleRemoveProjectMember(pm.accountId),
                        })
                      }
                    >
                      {t('teamWorkspace.project.removeProjectMember')}
                    </Button>
                  )}
                </div>
              </TeamItem>
            )
          })
        )}
      </TeamCard>
      {!isLead && leads.length > 0 && (
        <GroupNote>
          {t('teamWorkspace.project.askLead', {
            names: leads.join(t('teamWorkspace.common.comma')),
          })}
        </GroupNote>
      )}
      {project.leaderless && detail.summary.myRole !== 'owner' && (
        <GroupNote>{t('teamWorkspace.project.leaderlessAskOwner')}</GroupNote>
      )}
      {dialog}
    </TeamPageLayout>
  )
}
