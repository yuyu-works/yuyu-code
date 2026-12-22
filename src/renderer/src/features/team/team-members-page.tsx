// Full-page Team Members, Pending Device Approvals (QR / Link / 3-group SAS with zero skip),
// Invitations (4-part native + 1-part web), and Post-Removal Checklist (Frames A3 & B6).

import { useState } from 'react'
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Copy01Icon,
  Link01Icon,
  RefreshIcon,
  SecurityCheckIcon,
  Shield01Icon,
  Tick02Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import type { TeamEnrollmentRequestView, TeamPostRemovalChecklist } from '@shared/teams'
import { isWeb } from '@renderer/lib/platform'
import {
  syncSingleTeam,
  useIsWebShrinkOnly,
  useTeamDetail,
  useTeamsStore,
} from '@renderer/stores/teams'
import { openTeamDevices } from '@renderer/stores/view'
import { TeamConnectionNotice } from './team-connection'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { emptyText } from './team-status-format'
import { isTeamAway, sasGroupsComplete } from './team-ui-model'
import {
  Button,
  Head,
  Pill,
  TeamCard,
  TeamCardSkeleton,
  TeamFace,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMono,
  TeamPageLayout,
} from './team-parts'

export interface TeamMembersPageProps {
  teamId: string
}

export default function TeamMembersPage({ teamId }: TeamMembersPageProps) {
  const { t } = useTeamWorkspaceText()
  const loaded = useTeamsStore((s) => s.loaded)
  const syncing = useTeamsStore((s) => s.syncing)
  const detail = useTeamDetail(teamId)
  const isWebShrinkOnly = useIsWebShrinkOnly() || isWeb

  const [inviteTargetAccountId, setInviteTargetAccountId] = useState('')
  const [inviteProjectId, setInviteProjectId] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  // SAS 3-group verification inputs per pending request (never skippable).
  const [sasInputs, setSasInputs] = useState<Record<string, [string, string, string]>>({})
  const [qrInputs, setQrInputs] = useState<Record<string, string>>({})
  const [lastLeadPrompt, setLastLeadPrompt] = useState<{
    accountId: string
    name: string
    action: 'remove' | 'suspend'
    projectCount: number
  } | null>(null)
  const [activeChecklist, setActiveChecklist] = useState<TeamPostRemovalChecklist | null>(null)

  if (!loaded) {
    return (
      <TeamPageLayout glyph={UserGroupIcon} title={t('teamWorkspace.members.title')}>
        <TeamCardSkeleton rows={4} />
      </TeamPageLayout>
    )
  }

  if (!detail) {
    return (
      <TeamPageLayout glyph={UserGroupIcon} title={t('teamWorkspace.members.title')}>
        <TeamCard>
          <div className="yy-team-status-hero">
            <p className="yy-team-status-hero__body">{t('teamWorkspace.common.emptyNoTeam')}</p>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  const away = isTeamAway(detail.summary)
  const isOwner = detail.summary.myRole === 'owner'
  const canManage = isOwner || detail.summary.myRole === 'admin'
  const canEscalate = !isWebShrinkOnly && canManage && detail.summary.myDeviceStatus === 'approved'
  const leadProjects = detail.projects.filter((p) => p.myRole === 'lead')

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(key)
      window.setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1800)
    } catch {
      // Ignore clipboard failures.
    }
  }

  const handleStartSas = async (req: TeamEnrollmentRequestView) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusyKey(`sas-start:${req.requestId}`)
    setError(null)
    try {
      const res = await api.startSasChallenge(teamId, req.requestId)
      if (!res.ok) setError(formatTeamError(t, res.code))
    } finally {
      setBusyKey(null)
    }
  }

  const handleApproveRequest = async (
    req: TeamEnrollmentRequestView,
    method: 'own-qr' | 'own-sas' | 'invite-link' | 'admin-sas',
  ) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusyKey(`approve:${req.requestId}`)
    setError(null)
    try {
      const groups = sasInputs[req.requestId] ?? ['', '', '']
      const res = await api.approveDeviceRequest({
        teamId,
        requestId: req.requestId,
        method,
        ...(method === 'own-qr'
          ? { scannedQrPayload: (qrInputs[req.requestId] ?? '').trim() }
          : {}),
        ...(method === 'admin-sas' || method === 'own-sas'
          ? { confirmedSafetyCodeGroups: groups.map((g) => g.trim()) }
          : {}),
      })
      if (res.ok) return
      const other =
        res.code === 'wrong_device_code'
          ? detail.enrollmentRequests.find((r) => r.requestId === res.requestId)
          : undefined
      if (!other) {
        setError(formatTeamError(t, res.code))
        return
      }
      setQrInputs((prev) => ({
        ...prev,
        [req.requestId]: '',
        [other.requestId]: prev[req.requestId] ?? '',
      }))
      setError(
        t('teamWorkspace.members.wrongDeviceMoved', {
          fingerprint: other.fingerprint.split(' ').slice(0, 2).join(' '),
        }),
      )
    } finally {
      setBusyKey(null)
    }
  }

  const handleCreateInvite = async () => {
    const api = window.kettu?.teams
    if (!api || !canEscalate) return
    const targetId = inviteTargetAccountId.trim().toLowerCase()
    if (
      targetId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(targetId)
    ) {
      setError(formatTeamError(t, 'validation'))
      return
    }
    setBusyKey('invite-create')
    setError(null)
    try {
      const res = await api.createInvite({
        teamId,
        ...(targetId ? { targetAccountId: targetId } : {}),
        ...(inviteProjectId ? { projectId: inviteProjectId } : {}),
      })
      if (!res.ok) {
        setError(formatTeamError(t, res.code))
      } else {
        setInviteTargetAccountId('')
        setInviteProjectId('')
      }
    } finally {
      setBusyKey(null)
    }
  }

  const handleRevokeInvite = async (inviteId: string) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusyKey(`invite-revoke:${inviteId}`)
    setError(null)
    try {
      const res = await api.revokeInvite(teamId, inviteId)
      if (!res.ok) setError(formatTeamError(t, res.code))
    } finally {
      setBusyKey(null)
    }
  }

  const handleChangeRole = async (accountId: string, newRole: 'admin' | 'member') => {
    const api = window.kettu?.teams
    if (!api || !canEscalate) return
    setBusyKey(`role:${accountId}`)
    setError(null)
    try {
      const res = await api.changeMemberRole(teamId, accountId, newRole)
      if (!res.ok) setError(formatTeamError(t, res.code))
    } finally {
      setBusyKey(null)
    }
  }

  const handleRemoveOrSuspend = async (
    accountId: string,
    name: string,
    action: 'remove' | 'suspend',
    force = false,
  ) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusyKey(`${action}:${accountId}`)
    setError(null)
    try {
      const res = await api.removeOrSuspendMember({ teamId, accountId, action, force })
      if (!res.ok) {
        if (res.code === 'last_lead') {
          setLastLeadPrompt({
            accountId,
            name,
            action,
            projectCount: res.projectIds?.length ?? 1,
          })
        } else {
          setError(formatTeamError(t, res.code))
        }
        return
      }
      setLastLeadPrompt(null)
      if (res.data) setActiveChecklist(res.data)
    } finally {
      setBusyKey(null)
    }
  }

  const handleToggleChecklist = async (memberAccountId: string, itemId: string) => {
    const api = window.kettu?.teams
    if (!api) return
    await api.togglePostRemovalExternalItem(teamId, memberAccountId, itemId)
  }

  const latestChecklist =
    (activeChecklist &&
      detail.postRemovalChecklists.find(
        (c) => c.memberAccountId === activeChecklist.memberAccountId,
      )) ||
    activeChecklist ||
    detail.postRemovalChecklists[0] ||
    null

  const roleLabel = (role: string) => {
    if (role === 'owner') return t('teamWorkspace.common.roleOwner')
    if (role === 'admin') return t('teamWorkspace.common.roleAdmin')
    return t('teamWorkspace.common.roleMember')
  }

  const memberStatusPill = (status: string) => {
    if (status === 'suspended') {
      return <Pill tone="attention">{t('teamWorkspace.common.statusSuspended')}</Pill>
    }
    if (status === 'waiting-key' || status === 'pending-confirm') {
      return <Pill tone="neutral">{t('teamWorkspace.common.statusPending')}</Pill>
    }
    if (status === 'removed') {
      return <Pill tone="neutral">{t('teamWorkspace.common.statusRemoved')}</Pill>
    }
    return <Pill tone="success">{t('teamWorkspace.common.statusActive')}</Pill>
  }

  return (
    <TeamPageLayout
      glyph={UserGroupIcon}
      title={`${detail.summary.name} · ${t('teamWorkspace.members.title')}`}
      state={
        detail.summary.pendingApprovalsCount > 0 ? (
          <span>
            {t('teamWorkspace.nav.pendingApprovals', {
              count: detail.summary.pendingApprovalsCount,
            })}
          </span>
        ) : undefined
      }
      tone={detail.summary.pendingApprovalsCount > 0 ? 'warn' : undefined}
      actions={
        <Button
          size="sm"
          variant="secondary"
          disabled={syncing}
          icon={<TeamIcon icon={RefreshIcon} size={14} />}
          onClick={() => void syncSingleTeam(detail.summary.instanceId, teamId)}
        >
          {t('teamWorkspace.common.refresh')}
        </Button>
      }
      notice={
        <>
          <TeamConnectionNotice summary={detail.summary} />
          {isWebShrinkOnly ? (
            <div className="yy-team-banner mb-4" data-tone="warn">
              <TeamIcon icon={Shield01Icon} size={16} />
              <div className="yy-team-banner__content">
                {t('teamWorkspace.common.webShrinkBanner')}
              </div>
            </div>
          ) : detail.summary.myDeviceStatus !== 'approved' ? (
            <div className="yy-team-banner mb-4" data-tone="warn">
              <TeamIcon icon={SecurityCheckIcon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.devices.thisDeviceNotEnrolled')}</b>
                <div>
                  <Button size="sm" variant="secondary" onClick={() => openTeamDevices(teamId)}>
                    {t('teamWorkspace.nav.devices')}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </>
      }
      wide
    >
      {detail.companyRecoveryNotice && (
        <div className="yy-team-banner mb-4" data-tone="warn" role="alert">
          <TeamIcon icon={Shield01Icon} size={16} />
          <div className="yy-team-banner__content">
            <b>{t('teamWorkspace.members.companyRecoveryNoticeTitle')}</b>
            <span>
              {t('teamWorkspace.members.companyRecoveryNoticeBody', {
                from: detail.companyRecoveryNotice.fromOwnerName,
                to: detail.companyRecoveryNotice.toOwnerName,
              })}
            </span>
          </div>
        </div>
      )}

      {detail.summary.deviceResetNotices.map((notice) => (
        <div key={notice.accountId} className="yy-team-banner mb-4" data-tone="warn" role="status">
          <TeamIcon icon={SecurityCheckIcon} size={16} />
          <div className="yy-team-banner__content">
            <b>{t('teamWorkspace.members.deviceResetNoticeTitle', { name: notice.displayName })}</b>
            <span>
              {t('teamWorkspace.members.deviceResetNoticeBody', { name: notice.displayName })}
            </span>
          </div>
        </div>
      ))}

      {error && (
        <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
          <TeamIcon icon={Alert02Icon} size={16} />
          <div className="yy-team-banner__content">{error}</div>
        </div>
      )}

      {lastLeadPrompt && (
        <div className="yy-team-banner mb-4" data-tone="warn" role="alert">
          <TeamIcon icon={Alert02Icon} size={16} />
          <div className="yy-team-banner__content">
            <b>
              {isOwner
                ? t('teamWorkspace.members.lastLeadWarn', { count: lastLeadPrompt.projectCount })
                : t('teamWorkspace.members.lastLeadAdminNote', {
                    count: lastLeadPrompt.projectCount,
                  })}
            </b>
            <div className="yy-team-buttons mt-1">
              {isOwner && (
                <Button
                  size="sm"
                  disabled={away}
                  onClick={() =>
                    void handleRemoveOrSuspend(
                      lastLeadPrompt.accountId,
                      lastLeadPrompt.name,
                      lastLeadPrompt.action,
                      true,
                    )
                  }
                >
                  {t('teamWorkspace.members.forceRemove')}
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => setLastLeadPrompt(null)}>
                {t('teamWorkspace.common.cancel')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {latestChecklist && (
        <>
          <Head
            title={t('teamWorkspace.members.checklistTitle', { name: latestChecklist.memberName })}
          />
          <TeamCard className="mb-4">
            <TeamLine title={t('teamWorkspace.members.checklistAutoHeading')} />
            <ul className="yy-team-checklist">
              <li>
                <TeamIcon icon={CheckmarkCircle02Icon} size={15} />
                <span>
                  {t('teamWorkspace.devices.devicesHeading')} ({latestChecklist.revokedDeviceCount})
                </span>
                <Pill tone="success">{t('teamWorkspace.members.checklistDone')}</Pill>
              </li>
              {latestChecklist.rotatedProjects.map((item) => (
                <li key={item.projectId}>
                  <TeamIcon icon={CheckmarkCircle02Icon} size={15} />
                  <span>{item.projectName}</span>
                  <Pill tone={item.status === 'rotated' ? 'success' : 'neutral'}>
                    {item.status === 'rotated'
                      ? t('teamWorkspace.members.checklistDone')
                      : t('teamWorkspace.members.checklistPending')}
                  </Pill>
                </li>
              ))}
            </ul>
            <TeamLine title={t('teamWorkspace.members.checklistExternalHeading')} />
            <ul className="yy-team-checklist">
              {latestChecklist.externalItems.map((item) => (
                <li key={item.id}>
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={item.markedDone}
                      onChange={() =>
                        void handleToggleChecklist(latestChecklist.memberAccountId, item.id)
                      }
                    />
                    <span>
                      {item.label} <small>({item.host})</small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </TeamCard>
        </>
      )}

      <Head title={t('teamWorkspace.members.pendingHeading')} />
      <TeamCard>
        {detail.enrollmentRequests.length === 0 ? (
          <TeamLine title={emptyText(t, detail.summary, 'teamWorkspace.members.pendingEmpty')} />
        ) : (
          detail.enrollmentRequests.map((req) => {
            const groups = sasInputs[req.requestId] ?? ['', '', '']
            const sasReady = sasGroupsComplete(groups)
            const qrVal = qrInputs[req.requestId] ?? ''
            const canApproveThis =
              !isWebShrinkOnly &&
              detail.summary.myDeviceStatus === 'approved' &&
              (req.isOwnDevice || canManage)

            return (
              <div key={req.requestId} className="k-row">
                <TeamItem
                  mark={<TeamFace name={req.accountName ?? req.deviceId} />}
                  name={`${req.accountName ?? req.accountId.slice(0, 8)} · ${
                    req.kind === 'phone'
                      ? t('teamWorkspace.common.devicePhone')
                      : t('teamWorkspace.common.deviceComputer')
                  }`}
                  badge={
                    <Pill tone="attention">
                      {req.isOwnDevice
                        ? t('teamWorkspace.members.pendingMethodOwnQr')
                        : req.hasLinkMac
                          ? t('teamWorkspace.members.pendingMethodLink')
                          : t('teamWorkspace.members.pendingMethodSas')}
                    </Pill>
                  }
                  lines={<TeamMono>{req.fingerprint}</TeamMono>}
                >
                  {canApproveThis && req.hasLinkMac && !req.isOwnDevice && (
                    <Button
                      size="sm"
                      disabled={away || busyKey === `approve:${req.requestId}`}
                      onClick={() => void handleApproveRequest(req, 'invite-link')}
                    >
                      {t('teamWorkspace.members.approveLinkBtn')}
                    </Button>
                  )}
                  {canApproveThis && !req.hasLinkMac && !req.approverChallengeSent && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={away || busyKey === `sas-start:${req.requestId}`}
                      onClick={() => void handleStartSas(req)}
                    >
                      {t('teamWorkspace.members.startSasCheck')}
                    </Button>
                  )}
                </TeamItem>

                {canApproveThis && req.isOwnDevice && (
                  <div className="px-4 pb-3">
                    <div className="yy-team-input-row">
                      <input
                        type="text"
                        className="yy-team-input"
                        aria-label={t('teamWorkspace.members.qrPasteLabel')}
                        placeholder={t('teamWorkspace.members.qrPastePlaceholder')}
                        value={qrVal}
                        onChange={(e) =>
                          setQrInputs((prev) => ({ ...prev, [req.requestId]: e.target.value }))
                        }
                      />
                      <Button
                        size="sm"
                        disabled={away || !qrVal.trim() || busyKey === `approve:${req.requestId}`}
                        onClick={() => void handleApproveRequest(req, 'own-qr')}
                      >
                        {t('teamWorkspace.members.approveOwnQrBtn')}
                      </Button>
                    </div>
                  </div>
                )}

                {canApproveThis && req.checkTimedOut && (
                  <p className="yy-team-inline-hint">{formatTeamError(t, 'sas_expired')}</p>
                )}

                {canApproveThis && req.approverChallengeSent && !req.checkTimedOut && (
                  <div className="px-4 pb-3">
                    <p className="yy-team-inline-hint px-0 pb-2">
                      {t('teamWorkspace.members.sasPrompt')}
                    </p>
                    <div className="yy-team-sas-row px-0">
                      {[0, 1, 2].map((idx) => (
                        <input
                          key={idx}
                          type="text"
                          inputMode="numeric"
                          maxLength={5}
                          className="yy-team-sas-input"
                          aria-label={`${t('teamWorkspace.members.sasGroupPlaceholder')} ${idx + 1}`}
                          placeholder={t('teamWorkspace.members.sasGroupPlaceholder')}
                          value={groups[idx]}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/\D/g, '').slice(0, 5)
                            setSasInputs((prev) => {
                              const cur: [string, string, string] = [
                                ...(prev[req.requestId] ?? ['', '', '']),
                              ] as [string, string, string]
                              cur[idx] = digits
                              return { ...prev, [req.requestId]: cur }
                            })
                          }}
                        />
                      ))}
                      <Button
                        size="sm"
                        disabled={away || !sasReady || busyKey === `approve:${req.requestId}`}
                        onClick={() =>
                          void handleApproveRequest(req, req.isOwnDevice ? 'own-sas' : 'admin-sas')
                        }
                      >
                        {t('teamWorkspace.members.sasConfirmApprove')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
      </TeamCard>

      {canManage && (
        <>
          <Head title={t('teamWorkspace.members.invitesHeading')} />
          <TeamCard>
            {canEscalate ? (
              <div className="k-row">
                <div className="ui-sg-row flex-wrap gap-2">
                  <input
                    type="text"
                    className="yy-team-input"
                    aria-label={t('teamWorkspace.members.inviteEmailLabel')}
                    placeholder={t('teamWorkspace.members.inviteEmailPlaceholder')}
                    value={inviteTargetAccountId}
                    onChange={(e) => setInviteTargetAccountId(e.target.value)}
                  />
                  <select
                    className="yy-team-select"
                    aria-label={t('teamWorkspace.members.inviteProjectLabel')}
                    value={inviteProjectId}
                    onChange={(e) => setInviteProjectId(e.target.value)}
                  >
                    <option value="">{t('teamWorkspace.members.inviteProjectNone')}</option>
                    {leadProjects.map((p) => (
                      <option key={p.projectId} value={p.projectId}>
                        {p.name ?? p.code}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    disabled={away || busyKey === 'invite-create'}
                    icon={<TeamIcon icon={Link01Icon} size={14} />}
                    onClick={() => void handleCreateInvite()}
                  >
                    {t('teamWorkspace.members.inviteCreate')}
                  </Button>
                </div>
              </div>
            ) : (
              <TeamLine
                title={t('teamWorkspace.members.inviteCreate')}
                note={t('teamWorkspace.common.desktopOnlyTitle')}
              />
            )}

            {detail.invites.length === 0 ? (
              <TeamLine
                title={emptyText(t, detail.summary, 'teamWorkspace.members.invitesEmpty')}
              />
            ) : (
              detail.invites.map((inv) => (
                <div key={inv.inviteId} className="k-row">
                  <TeamItem
                    mark={<TeamIcon icon={Link01Icon} size={16} />}
                    name={inv.targetLabel ?? inv.inviteId.slice(0, 8)}
                    badge={
                      <Pill
                        tone={
                          inv.status === 'open' || inv.status === 'pending' ? 'success' : 'neutral'
                        }
                      >
                        {inv.status === 'open'
                          ? t('teamWorkspace.common.inviteStatusOpen')
                          : inv.status === 'pending'
                            ? t('teamWorkspace.common.inviteStatusPending')
                            : inv.status === 'claimed'
                              ? t('teamWorkspace.common.inviteStatusClaimed')
                              : inv.status === 'revoked'
                                ? t('teamWorkspace.common.inviteStatusRevoked')
                                : t('teamWorkspace.common.inviteStatusExpired')}
                      </Pill>
                    }
                    lines={
                      <span className="grid gap-1">
                        {inv.nativeLink && (
                          <span>
                            {t('teamWorkspace.members.inviteNativeLink')}:{' '}
                            <TeamMono>{inv.nativeLink}</TeamMono>
                          </span>
                        )}
                        {inv.fourPartCode && (
                          <span>
                            {t('teamWorkspace.members.inviteNativeCode')}:{' '}
                            <TeamMono>{inv.fourPartCode}</TeamMono>
                          </span>
                        )}
                        {inv.webLink && (
                          <span>
                            {t('teamWorkspace.members.inviteWebLink')}:{' '}
                            <TeamMono>{inv.webLink}</TeamMono>
                          </span>
                        )}
                      </span>
                    }
                  >
                    <div className="yy-team-buttons">
                      {inv.nativeLink && (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={
                            <TeamIcon
                              icon={copiedId === `n:${inv.inviteId}` ? Tick02Icon : Copy01Icon}
                              size={14}
                            />
                          }
                          onClick={() => void copyText(`n:${inv.inviteId}`, inv.nativeLink!)}
                        >
                          {copiedId === `n:${inv.inviteId}`
                            ? t('teamWorkspace.common.copied')
                            : t('teamWorkspace.common.copy')}
                        </Button>
                      )}
                      {inv.fourPartCode && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void copyText(`c:${inv.inviteId}`, inv.fourPartCode!)}
                        >
                          {copiedId === `c:${inv.inviteId}`
                            ? t('teamWorkspace.common.copied')
                            : t('teamWorkspace.members.inviteCodeCopy')}
                        </Button>
                      )}
                      {inv.webLink && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void copyText(`w:${inv.inviteId}`, inv.webLink)}
                        >
                          {copiedId === `w:${inv.inviteId}`
                            ? t('teamWorkspace.common.copied')
                            : t('teamWorkspace.members.inviteWebLinkCopy')}
                        </Button>
                      )}
                      {(inv.status === 'open' || inv.status === 'pending') && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={away || busyKey === `invite-revoke:${inv.inviteId}`}
                          onClick={() => void handleRevokeInvite(inv.inviteId)}
                        >
                          {t('teamWorkspace.members.inviteWithdraw')}
                        </Button>
                      )}
                    </div>
                  </TeamItem>
                </div>
              ))
            )}
          </TeamCard>
        </>
      )}

      <Head title={t('teamWorkspace.members.membersHeading')} />
      <TeamCard>
        {detail.members.length === 0 ? (
          <TeamLine title={emptyText(t, detail.summary, 'teamWorkspace.members.membersEmpty')} />
        ) : (
          detail.members.map((member) => {
            const labelName = member.displayName || member.accountId.slice(0, 8)
            const isSelf = member.accountId === detail.summary.myAccountId
            const canShrinkMember =
              canManage &&
              member.role !== 'owner' &&
              !isSelf &&
              (detail.summary.myRole === 'owner' || member.role === 'member')

            return (
              <TeamItem
                key={member.accountId}
                mark={<TeamFace name={labelName} />}
                name={labelName}
                badge={
                  <span className="inline-flex items-center gap-1.5">
                    <Pill tone={member.role === 'owner' ? 'primary' : 'neutral'}>
                      {roleLabel(member.role)}
                    </Pill>
                    {memberStatusPill(member.status)}
                  </span>
                }
              >
                <div className="yy-team-buttons">
                  {canEscalate && member.role !== 'owner' && !isSelf && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={away || busyKey === `role:${member.accountId}`}
                      onClick={() =>
                        void handleChangeRole(
                          member.accountId,
                          member.role === 'admin' ? 'member' : 'admin',
                        )
                      }
                    >
                      {member.role === 'admin'
                        ? t('teamWorkspace.members.makeMember')
                        : t('teamWorkspace.members.makeAdmin')}
                    </Button>
                  )}
                  {canShrinkMember && member.status !== 'suspended' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={away || busyKey === `suspend:${member.accountId}`}
                      onClick={() =>
                        void handleRemoveOrSuspend(member.accountId, labelName, 'suspend')
                      }
                    >
                      {t('teamWorkspace.members.suspend')}
                    </Button>
                  )}
                  {canShrinkMember && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={away || busyKey === `remove:${member.accountId}`}
                      onClick={() =>
                        void handleRemoveOrSuspend(member.accountId, labelName, 'remove')
                      }
                    >
                      {t('teamWorkspace.members.remove')}
                    </Button>
                  )}
                </div>
              </TeamItem>
            )
          })
        )}
      </TeamCard>
    </TeamPageLayout>
  )
}
