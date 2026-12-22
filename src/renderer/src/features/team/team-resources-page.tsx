// Full-page Team & Project Plain-Text Resource Publishing, Live Preview, Line Diff,
// Activation, and Withdrawal (Block-New vs Security-Stop).

import { useMemo, useState } from 'react'
import { Alert02Icon, PencilEdit02Icon, StackStarIcon } from '@hugeicons/core-free-icons'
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
import { OwnDeviceGate } from './own-device-card'
import { TeamConnectionNotice } from './team-connection'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { emptyText } from './team-status-format'
import { isTeamAway, needsTeamDevice } from './team-ui-model'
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
  const [composing, setComposing] = useState(false)
  // The resource that gets a new version; null for a new one.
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

  if (isWebShrinkOnly || needsTeamDevice(detail.summary)) {
    return (
      <TeamPageLayout
        glyph={StackStarIcon}
        title={`${detail.summary.name} · ${t('teamWorkspace.resources.title')}`}
        notice={<TeamConnectionNotice summary={detail.summary} />}
        wide
      >
        {isWebShrinkOnly ? (
          <TeamCard>
            <TeamLine
              title={t('teamWorkspace.resources.listWeb')}
              note={t('teamWorkspace.resources.listWebNote')}
            />
          </TeamCard>
        ) : (
          <OwnDeviceGate summary={detail.summary} />
        )}
      </TeamPageLayout>
    )
  }

  const isTeamManager = detail.summary.myRole === 'owner' || detail.summary.myRole === 'admin'
  const selectedProject = selectedProjectId
    ? (detail.projects.find((p) => p.projectId === selectedProjectId) ?? null)
    : null
  const isProjectLead = selectedProject?.myRole === 'lead'
  // A project's resources are its leads' to publish and use; those of the team are its managers'.
  const canPublishInScope = selectedProjectId ? isProjectLead : isTeamManager
  const canManageProjectActivation = isProjectLead
  const hasSecurityStopped = detail.resources.some((r) => r.withdrawn?.mode === 'security-stop')
  const hasChainMarked =
    detail.resources.some((r) => r.marked) ||
    detail.projects.some((p) => p.markedPublicationsCount > 0)

  const isActiveInSelectedProject = (res: DecryptedResourceVersion): boolean => {
    if (res.withdrawn !== null) return false
    if (!selectedProjectId) return res.active
    return res.activeProjectIds ? res.activeProjectIds.includes(selectedProjectId) : res.active
  }

  const canManageResourceItem = (res: DecryptedResourceVersion): boolean =>
    res.scope === 'team' ? isTeamManager : isProjectLead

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
      setComposing(false)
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

  /** Opens the form, for a new version of `resource` or for a new resource. */
  const compose = (resource: DecryptedResourceVersion | null) => {
    setEditingResourceId(resource?.resourceId ?? null)
    setKind(resource?.kind ?? 'skill')
    setName(resource?.name ?? '')
    setSummary('')
    setBody(resource?.body ?? '')
    setEditorTab('edit')
    setComposing(true)
  }

  const tab = editorTab === 'diff' && !previousVersion ? 'edit' : editorTab
  const tabButton = (id: typeof editorTab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      data-active={tab === id}
      className="yy-team-tab"
      onClick={() => setEditorTab(id)}
    >
      {label}
    </button>
  )

  const withdrawForm = (
    <div className="px-4 pb-3">
      <label className="grid justify-items-start gap-1.5">
        <span className="yy-team-status-hero__sub">
          {t('teamWorkspace.resources.withdrawReasonLabel')}
        </span>
        <select
          className="yy-team-select"
          value={withdrawReason}
          onChange={(e) => setWithdrawReason(e.target.value as TeamResourceWithdrawalReason)}
        >
          <option value="superseded">{t('teamWorkspace.common.reasonSuperseded')}</option>
          <option value="security">{t('teamWorkspace.common.reasonSecurity')}</option>
          <option value="policy">{t('teamWorkspace.common.reasonPolicy')}</option>
          <option value="other">{t('teamWorkspace.common.reasonOther')}</option>
        </select>
      </label>
      <div className="yy-team-radio-group px-0" role="radiogroup">
        {(['block-new', 'security-stop'] as const).map((mode) => (
          <label key={mode} className="yy-team-radio-option" data-checked={withdrawMode === mode}>
            <input
              type="radio"
              checked={withdrawMode === mode}
              onChange={() => setWithdrawMode(mode)}
            />
            <span className="yy-team-radio-option__text">
              <b>
                {mode === 'block-new'
                  ? t('teamWorkspace.resources.withdrawModeBlock')
                  : t('teamWorkspace.resources.withdrawModeSecurity')}
              </b>
            </span>
          </label>
        ))}
      </div>
      <div className="yy-team-buttons">
        <Button size="sm" disabled={away || busy !== null} onClick={() => void handleWithdraw()}>
          {t('teamWorkspace.resources.withdrawConfirm')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setWithdrawing(null)}>
          {t('teamWorkspace.common.cancel')}
        </Button>
      </div>
    </div>
  )

  return (
    <TeamPageLayout
      glyph={StackStarIcon}
      title={`${detail.summary.name} · ${t('teamWorkspace.resources.title')}`}
      actions={
        <>
          <select
            className="yy-team-select"
            aria-label={t('teamWorkspace.resources.scopeLabel')}
            value={selectedProjectId ?? ''}
            onChange={(e) => {
              setSelectedProjectId(e.target.value || null)
              setInspecting(null)
              setWithdrawing(null)
              setComposing(false)
            }}
          >
            <option value="">{t('teamWorkspace.resources.scopeTeam')}</option>
            {detail.projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {t('teamWorkspace.resources.scopeProject', { name: p.name ?? p.code })}
              </option>
            ))}
          </select>
          {canPublishInScope && !composing && (
            <Button
              size="sm"
              icon={<TeamIcon icon={PencilEdit02Icon} size={14} />}
              onClick={() => compose(null)}
            >
              {t('teamWorkspace.resources.newBtn')}
            </Button>
          )}
        </>
      }
      notice={
        <>
          <TeamConnectionNotice summary={detail.summary} />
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

      {composing && canPublishInScope && (
        <>
          <Head
            title={
              editingResourceId
                ? t('teamWorkspace.resources.publishNextHeading', { name })
                : t('teamWorkspace.resources.publishHeading')
            }
          />
          {/* A new form for each resource, so that the field to fill in takes the focus. */}
          <TeamCard key={editingResourceId ?? 'new'} className="mb-4">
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
                autoFocus={!editingResourceId}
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
                {tabButton('edit', t('teamWorkspace.resources.editTab'))}
                {tabButton('preview', t('teamWorkspace.resources.previewTab'))}
                {previousVersion && tabButton('diff', t('teamWorkspace.resources.diffTab'))}
              </div>
            </TeamLine>

            {tab === 'edit' && (
              <textarea
                autoFocus={Boolean(editingResourceId)}
                className="yy-team-editor"
                aria-label={t('teamWorkspace.resources.bodyLabel')}
                placeholder={t('teamWorkspace.resources.bodyPlaceholder')}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            )}
            {tab === 'preview' && (
              <div className="yy-team-preview-box">
                {body.trim() ? body : t('teamWorkspace.resources.previewEmpty')}
              </div>
            )}
            {tab === 'diff' && (
              <div className="yy-team-diff">
                {diffLines.map((line, idx) => (
                  <div
                    key={idx}
                    className="yy-team-diff__row"
                    data-kind={
                      line.kind === 'added' ? 'add' : line.kind === 'removed' ? 'remove' : 'same'
                    }
                  >
                    <span>{line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}</span>
                    <span>{line.text}</span>
                  </div>
                ))}
              </div>
            )}

            {(overLimit || hasNul) && (
              <div className="yy-team-inline-error" role="alert">
                {t('teamWorkspace.resources.errPublishFailed')}
              </div>
            )}

            <div className="k-row">
              <div className="ui-sg-row justify-end">
                <div className="yy-team-buttons">
                  <Button size="sm" variant="secondary" onClick={() => setComposing(false)}>
                    {t('teamWorkspace.common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!canSubmitPublish}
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
            </div>
          </TeamCard>
        </>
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
                      <Button size="sm" variant="secondary" onClick={() => compose(res)}>
                        {t('teamWorkspace.resources.editTab')}
                      </Button>
                    )}
                    {canManageProjectActivation && selectedProjectId && !res.withdrawn && (
                      <Button
                        size="sm"
                        variant={activeHere ? 'secondary' : 'primary'}
                        disabled={away || busy !== null}
                        onClick={() =>
                          void (activeHere
                            ? handleDeactivate(res, selectedProjectId)
                            : handleActivate(res, selectedProjectId))
                        }
                      >
                        {activeHere
                          ? t('teamWorkspace.resources.deactivateBtn')
                          : t('teamWorkspace.resources.activateBtn')}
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
                {withdrawing?.scope === res.scope &&
                  withdrawing.resourceId === res.resourceId &&
                  withdrawing.version === res.version &&
                  withdrawForm}
              </div>
            )
          })
        )}
      </TeamCard>
      {!canPublishInScope ? (
        <p className="yy-team-status-hero__sub mt-3">
          {selectedProjectId
            ? t('teamWorkspace.resources.askLead')
            : t('teamWorkspace.resources.askManager')}
        </p>
      ) : (
        !selectedProjectId &&
        detail.projects.some((p) => p.myRole === 'lead') && (
          <p className="yy-team-status-hero__sub mt-3">
            {t('teamWorkspace.resources.activateHint')}
          </p>
        )
      )}
    </TeamPageLayout>
  )
}
