// Full-page Team & Project Plain-Text Resource Publishing, Live Preview, Line Diff,
// Activation, and Withdrawal (Block-New vs Security-Stop).

import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Alert02Icon, PencilEdit02Icon, StackStarIcon } from '@hugeicons/core-free-icons'
import {
  diffPlainTextLines,
  needsResourceDraftReview,
  type DecryptedResourceVersion,
  type TeamActionResult,
  type TeamDetailSnapshot,
  type TeamResourceKind,
  type TeamResourceWithdrawalMode,
  type TeamResourceWithdrawalReason,
  type TeamRestoredList,
  type TeamsApi,
} from '@shared/teams'
import { randomId } from '@shared/random-id'
import { Spinner } from '@renderer/components/ui/spinner'
import { mediumAgo, storageBytes } from '@renderer/lib/format'
import { isWeb } from '@renderer/lib/platform'
import { useNow } from '@renderer/lib/use-now'
import { useIsWebShrinkOnly, useTeamDetail, useTeamsStore } from '@renderer/stores/teams'
import { ResourceActions } from './use-resource'
import { OwnDeviceGate } from './own-device-card'
import { useTeamDraft } from './use-team-draft'
import { TeamDraftNotice } from './team-draft-notice'
import { TeamConnectionNotice } from './team-connection'
import { TeamPausedNotice } from './team-notices'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { emptyText } from './team-status-format'
import { isTeamAway, needsTeamDevice } from './team-ui-model'
import {
  Button,
  GroupNote,
  Head,
  Pill,
  SetInput,
  SettingSelect,
  TeamCard,
  TeamCardSkeleton,
  TeamFacts,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMono,
  TeamPageLayout,
  TeamQuiet,
} from './team-parts'

const MAX_PLAIN_TEXT_BYTES = 256 * 1024

export interface TeamResourcesPageProps {
  teamId: string
  initialProjectId?: string | null
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

export default function TeamResourcesPage(props: TeamResourcesPageProps) {
  const detail = useTeamDetail(props.teamId)
  // An open editor, including the version it started from, belongs to this account alone.
  const key = JSON.stringify([
    props.teamId,
    detail?.summary.instanceId,
    detail?.summary.myAccountId,
  ])
  return <Resources key={key} {...props} detail={detail} />
}

function Resources({
  teamId,
  initialProjectId,
  detail,
}: TeamResourcesPageProps & { detail: TeamDetailSnapshot | null }) {
  const loaded = useTeamsStore((s) => s.loaded)
  const { t } = useTeamWorkspaceText(detail?.summary.company === false)
  const isWebShrinkOnly = useIsWebShrinkOnly() || isWeb
  const now = useNow()

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    initialProjectId ?? null,
  )
  // Undefined closes the editor. Null starts a new publication.
  const [source, setSource] = useState<DecryptedResourceVersion | null>()
  const composing = source !== undefined
  const editingResourceId = source?.resourceId
  const writable =
    detail?.summary.myDeviceStatus === 'approved' &&
    !detail.summary.deviceNotAllowed &&
    !detail.summary.removedInfo &&
    detail.summary.connection !== 'signed-out'
  const isTeamManager =
    writable && (detail.summary.myRole === 'owner' || detail.summary.myRole === 'admin')
  const selectedProject = selectedProjectId
    ? (detail?.projects.find((p) => p.projectId === selectedProjectId) ?? null)
    : null
  const isProjectLead = writable && selectedProject?.myRole === 'lead'
  const canPublishInScope = selectedProjectId ? isProjectLead : isTeamManager
  const draft = useTeamDraft(
    composing && !isWebShrinkOnly && detail && canPublishInScope
      ? {
          form: 'resource',
          instanceId: detail.summary.instanceId,
          myAccountId: detail.summary.myAccountId,
          teamId,
          projectId: selectedProjectId ?? undefined,
          resourceId: editingResourceId,
        }
      : null,
    {
      name: source?.name ?? '',
      kind: source?.kind ?? 'skill',
      summary: '',
      body: source?.body ?? '',
      ...(source && { base: { version: source.version, digestHex: source.digestHex } }),
    },
  )
  const { name, summary = '', body = '', kind = 'skill' } = draft.values
  const [review, setReview] = useState<{
    source: DecryptedResourceVersion
    saved: typeof draft.saved
  }>()
  const reviewed = source && source === review?.source && draft.saved === review.saved
  const needsReview =
    source && draft.saved && !reviewed && needsResourceDraftReview(draft.saved, source)
  const showReview = needsReview && (!draft.issue || draft.issue === 'review')
  const [editorTab, setEditorTab] = useState<'edit' | 'preview' | 'diff'>()
  const editorId = useId()
  const tabList = useRef<HTMLDivElement>(null)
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
      ? scopedResources
          .filter((r) => r.resourceId === editingResourceId && r.scope === source?.scope)
          .sort((a, b) => b.version - a.version)[0]
      : scopedResources.find((r) => r.name.trim().toLowerCase() === name.trim().toLowerCase())
    return match ?? null
  }, [editingResourceId, name, scopedResources, source])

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
        notice={<TeamConnectionNotice summary={detail.summary} showsSaved={false} />}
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
          <OwnDeviceGate detail={detail} />
        )}
      </TeamPageLayout>
    )
  }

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

  // A paused scope refuses all that signs for it, and nothing in it counts as on meanwhile.
  const paused =
    detail.summary.lockState.level !== 'none' ||
    (selectedProject !== null && selectedProject.lockState.level !== 'none')
  const blocked = paused || isTeamAway(detail.summary)
  const republishList =
    canPublishInScope && detail.summary.myDeviceStatus === 'approved'
      ? window.kettu?.teams?.republishRestoredList
      : undefined
  const listBlocked =
    blocked ||
    selectedProject?.writesPaused ||
    detail.summary.rekeyPending ||
    detail.summary.restoreReplayMode ||
    detail.summary.deviceNotAllowed ||
    busy !== null
  const usedBytes = utf8Bytes(body)
  const overLimit = usedBytes > MAX_PLAIN_TEXT_BYTES
  const hasNul = body.includes('\0')
  const canSubmitPublish =
    canPublishInScope &&
    !draft.loading &&
    !needsReview &&
    !blocked &&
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
      // A write may have merged changes from another window. Show those fields
      // before sending the full form, then check the publication it was based on.
      const checkId = randomId()
      if (!(await draft.check(checkId))) {
        setEditorTab(undefined)
        return
      }
      if (source) {
        const snapshot = api.snapshot ? await api.snapshot() : useTeamsStore.getState().snapshot
        const current = snapshot?.byTeamId[teamId]
        const latest = current?.resources
          .filter(
            (r) =>
              r.resourceId === source.resourceId &&
              r.scope === source.scope &&
              r.projectId === source.projectId,
          )
          .sort((a, b) => b.version - a.version)[0]
        if (
          !latest ||
          latest.withdrawn ||
          current?.summary.myAccountId !== detail.summary.myAccountId ||
          current.summary.instanceId !== detail.summary.instanceId
        ) {
          setError(t('teamWorkspace.draft.refresh'))
          return
        }
        if (latest.version !== source.version || latest.digestHex !== source.digestHex) {
          // Keep local edits. Adopt only changes to fields the user left alone.
          const changedBody = body !== source.body && body !== latest.body
          draft.change({
            name: name === source.name ? latest.name : name,
            body: body === source.body ? latest.body : body,
          })
          setSource(latest)
          setEditorTab(changedBody ? 'diff' : 'edit')
          setError(t('teamWorkspace.draft.newVersion'))
          return
        }
      }
      const res = await api.publishResourceVersion({
        teamId,
        checkId,
        ...(reviewed && { reviewed: { version: source.version, digestHex: source.digestHex } }),
        scope: selectedProjectId ? 'project' : 'team',
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
        ...(editingResourceId ? { resourceId: editingResourceId } : {}),
        kind,
        name: name.trim(),
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        body,
      })
      if (!res.ok) {
        setError(
          res.message === 'version_conflict'
            ? t('teamWorkspace.draft.refresh')
            : formatTeamError(t, res),
        )
        return
      }
      draft.discard()
      setSource(undefined)
    } catch {
      setError(formatTeamError(t, 'service'))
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
      if (!res.ok) setError(formatTeamError(t, res))
    } catch {
      setError(formatTeamError(t, 'service'))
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
      if (!res.ok) setError(formatTeamError(t, res))
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const handleWithdraw = async () => {
    const api = window.kettu?.teams
    if (!api || !withdrawing || !canManageResourceItem(withdrawing)) return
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
        setError(formatTeamError(t, res))
        return
      }
      setWithdrawing(null)
      setWithdrawReason('superseded')
      setWithdrawMode('block-new')
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  /** Opens the form, for a new version of `resource` or for a new resource. */
  const compose = (resource: DecryptedResourceVersion | null) => {
    setError(null)
    // A team resource shown inside a project still belongs to the team.
    if (resource?.scope === 'team' && selectedProjectId) {
      setSelectedProjectId(null)
      setInspecting(null)
      setWithdrawing(null)
    }
    setReview(undefined)
    setEditorTab(undefined)
    setSource(resource)
  }

  const tab =
    editorTab === 'diff' && !previousVersion
      ? 'edit'
      : (editorTab ?? (showReview ? 'diff' : 'edit'))
  const tabs: { id: NonNullable<typeof editorTab>; label: string }[] = [
    { id: 'edit', label: t('teamWorkspace.resources.editTab') },
    { id: 'preview', label: t('teamWorkspace.resources.previewTab') },
  ]
  if (previousVersion) tabs.push({ id: 'diff', label: t('teamWorkspace.resources.diffTab') })
  const panelClass =
    tab === 'preview' ? 'yy-team-preview-box' : tab === 'diff' ? 'yy-team-diff' : undefined
  const moveTab = (event: KeyboardEvent, index: number) => {
    // Both the positions read aloud and the wrap point follow the tabs actually shown.
    const count = tabs.length
    let next: number
    if (event.key === 'ArrowRight') next = (index + 1) % count
    else if (event.key === 'ArrowLeft') next = (index + count - 1) % count
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = count - 1
    else return
    event.preventDefault()
    setEditorTab(tabs[next]!.id)
    tabList.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }

  const withdrawForm = (
    <div className="grid gap-3 pr-3 pb-3 pl-4">
      <div className="grid justify-items-start gap-1.5">
        <span className="yy-team-status-hero__sub">
          {t('teamWorkspace.resources.withdrawReasonLabel')}
        </span>
        <SettingSelect
          align="start"
          className="k-select--wide"
          label={t('teamWorkspace.resources.withdrawReasonLabel')}
          disabled={busy !== null}
          value={withdrawReason}
          options={[
            { value: 'superseded', label: t('teamWorkspace.common.reasonSuperseded') },
            { value: 'security', label: t('teamWorkspace.common.reasonSecurity') },
            { value: 'policy', label: t('teamWorkspace.common.reasonPolicy') },
            { value: 'other', label: t('teamWorkspace.common.reasonOther') },
          ]}
          onChange={setWithdrawReason}
        />
      </div>
      <div className="yy-team-radio-group p-0!" role="radiogroup">
        {(['block-new', 'security-stop'] as const).map((mode) => (
          <label
            key={mode}
            className="yy-team-radio-option"
            data-disabled={busy !== null}
            data-checked={withdrawMode === mode}
          >
            <input
              type="radio"
              disabled={busy !== null}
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
      <div className="yy-team-buttons justify-end">
        <Button
          size="sm"
          variant="secondary"
          disabled={busy !== null}
          onClick={() => setWithdrawing(null)}
        >
          {t('teamWorkspace.common.cancel')}
        </Button>
        <Button size="sm" disabled={blocked || busy !== null} onClick={() => void handleWithdraw()}>
          {t('teamWorkspace.resources.withdrawConfirm')}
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
          <SettingSelect
            label={t('teamWorkspace.resources.scopeLabel')}
            value={selectedProjectId ?? ''}
            disabled={busy !== null}
            options={[
              { value: '', label: t('teamWorkspace.resources.scopeTeam') },
              ...detail.projects.map((p) => ({
                value: p.projectId,
                label: t('teamWorkspace.resources.scopeProject', { name: p.name ?? p.code }),
              })),
            ]}
            onChange={(value) => {
              setSelectedProjectId(value || null)
              setInspecting(null)
              setWithdrawing(null)
              setSource(undefined)
            }}
          />
          {canPublishInScope && !composing && (
            <Button
              size="sm"
              disabled={blocked}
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
          <TeamPausedNotice summary={detail.summary} />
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
          {showReview && source && (
            <div className="yy-team-banner mb-4" data-tone="warn" role="alert">
              <div className="yy-team-banner__content">
                {t('teamWorkspace.draft.compareVersion')}
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (tab !== 'diff') setEditorTab('diff')
                  else setReview({ source, saved: draft.saved })
                }}
              >
                {t(
                  tab === 'diff'
                    ? 'teamWorkspace.draft.confirmVersion'
                    : 'teamWorkspace.resources.diffTab',
                )}
              </Button>
            </div>
          )}
          {!(needsReview && draft.issue === 'review') && <TeamDraftNotice draft={draft} />}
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
              {editingResourceId ? (
                // The server keeps the kind of the first version.
                <span className="yy-team-val">
                  {kind === 'skill'
                    ? t('teamWorkspace.resources.kindSkill')
                    : t('teamWorkspace.resources.kindPrompt')}
                </span>
              ) : (
                <SettingSelect
                  label={t('teamWorkspace.resources.kindLabel')}
                  value={kind}
                  options={[
                    { value: 'skill', label: t('teamWorkspace.resources.kindSkill') },
                    { value: 'prompt', label: t('teamWorkspace.resources.kindPrompt') },
                  ]}
                  disabled={busy === 'publish' || busy === 'discard'}
                  onChange={(kind: TeamResourceKind) => draft.change({ kind })}
                />
              )}
            </TeamLine>
            <TeamLine title={t('teamWorkspace.resources.nameLabel')}>
              <SetInput
                type="text"
                autoFocus={!editingResourceId}
                aria-label={t('teamWorkspace.resources.nameLabel')}
                placeholder={t('teamWorkspace.resources.namePlaceholder')}
                value={name}
                disabled={busy === 'publish' || busy === 'discard'}
                onChange={(e) => draft.change({ name: e.target.value })}
              />
            </TeamLine>
            <TeamLine title={t('teamWorkspace.resources.summaryLabel')}>
              <SetInput
                type="text"
                aria-label={t('teamWorkspace.resources.summaryLabel')}
                placeholder={t('teamWorkspace.resources.summaryPlaceholder')}
                value={summary}
                disabled={busy === 'publish' || busy === 'discard'}
                onChange={(e) => draft.change({ summary: e.target.value })}
              />
            </TeamLine>
            <TeamLine
              title={t('teamWorkspace.resources.bodyLabel')}
              note={t('teamWorkspace.resources.sizeMeter', {
                used: storageBytes(usedBytes),
                limit: storageBytes(MAX_PLAIN_TEXT_BYTES),
              })}
            >
              <div
                ref={tabList}
                className="yy-team-tabs"
                role="tablist"
                aria-label={t('teamWorkspace.resources.bodyLabel')}
              >
                {tabs.map(({ id, label }, index) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`${editorId}-${id}`}
                    aria-controls={`${editorId}-panel`}
                    aria-selected={tab === id}
                    aria-posinset={index + 1}
                    aria-setsize={tabs.length}
                    tabIndex={tab === id ? 0 : -1}
                    data-active={tab === id}
                    className="yy-team-tab"
                    onClick={() => setEditorTab(id)}
                    onKeyDown={(event) => moveTab(event, index)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </TeamLine>

            <div
              role="tabpanel"
              id={`${editorId}-panel`}
              aria-labelledby={`${editorId}-${tab}`}
              tabIndex={tab === 'edit' ? undefined : 0}
              className={panelClass}
            >
              {/* Remounting the editor would steal focus from the selected tab. */}
              <textarea
                hidden={tab !== 'edit'}
                autoFocus={Boolean(editingResourceId)}
                className="yy-team-editor"
                aria-label={t('teamWorkspace.resources.bodyLabel')}
                placeholder={t('teamWorkspace.resources.bodyPlaceholder')}
                value={body}
                disabled={busy === 'publish' || busy === 'discard'}
                onChange={(e) => draft.change({ body: e.target.value })}
              />
              {tab === 'preview' &&
                (body.trim() ? body : t('teamWorkspace.resources.previewEmpty'))}
              {tab === 'diff' &&
                diffLines.map((line, idx) => (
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

            {(overLimit || hasNul) && (
              <div className="yy-team-inline-error" role="alert">
                {t('teamWorkspace.resources.errPublishFailed', {
                  limit: storageBytes(MAX_PLAIN_TEXT_BYTES),
                })}
              </div>
            )}

            <div className="yy-team-buttons justify-end pr-3 pb-3 pl-4">
              <Button
                size="sm"
                variant="secondary"
                disabled={busy === 'publish' || busy === 'discard'}
                onClick={async () => {
                  setBusy('discard')
                  if (await draft.cancel()) setSource(undefined)
                  setBusy(null)
                }}
              >
                {t('teamWorkspace.common.cancel')}
              </Button>
              <Button size="sm" disabled={!canSubmitPublish} onClick={() => void handlePublish()}>
                {busy === 'publish' ? (
                  <Spinner className="size-3.5" />
                ) : (
                  t('teamWorkspace.resources.publishBtn')
                )}
              </Button>
            </div>
          </TeamCard>
        </>
      )}

      <Head title={t('teamWorkspace.resources.listHeading')} />
      <TeamCard>
        {republishList &&
          detail.restoredLists
            ?.filter((list) => list.projectId === selectedProjectId)
            .map((list) => (
              // A new account, scope or version needs its own attempt and confirmation.
              <RestoredListRow
                key={JSON.stringify([
                  detail.summary.instanceId,
                  detail.summary.myAccountId,
                  teamId,
                  list.projectId,
                  list.kind,
                  list.publishedVersion,
                ])}
                teamId={teamId}
                list={list}
                republish={republishList}
                blocked={listBlocked}
                busy={busy === list.kind}
                setBusy={(action) => {
                  setBusy(action)
                  if (action) setError(null)
                }}
              />
            ))}
        {scopedResources.length === 0 ? (
          <TeamQuiet text={emptyText(t, detail.summary, 'teamWorkspace.resources.listEmpty')} />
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
                        <Pill tone="warning">
                          {res.withdrawn.mode === 'security-stop'
                            ? t('teamWorkspace.resources.badgeSecurityStop')
                            : t('teamWorkspace.resources.badgeWithdrawn')}
                        </Pill>
                      ) : activeHere ? (
                        <Pill tone="success">{t('teamWorkspace.resources.badgeActive')}</Pill>
                      ) : (
                        !paused && (
                          <Pill tone="neutral">{t('teamWorkspace.resources.badgeDraft')}</Pill>
                        )
                      )}
                    </span>
                  }
                  lines={
                    <TeamFacts
                      items={[
                        res.summary,
                        t('teamWorkspace.resources.publishedAgo', {
                          ago: mediumAgo(Date.parse(res.createdAt), now),
                        }),
                        withdrawReasonText,
                      ]}
                    />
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
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={blocked || busy === 'publish' || busy === 'discard'}
                        onClick={() => compose(res)}
                      >
                        {t('teamWorkspace.resources.editTab')}
                      </Button>
                    )}
                    {canManageProjectActivation && selectedProjectId && !res.withdrawn && (
                      <Button
                        size="sm"
                        variant={activeHere ? 'secondary' : 'primary'}
                        disabled={blocked || busy !== null}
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
                        disabled={blocked || busy !== null}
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
                      <ResourceActions
                        detail={detail}
                        projectId={selectedProjectId}
                        resource={res}
                      />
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
                {canEditOrWithdraw &&
                  withdrawing?.scope === res.scope &&
                  withdrawing.resourceId === res.resourceId &&
                  withdrawing.version === res.version &&
                  withdrawForm}
              </div>
            )
          })
        )}
      </TeamCard>
      {!canPublishInScope ? (
        <GroupNote>
          {selectedProjectId
            ? t('teamWorkspace.resources.askLead')
            : t('teamWorkspace.resources.askManager')}
        </GroupNote>
      ) : (
        !selectedProjectId &&
        detail.projects.some((p) => p.myRole === 'lead') && (
          <GroupNote>{t('teamWorkspace.resources.activateHint')}</GroupNote>
        )
      )}
    </TeamPageLayout>
  )
}

function RestoredListRow({
  teamId,
  list: { projectId, kind, publishedVersion },
  republish,
  blocked,
  busy,
  setBusy,
}: {
  teamId: string
  list: TeamRestoredList
  republish: NonNullable<TeamsApi['republishRestoredList']>
  blocked: boolean
  busy: boolean
  setBusy: (key: string | null) => void
}) {
  const { t } = useTeamWorkspaceText()
  const [failure, setFailure] = useState<Extract<TeamActionResult, { ok: false }> | null>(null)
  const [confirming, setConfirming] = useState(false)
  const sending = useRef(false)
  const rebuild = window.kettu?.teams?.rebuildRestoredList
  const offer =
    failure?.code === 'list_original_needed' &&
    rebuild &&
    publishedVersion !== undefined &&
    Number.isSafeInteger(publishedVersion) &&
    publishedVersion > 0
      ? {
          version: publishedVersion,
          send: () => rebuild(teamId, projectId, kind, publishedVersion),
        }
      : null

  // Only the main process has the full list, including entries no longer shown here.
  const submit = async (send: () => Promise<TeamActionResult>) => {
    if (blocked || sending.current) return
    sending.current = true
    setBusy(kind)
    setFailure(null)
    setConfirming(false)
    try {
      const res = await send()
      if (!res.ok) setFailure(res)
    } catch {
      setFailure({ ok: false, code: 'service' })
    } finally {
      sending.current = false
      setBusy(null)
    }
  }

  return (
    <>
      <TeamLine title={t(`teamWorkspace.restore.${kind}`)}>
        <Button
          size="sm"
          disabled={blocked || (confirming && !!offer)}
          loading={busy}
          onClick={() => void submit(() => republish(teamId, projectId, kind))}
        >
          {t('teamWorkspace.resources.republishList')}
        </Button>
      </TeamLine>
      {failure && (
        <div className="yy-team-banner" data-tone="warn" role="alert">
          <div className="yy-team-banner__content">
            {confirming && offer
              ? t('teamWorkspace.resources.rebuildListWarning', { version: offer.version })
              : formatTeamError(t, failure)}
          </div>
          {offer && (
            <div className="yy-team-buttons">
              {confirming ? (
                <>
                  <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>
                    {t('teamWorkspace.common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={blocked}
                    onClick={() => void submit(offer.send)}
                  >
                    {t('teamWorkspace.resources.rebuildListConfirm')}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={blocked}
                  onClick={() => setConfirming(true)}
                >
                  {t('teamWorkspace.resources.rebuildList')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  )
}
