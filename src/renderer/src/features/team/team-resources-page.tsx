// Full-page Team & Project Plain-Text Resource Publishing, Live Preview, Line Diff,
// Activation, and Withdrawal (Block-New vs Security-Stop).

import { useMemo, useState } from 'react'
import {
  Alert02Icon,
  PencilEdit02Icon,
  Shield01Icon,
  StackStarIcon,
} from '@hugeicons/core-free-icons'
import {
  diffPlainTextLines,
  type DecryptedResourceVersion,
  type TeamResourceKind,
  type TeamResourceWithdrawalMode,
  type TeamResourceWithdrawalReason,
} from '@shared/teams'
import { Spinner } from '@renderer/components/ui/spinner'
import { isWeb } from '@renderer/lib/platform'
import { useIsWebShrinkOnly, useTeamDetail, useTeamsStore } from '@renderer/stores/teams'
import { TeamConnectionNotice } from './team-connection'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { emptyText } from './team-status-format'
import { isTeamAway } from './team-ui-model'
import {
  Button,
  Head,
  Pill,
  TeamCard,
  TeamCardSkeleton,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMono,
  TeamPageLayout,
} from './team-parts'

const MAX_PLAIN_TEXT_BYTES = 256 * 1024

export interface TeamResourcesPageProps {
  teamId: string
  initialProjectId?: string | null
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

function formatKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`
}

export default function TeamResourcesPage({ teamId, initialProjectId }: TeamResourcesPageProps) {
  const { t } = useTeamWorkspaceText()
  const loaded = useTeamsStore((s) => s.loaded)
  const detail = useTeamDetail(teamId)
  const isWebShrinkOnly = useIsWebShrinkOnly() || isWeb

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    initialProjectId ?? null,
  )
  const [kind, setKind] = useState<TeamResourceKind>('skill')
  const [name, setName] = useState('')
  const [summary, setSummary] = useState('')
  const [body, setBody] = useState('')
  const [editingResourceId, setEditingResourceId] = useState<string | null>(null)
  const [editorTab, setEditorTab] = useState<'edit' | 'preview' | 'diff'>('edit')
  const [inspecting, setInspecting] = useState<DecryptedResourceVersion | null>(null)
  const [withdrawing, setWithdrawing] = useState<DecryptedResourceVersion | null>(null)
  const [withdrawReason, setWithdrawReason] = useState<TeamResourceWithdrawalReason>('superseded')
  const [withdrawMode, setWithdrawMode] = useState<TeamResourceWithdrawalMode>('block-new')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // In project scope, show both project resources and team-shared resources so leads can activate/deactivate team resources.
  const scopedResources = useMemo(() => {
    if (!detail) return []
    return selectedProjectId
      ? detail.resources.filter(
          (r) => (r.scope === 'project' && r.projectId === selectedProjectId) || r.scope === 'team',
        )
      : detail.resources.filter((r) => r.scope === 'team')
  }, [detail, selectedProjectId])

  const previousVersion = useMemo(() => {
    const match = editingResourceId
      ? scopedResources.find((r) => r.resourceId === editingResourceId)
      : scopedResources.find((r) => r.name.trim().toLowerCase() === name.trim().toLowerCase())
    return match ?? null
  }, [editingResourceId, name, scopedResources])

  const diffLines = useMemo(() => {
    if (!previousVersion) return []
    return diffPlainTextLines(previousVersion.body, body)
  }, [body, previousVersion])

  if (!loaded) {
    return (
      <TeamPageLayout glyph={StackStarIcon} title={t('teamWorkspace.resources.title')}>
        <TeamCardSkeleton rows={4} />
      </TeamPageLayout>
    )
  }

  if (!detail) {
    return (
      <TeamPageLayout glyph={StackStarIcon} title={t('teamWorkspace.resources.title')}>
        <TeamCard>
          <div className="yy-team-status-hero">
            <p className="yy-team-status-hero__body">{t('teamWorkspace.common.emptyNoTeam')}</p>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  const isTeamManager = detail.summary.myRole === 'owner' || detail.summary.myRole === 'admin'
  const selectedProject = selectedProjectId
    ? (detail.projects.find((p) => p.projectId === selectedProjectId) ?? null)
    : null
  const isProjectLead = selectedProject?.myRole === 'lead'
  // Protocol §5.7: only project leads may publish/activate/withdraw project resources; team managers manage team scope.
  const canPublishInScope =
    !isWebShrinkOnly &&
    detail.summary.myDeviceStatus === 'approved' &&
    (selectedProjectId ? isProjectLead : isTeamManager)
  const canManageProjectActivation =
    !isWebShrinkOnly &&
    detail.summary.myDeviceStatus === 'approved' &&
    Boolean(selectedProjectId && isProjectLead)
  const hasSecurityStopped = detail.resources.some((r) => r.withdrawn?.mode === 'security-stop')
  const hasChainMarked =
    detail.resources.some((r) => r.marked) ||
    detail.projects.some((p) => p.markedPublicationsCount > 0)

  const isActiveInSelectedProject = (res: DecryptedResourceVersion): boolean => {
    if (res.withdrawn !== null) return false
    if (!selectedProjectId) return res.active
    return res.activeProjectIds ? res.activeProjectIds.includes(selectedProjectId) : res.active
  }

  const canManageResourceItem = (res: DecryptedResourceVersion): boolean => {
    if (isWebShrinkOnly || detail.summary.myDeviceStatus !== 'approved') return false
    return res.scope === 'team' ? isTeamManager : isProjectLead
  }

  const away = isTeamAway(detail.summary)
  const usedBytes = utf8Bytes(body)
  const overLimit = usedBytes > MAX_PLAIN_TEXT_BYTES
  const hasNul = body.includes('\0')
  const canSubmitPublish =
    canPublishInScope &&
    !away &&
    name.trim().length > 0 &&
    body.trim().length > 0 &&
    !overLimit &&
    !hasNul &&
    busy === null

  const handlePublish = async () => {
    const api = window.kettu?.teams
    if (!api || !canSubmitPublish) return
    setBusy('publish')
    setError(null)
    try {
      const res = await api.publishResourceVersion({
        teamId,
        scope: selectedProjectId ? 'project' : 'team',
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
        ...(editingResourceId ? { resourceId: editingResourceId } : {}),
        kind,
        name: name.trim(),
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        body,
      })
      if (!res.ok) {
        setError(formatTeamError(t, res.code))
        return
      }
      setEditingResourceId(null)
      setName('')
      setSummary('')
      setBody('')
      setEditorTab('edit')
    } finally {
      setBusy(null)
    }
  }

  const currentProjectActiveEntries = (targetProjectId: string) =>
    detail.resources
      .filter((r) => {
        if (r.withdrawn !== null) return false
        if (r.scope === 'project' && r.projectId !== targetProjectId) return false
        return r.activeProjectIds ? r.activeProjectIds.includes(targetProjectId) : r.active
      })
      .map((r) => ({
        resourceId: r.resourceId,
        scope: r.scope,
        version: r.version,
        digestHex: r.digestHex,
      }))

  const handleActivate = async (resource: DecryptedResourceVersion, targetProjectId: string) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy(`activate:${resource.resourceId}:${resource.version}`)
    setError(null)
    try {
      const existingActive = currentProjectActiveEntries(targetProjectId).filter(
        (e) => !(e.resourceId === resource.resourceId && e.scope === resource.scope),
      )
      const res = await api.activateProjectResources({
        teamId,
        projectId: targetProjectId,
        entries: [
          ...existingActive,
          {
            resourceId: resource.resourceId,
            scope: resource.scope,
            version: resource.version,
            digestHex: resource.digestHex,
          },
        ],
      })
      if (!res.ok) setError(formatTeamError(t, res.code))
    } finally {
      setBusy(null)
    }
  }

  const handleDeactivate = async (resource: DecryptedResourceVersion, targetProjectId: string) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusy(`deactivate:${resource.resourceId}:${resource.version}`)
    setError(null)
    try {
      const remaining = currentProjectActiveEntries(targetProjectId).filter(
        (e) =>
          !(
            e.resourceId === resource.resourceId &&
            e.scope === resource.scope &&
            e.version === resource.version
          ),
      )
      const res = await api.activateProjectResources({
        teamId,
        projectId: targetProjectId,
        entries: remaining,
      })
      if (!res.ok) setError(formatTeamError(t, res.code))
    } finally {
      setBusy(null)
    }
  }

  const handleWithdraw = async () => {
    const api = window.kettu?.teams
    if (!api || !withdrawing) return
    setBusy(`withdraw:${withdrawing.resourceId}`)
    setError(null)
    try {
      const withdrawalScope = withdrawing.scope === 'team' ? 'team' : 'project'
      const res = await api.withdrawResourceVersion({
        teamId,
        scope: withdrawalScope,
        ...(withdrawalScope === 'project' && (withdrawing.projectId ?? selectedProjectId)
          ? { projectId: withdrawing.projectId ?? selectedProjectId! }
          : {}),
        resourceId: withdrawing.resourceId,
        resourceScope: withdrawing.scope,
        version: withdrawing.version,
        reason: withdrawReason,
        mode: withdrawMode,
      })
      if (!res.ok) {
        setError(formatTeamError(t, res.code))
        return
      }
      setWithdrawing(null)
      setWithdrawReason('superseded')
      setWithdrawMode('block-new')
    } finally {
      setBusy(null)
    }
  }

  const loadIntoEditor = (resource: DecryptedResourceVersion) => {
    setEditingResourceId(resource.resourceId)
    setKind(resource.kind)
    setName(resource.name)
    setSummary(resource.summary ?? '')
    setBody(resource.body)
    setEditorTab('edit')
  }

  return (
    <TeamPageLayout
      glyph={StackStarIcon}
      title={`${detail.summary.name} · ${t('teamWorkspace.resources.title')}`}
      actions={
        <select
          className="yy-team-select"
          aria-label={t('teamWorkspace.resources.title')}
          value={selectedProjectId ?? ''}
          onChange={(e) => {
            setSelectedProjectId(e.target.value || null)
            setInspecting(null)
            setWithdrawing(null)
          }}
        >
          <option value="">{t('teamWorkspace.resources.scopeTeam')}</option>
          {detail.projects.map((p) => (
            <option key={p.projectId} value={p.projectId}>
              {t('teamWorkspace.resources.scopeProject', { name: p.name ?? p.code })}
            </option>
          ))}
        </select>
      }
      notice={
        <>
          <TeamConnectionNotice summary={detail.summary} />
          {isWebShrinkOnly && (
            <div className="yy-team-banner mb-4" data-tone="warn">
              <TeamIcon icon={Shield01Icon} size={16} />
              <div className="yy-team-banner__content">
                {t('teamWorkspace.common.webShrinkBanner')}
              </div>
            </div>
          )}
          {hasSecurityStopped && (
            <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.resources.markedBannerTitle')}</b>
                <span>{t('teamWorkspace.resources.markedBannerBody')}</span>
              </div>
            </div>
          )}
          {hasChainMarked && (
            <div className="yy-team-banner mb-4" data-tone="warn" role="alert">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.resources.chainMarkedBannerTitle')}</b>
                <span>{t('teamWorkspace.resources.chainMarkedBannerBody')}</span>
              </div>
            </div>
          )}
        </>
      }
      wide
    >
      {error && (
        <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
          <TeamIcon icon={Alert02Icon} size={16} />
          <div className="yy-team-banner__content">{error}</div>
        </div>
      )}

      <Head title={t('teamWorkspace.resources.publishHeading')} />
      <TeamCard>
        {isWebShrinkOnly ? (
          <TeamLine
            title={t('teamWorkspace.common.desktopOnlyTitle')}
            note={t('teamWorkspace.common.desktopOnlyBody')}
          />
        ) : !canPublishInScope ? (
          <TeamLine
            title={t('teamWorkspace.common.noPermissionTitle')}
            note={
              selectedProjectId
                ? t('teamWorkspace.common.noPermissionLead')
                : t('teamWorkspace.common.noPermissionOwnerAdmin')
            }
          />
        ) : (
          <>
            <TeamLine title={t('teamWorkspace.resources.kindLabel')}>
              <select
                className="yy-team-select"
                aria-label={t('teamWorkspace.resources.kindLabel')}
                value={kind}
                onChange={(e) => setKind(e.target.value as TeamResourceKind)}
              >
                <option value="skill">{t('teamWorkspace.resources.kindSkill')}</option>
                <option value="prompt">{t('teamWorkspace.resources.kindPrompt')}</option>
              </select>
            </TeamLine>
            <TeamLine title={t('teamWorkspace.resources.nameLabel')}>
              <input
                type="text"
                className="yy-team-input"
                aria-label={t('teamWorkspace.resources.nameLabel')}
                placeholder={t('teamWorkspace.resources.namePlaceholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </TeamLine>
            <TeamLine title={t('teamWorkspace.resources.summaryLabel')}>
              <input
                type="text"
                className="yy-team-input"
                aria-label={t('teamWorkspace.resources.summaryLabel')}
                placeholder={t('teamWorkspace.resources.summaryPlaceholder')}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </TeamLine>
            <TeamLine
              title={t('teamWorkspace.resources.bodyLabel')}
              note={t('teamWorkspace.resources.sizeMeter', { used: formatKiB(usedBytes) })}
            >
              <div className="yy-team-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorTab === 'edit'}
                  data-active={editorTab === 'edit'}
                  className="yy-team-tab"
                  onClick={() => setEditorTab('edit')}
                >
                  {t('teamWorkspace.resources.editTab')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorTab === 'preview'}
                  data-active={editorTab === 'preview'}
                  className="yy-team-tab"
                  onClick={() => setEditorTab('preview')}
                >
                  {t('teamWorkspace.resources.previewTab')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorTab === 'diff'}
                  data-active={editorTab === 'diff'}
                  className="yy-team-tab"
                  onClick={() => setEditorTab('diff')}
                >
                  {t('teamWorkspace.resources.diffTab')}
                </button>
              </div>
            </TeamLine>

            {editorTab === 'edit' && (
              <textarea
                className="yy-team-editor"
                aria-label={t('teamWorkspace.resources.bodyLabel')}
                placeholder={t('teamWorkspace.resources.bodyPlaceholder')}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            )}
            {editorTab === 'preview' && (
              <div className="yy-team-preview-box">
                {body.trim() ? body : t('teamWorkspace.resources.bodyPlaceholder')}
              </div>
            )}
            {editorTab === 'diff' && (
              <div className="yy-team-diff">
                {!previousVersion ? (
                  <div className="px-3 py-2 text-small text-(--muted)">
                    {t('teamWorkspace.resources.diffEmpty')}
                  </div>
                ) : (
                  diffLines.map((line, idx) => (
                    <div
                      key={idx}
                      className="yy-team-diff__row"
                      data-kind={
                        line.kind === 'added' ? 'add' : line.kind === 'removed' ? 'remove' : 'same'
                      }
                    >
                      <span>
                        {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
                      </span>
                      <span>{line.text}</span>
                    </div>
                  ))
                )}
              </div>
            )}

            {(overLimit || hasNul) && (
              <div className="yy-team-inline-error" role="alert">
                {t('teamWorkspace.resources.errPublishFailed')}
              </div>
            )}

            <div className="k-row">
              <div className="ui-sg-row justify-end">
                <Button
                  size="sm"
                  disabled={!canSubmitPublish}
                  icon={<TeamIcon icon={PencilEdit02Icon} size={14} />}
                  onClick={() => void handlePublish()}
                >
                  {busy === 'publish' ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    t('teamWorkspace.resources.publishBtn')
                  )}
                </Button>
              </div>
            </div>
          </>
        )}
      </TeamCard>

      {withdrawing && (
        <TeamCard className="mt-4">
          <TeamLine
            title={`${t('teamWorkspace.resources.withdrawBtn')} ${withdrawing.name} v${withdrawing.version}`}
          />
          <div className="px-4 pb-3">
            <select
              className="yy-team-select mb-3"
              aria-label={t('teamWorkspace.resources.withdrawReasonLabel')}
              value={withdrawReason}
              onChange={(e) => setWithdrawReason(e.target.value as TeamResourceWithdrawalReason)}
            >
              <option value="superseded">{t('teamWorkspace.common.reasonSuperseded')}</option>
              <option value="security">{t('teamWorkspace.common.reasonSecurity')}</option>
              <option value="policy">{t('teamWorkspace.common.reasonPolicy')}</option>
              <option value="other">{t('teamWorkspace.common.reasonOther')}</option>
            </select>
            <div className="yy-team-radio-group px-0" role="radiogroup">
              <label className="yy-team-radio-option" data-checked={withdrawMode === 'block-new'}>
                <input
                  type="radio"
                  checked={withdrawMode === 'block-new'}
                  onChange={() => setWithdrawMode('block-new')}
                />
                <span className="yy-team-radio-option__text">
                  <b>{t('teamWorkspace.resources.withdrawModeBlock')}</b>
                </span>
              </label>
              <label
                className="yy-team-radio-option"
                data-checked={withdrawMode === 'security-stop'}
              >
                <input
                  type="radio"
                  checked={withdrawMode === 'security-stop'}
                  onChange={() => setWithdrawMode('security-stop')}
                />
                <span className="yy-team-radio-option__text">
                  <b>{t('teamWorkspace.resources.withdrawModeSecurity')}</b>
                </span>
              </label>
            </div>
            <div className="yy-team-buttons justify-end">
              <Button size="sm" variant="secondary" onClick={() => setWithdrawing(null)}>
                {t('teamWorkspace.common.cancel')}
              </Button>
              <Button
                size="sm"
                disabled={away || busy !== null}
                onClick={() => void handleWithdraw()}
              >
                {t('teamWorkspace.resources.withdrawConfirm')}
              </Button>
            </div>
          </div>
        </TeamCard>
      )}

      <Head title={t('teamWorkspace.resources.listHeading')} />
      <TeamCard>
        {scopedResources.length === 0 ? (
          <TeamLine title={emptyText(t, detail.summary, 'teamWorkspace.resources.listEmpty')} />
        ) : (
          scopedResources.map((res) => {
            const activeHere = isActiveInSelectedProject(res)
            const canEditOrWithdraw = canManageResourceItem(res)
            const withdrawReasonText = res.withdrawn
              ? res.withdrawn.reason === 'superseded'
                ? t('teamWorkspace.common.reasonSuperseded')
                : res.withdrawn.reason === 'security'
                  ? t('teamWorkspace.common.reasonSecurity')
                  : res.withdrawn.reason === 'policy'
                    ? t('teamWorkspace.common.reasonPolicy')
                    : t('teamWorkspace.common.reasonOther')
              : null
            return (
              <div key={`${res.scope}:${res.resourceId}:${res.version}`} className="k-row">
                <TeamItem
                  mark={<TeamIcon icon={StackStarIcon} size={16} />}
                  name={`${res.name} ${t('teamWorkspace.resources.versionTag', { version: res.version })}`}
                  badge={
                    <span className="inline-flex items-center gap-1.5">
                      <Pill tone="neutral">
                        {res.kind === 'skill'
                          ? t('teamWorkspace.resources.kindSkill')
                          : t('teamWorkspace.resources.kindPrompt')}
                      </Pill>
                      {selectedProjectId && (
                        <Pill tone="neutral">
                          {res.scope === 'team'
                            ? t('teamWorkspace.resources.scopeBadgeTeam')
                            : t('teamWorkspace.resources.scopeBadgeProject')}
                        </Pill>
                      )}
                      {res.withdrawn ? (
                        <Pill tone="attention">
                          {res.withdrawn.mode === 'security-stop'
                            ? t('teamWorkspace.resources.badgeSecurityStop')
                            : t('teamWorkspace.resources.badgeWithdrawn')}
                        </Pill>
                      ) : activeHere ? (
                        <Pill tone="success">{t('teamWorkspace.resources.badgeActive')}</Pill>
                      ) : (
                        <Pill tone="neutral">{t('teamWorkspace.resources.badgeDraft')}</Pill>
                      )}
                    </span>
                  }
                  lines={
                    <span>
                      {res.summary ? `${res.summary} · ` : ''}
                      {formatKiB(utf8Bytes(res.body))}
                      {withdrawReasonText ? ` · ${withdrawReasonText}` : ''}
                    </span>
                  }
                >
                  <div className="yy-team-buttons">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        setInspecting((prev) =>
                          prev?.resourceId === res.resourceId && prev.version === res.version
                            ? null
                            : res,
                        )
                      }
                    >
                      {t('teamWorkspace.resources.previewTab')}
                    </Button>
                    {canEditOrWithdraw && !res.withdrawn && (
                      <Button size="sm" variant="secondary" onClick={() => loadIntoEditor(res)}>
                        {t('teamWorkspace.resources.editTab')}
                      </Button>
                    )}
                    {canManageProjectActivation &&
                      selectedProjectId &&
                      !res.withdrawn &&
                      !activeHere && (
                        <Button
                          size="sm"
                          disabled={away || busy !== null}
                          onClick={() => void handleActivate(res, selectedProjectId)}
                        >
                          {t('teamWorkspace.resources.activateBtn')}
                        </Button>
                      )}
                    {canManageProjectActivation &&
                      selectedProjectId &&
                      !res.withdrawn &&
                      activeHere && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={away || busy !== null}
                          onClick={() => void handleDeactivate(res, selectedProjectId)}
                        >
                          {t('teamWorkspace.resources.deactivateBtn')}
                        </Button>
                      )}
                    {canEditOrWithdraw && !res.withdrawn && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setWithdrawing(res)
                          setWithdrawReason('superseded')
                          setWithdrawMode('block-new')
                        }}
                      >
                        {t('teamWorkspace.resources.withdrawBtn')}
                      </Button>
                    )}
                  </div>
                </TeamItem>

                {inspecting?.resourceId === res.resourceId &&
                  inspecting.version === res.version && (
                    <div className="pb-3">
                      <div className="yy-team-preview-box">{res.body}</div>
                      <div className="px-4">
                        <details className="yy-team-details">
                          <summary>{t('teamWorkspace.common.details')}</summary>
                          <div className="yy-team-details__body">
                            {t('teamWorkspace.resources.detailIdLabel')}:{' '}
                            <TeamMono>{res.resourceId}</TeamMono> ·{' '}
                            {t('teamWorkspace.resources.detailDigestLabel')}:{' '}
                            <TeamMono>{res.digestHex.slice(0, 16)}</TeamMono>
                          </div>
                        </details>
                      </div>
                    </div>
                  )}
              </div>
            )
          })
        )}
      </TeamCard>
    </TeamPageLayout>
  )
}
