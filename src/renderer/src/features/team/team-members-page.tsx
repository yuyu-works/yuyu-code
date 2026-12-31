// Full-page Team Members, Pending Device Approvals (QR / Link / 3-group SAS with zero skip),
// Invitations, and Post-Removal Checklist (Frames A3 & B6).

import { useState } from 'react'
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Copy01Icon,
  Link01Icon,
  RefreshIcon,
  SecurityCheckIcon,
  Tick02Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import type {
  TeamEnrollmentRequestView,
  TeamActionResult,
  TeamInviteRecord,
  TeamPostRemovalChecklist,
} from '@shared/teams'
import { isWeb } from '@renderer/lib/platform'
import { useNow } from '@renderer/lib/use-now'
import { useTimedValue } from '@renderer/lib/use-timed-value'
import {
  syncSingleTeam,
  useIsWebShrinkOnly,
  useTeamDetail,
  useTeamPolling,
  useTeamsStore,
} from '@renderer/stores/teams'
import { openTeamDevices } from '@renderer/stores/view'
import { useConfirmDialog } from './confirm-dialog'
import { LeaveMembership } from './leave-membership'
import { TeamConnectionNotice } from './team-connection'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { TeamPausedNotice, TeamPeopleNotices, TeamWebNotice } from './team-notices'
import {
  deviceKindText,
  emptyText,
  ownDeviceText,
  personName,
  timeLeftText,
} from './team-status-format'
import { isTeamAway, needsTeamDevice, sasGroupsComplete, showRestoreMember } from './team-ui-model'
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
  TeamFacts,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMono,
  TeamPageLayout,
  TeamQuiet,
} from './team-parts'

export interface TeamMembersPageProps {
  teamId: string
}

export default function TeamMembersPage({ teamId }: TeamMembersPageProps) {
  const loaded = useTeamsStore((s) => s.loaded)
  const syncing = useTeamsStore((s) => s.syncing)
  const detail = useTeamDetail(teamId)
  const { t } = useTeamWorkspaceText(detail?.summary.company === false)
  const isWebShrinkOnly = useIsWebShrinkOnly() || isWeb

  const [inviteTargetAccountId, setInviteTargetAccountId] = useState('')
  const [inviteProjectId, setInviteProjectId] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** What is left to do on the new device after an approval by safety code. */
  const [approved, setApproved] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useTimedValue<string | null>(null, 1800)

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
  const { dialog, confirm } = useConfirmDialog()
  const now = useNow()

  const asking = detail?.enrollmentRequests.length ?? 0
  const isApproved = !isWebShrinkOnly && detail?.summary.myDeviceStatus === 'approved'
  useTeamPolling(detail?.summary, !isApproved ? null : asking > 0 ? 10_000 : 30_000)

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
  // A paused team refuses all that signs for it. Taking an invite back does not.
  const blocked = away || detail.summary.lockState.level !== 'none'
  // A partial read can be showing the previous membership list.
  const restoreBlocked =
    blocked ||
    detail.summary.connection !== 'online' ||
    detail.summary.rekeyPending ||
    detail.summary.restoreReplayMode ||
    detail.summary.missingInRestore ||
    detail.summary.deviceNotAllowed
  const isOwner = detail.summary.myRole === 'owner'
  const canManage = isOwner || detail.summary.myRole === 'admin'
  const canEscalate = canManage && isApproved
  const leadProjects = detail.projects.filter((p) => p.myRole === 'lead')

  const clearNotices = () => {
    setError(null)
    setApproved(null)
  }

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(key)
    } catch {
      // Ignore clipboard failures.
    }
  }

  const approvalError = (req: TeamEnrollmentRequestView, failure: Extract<TeamActionResult, { ok: false }>) => {
    if (failure.code !== 'member_has_device') return formatTeamError(t, failure)
    const name = personName(
      t,
      detail,
      req.accountId,
      req.accountName,
      'teamWorkspace.common.personNew',
    )
    const devices = detail.devices.filter(
      (d) =>
        !d.revoked &&
        d.accountId === req.accountId &&
        (d.kind === 'computer' || d.kind === 'phone'),
    )
    const fingerprints = devices
      .map((d) => d.fingerprint)
      .filter(Boolean)
      .join(', ')
    return t('teamWorkspace.members.memberHasDevice', {
      name,
      devices: fingerprints ? ` (${fingerprints})` : '',
    })
  }

  const handleStartSas = async (req: TeamEnrollmentRequestView) => {
    const api = window.kettu?.teams
    if (!api) return
    setBusyKey(`sas-start:${req.requestId}`)
    clearNotices()
    try {
      const res = await api.startSasChallenge(teamId, req.requestId)
      if (!res.ok) setError(approvalError(req, res))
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
    const byCode = method === 'admin-sas' || method === 'own-sas'
    const name = personName(
      t,
      detail,
      req.accountId,
      req.accountName,
      'teamWorkspace.common.personNew',
    )
    setBusyKey(`approve:${req.requestId}`)
    clearNotices()
    try {
      const groups = sasInputs[req.requestId] ?? ['', '', '']
      const res = await api.approveDeviceRequest({
        teamId,
        requestId: req.requestId,
        method,
        projectId: req.projectId,
        ...(method === 'own-qr'
          ? { scannedQrPayload: (qrInputs[req.requestId] ?? '').trim() }
          : {}),
        ...(byCode ? { confirmedSafetyCodeGroups: groups.map((g) => g.trim()) } : {}),
      })
      if (res.ok) {
        // The code has done its work, and the secret in it is not to stay on this page.
        setQrInputs((prev) => ({ ...prev, [req.requestId]: '' }))
        const team = detail.summary.name
        if (method === 'own-sas') setApproved(t('teamWorkspace.members.approvedOwnBody', { team }))
        else if (byCode) setApproved(t('teamWorkspace.members.approvedBody', { name, team }))
        return
      }
      const other =
        res.code === 'wrong_device_code'
          ? detail.enrollmentRequests.find((r) => r.requestId === res.requestId)
          : undefined
      if (!other) {
        setError(
          res.code !== 'sas_mismatch'
            ? approvalError(req, res)
            : method === 'own-sas'
              ? t('teamWorkspace.members.sasMismatchOwn')
              : t('teamWorkspace.members.sasMismatch', { name }),
        )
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
      setError(t('teamWorkspace.members.inviteEmailInvalid'))
      return
    }
    setBusyKey('invite-create')
    clearNotices()
    try {
      const res = await api.createInvite({
        teamId,
        ...(targetId ? { targetAccountId: targetId } : {}),
        ...(inviteProjectId ? { projectId: inviteProjectId } : {}),
      })
      if (!res.ok) {
        setError(formatTeamError(t, res))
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
    clearNotices()
    try {
      const res = await api.revokeInvite(teamId, inviteId)
      if (!res.ok) setError(formatTeamError(t, res))
    } finally {
      setBusyKey(null)
    }
  }

  const handleChangeRole = async (accountId: string, newRole: 'admin' | 'member') => {
    const api = window.kettu?.teams
    if (!api || !canEscalate) return
    setBusyKey(`role:${accountId}`)
    clearNotices()
    try {
      const res = await api.changeMemberRole(teamId, accountId, newRole)
      if (!res.ok) setError(formatTeamError(t, res))
    } finally {
      setBusyKey(null)
    }
  }

  const askToRestore = (accountId: string, name: string) => {
    const restore = window.kettu?.teams?.restoreMember
    if (!restore || busyKey !== null) return
    // Bind the confirmation to the membership on screen even if the account changes meanwhile.
    const { instanceId, myAccountId } = detail.summary
    confirm({
      title: t('teamWorkspace.members.restoreTitle', { name }),
      body: t('teamWorkspace.members.restoreNote'),
      action: t('teamWorkspace.members.restore'),
      destructive: false,
      run: async () => {
        setBusyKey(`restore:${accountId}`)
        clearNotices()
        try {
          const res = await restore({ teamId, instanceId, myAccountId, accountId })
          if (!res.ok) setError(formatTeamError(t, res))
        } finally {
          setBusyKey(null)
        }
      },
    })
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
    clearNotices()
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
          setError(formatTeamError(t, res))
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
      return <Pill tone="warning">{t('teamWorkspace.common.statusSuspended')}</Pill>
    }
    if (status === 'waiting-key' || status === 'pending-confirm') {
      return <Pill tone="neutral">{t('teamWorkspace.common.statusPending')}</Pill>
    }
    if (status === 'removed') {
      return <Pill tone="neutral">{t('teamWorkspace.common.statusRemoved')}</Pill>
    }
    return null
  }

  const askToRemove = (accountId: string, name: string, action: 'remove' | 'suspend') => {
    const team = detail.summary.name
    confirm(
      action === 'remove'
        ? {
            title: t('teamWorkspace.members.removeTitle', { name }),
            body: t('teamWorkspace.members.removeConfirm', { name, team }),
            action: t('teamWorkspace.members.remove'),
            run: () => void handleRemoveOrSuspend(accountId, name, action),
          }
        : {
            title: t('teamWorkspace.members.suspendTitle', { name }),
            body: t('teamWorkspace.members.suspendConfirm', { name, team }),
            action: t('teamWorkspace.members.suspend'),
            run: () => void handleRemoveOrSuspend(accountId, name, action),
          },
    )
  }

  const copyButton = (key: string, text: string | null, label: string, main = false) =>
    text ? (
      <Button
        size="sm"
        variant={main ? 'primary' : 'secondary'}
        icon={<TeamIcon icon={copiedId === key ? Tick02Icon : Copy01Icon} size={14} />}
        onClick={() => void copyText(key, text)}
      >
        {copiedId === key ? t('teamWorkspace.common.copied') : label}
      </Button>
    ) : null

  const inviteName = (inv: TeamInviteRecord) => {
    if (inv.targetLabel) return t('teamWorkspace.members.inviteFor', { name: inv.targetLabel })
    return inv.targetAccountId
      ? t('teamWorkspace.members.inviteDirected')
      : t('teamWorkspace.members.inviteOpen')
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
          <TeamPausedNotice summary={detail.summary} />
          {isWebShrinkOnly ? (
            <TeamWebNotice />
          ) : needsTeamDevice(detail.summary) ? (
            <div className="yy-team-banner mb-4" data-tone="warn">
              <TeamIcon icon={SecurityCheckIcon} size={16} />
              <div className="yy-team-banner__content">
                <b>{ownDeviceText(t, detail.summary, detail.myPendingEnrollment)}</b>
              </div>
              <Button size="sm" variant="secondary" onClick={() => openTeamDevices(teamId)}>
                {t('teamWorkspace.nav.goToDevices')}
              </Button>
            </div>
          ) : null}
        </>
      }
      wide
    >
      {dialog}
      <TeamPeopleNotices detail={detail} />

      {error && (
        <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
          <TeamIcon icon={Alert02Icon} size={16} />
          <div className="yy-team-banner__content">{error}</div>
        </div>
      )}

      {approved && (
        <div className="yy-team-banner mb-4" data-tone="ok" role="status">
          <TeamIcon icon={CheckmarkCircle02Icon} size={16} />
          <div className="yy-team-banner__content">
            <b>{t('teamWorkspace.members.approvedTitle')}</b>
            <span>{approved}</span>
          </div>
        </div>
      )}

      {lastLeadPrompt && (
        <div className="yy-team-banner mb-4" data-tone="warn" role="alert">
          <TeamIcon icon={Alert02Icon} size={16} />
          <div className="yy-team-banner__content">
            <b>
              {t(
                isOwner
                  ? 'teamWorkspace.members.lastLeadWarn'
                  : 'teamWorkspace.members.lastLeadAdminNote',
                { name: lastLeadPrompt.name, count: lastLeadPrompt.projectCount },
              )}
            </b>
            <div className="yy-team-buttons mt-1">
              {isOwner && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={blocked}
                  onClick={() =>
                    void handleRemoveOrSuspend(
                      lastLeadPrompt.accountId,
                      lastLeadPrompt.name,
                      lastLeadPrompt.action,
                      true,
                    )
                  }
                >
                  {lastLeadPrompt.action === 'suspend'
                    ? t('teamWorkspace.members.forceSuspend')
                    : t('teamWorkspace.members.forceRemove')}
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
            title={t('teamWorkspace.members.checklistTitle', {
              name: latestChecklist.memberName ?? t('teamWorkspace.common.personAccount'),
            })}
          />
          <TeamCard className="mb-4">
            <TeamLine title={t('teamWorkspace.members.checklistAutoHeading')} />
            <ul className="yy-team-checklist">
              <li>
                <TeamIcon icon={CheckmarkCircle02Icon} size={15} />
                <span>
                  {t('teamWorkspace.members.checklistDevices', {
                    count: latestChecklist.revokedDeviceCount,
                  })}
                </span>
                <Pill tone="success">{t('teamWorkspace.members.checklistDone')}</Pill>
              </li>
              {latestChecklist.rotatedProjects.map((item) => (
                <li key={item.projectId}>
                  <TeamIcon
                    icon={item.status === 'rotated' ? CheckmarkCircle02Icon : Clock01Icon}
                    size={15}
                  />
                  <span>
                    {t('teamWorkspace.members.checklistKeys', { project: item.projectName })}
                  </span>
                  <Pill tone={item.status === 'rotated' ? 'success' : 'neutral'}>
                    {item.status === 'rotated'
                      ? t('teamWorkspace.members.checklistDone')
                      : t('teamWorkspace.members.checklistPending')}
                  </Pill>
                </li>
              ))}
            </ul>
            {latestChecklist.externalItems.length > 0 && (
              <>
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
                          {item.kind === 'git'
                            ? t('teamWorkspace.members.checklistExtGit', { host: item.host })
                            : t('teamWorkspace.members.checklistExtModel', { host: item.host })}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </TeamCard>
        </>
      )}

      {detail.enrollmentRequests.length > 0 && (
        <>
          <Head title={t('teamWorkspace.members.pendingHeading')} />
          <TeamCard>
            {detail.enrollmentRequests.map((req) => {
              const groups = sasInputs[req.requestId] ?? ['', '', '']
              const sasReady = sasGroupsComplete(groups)
              const qrVal = qrInputs[req.requestId] ?? ''
              const canApproveThis = isApproved && (req.isOwnDevice || canManage)
              // Only the computer that sent an invite can tell its link, so the others compare codes.
              const byLink = req.linkMacVerified && !req.isOwnDevice
              const name = personName(
                t,
                detail,
                req.accountId,
                req.accountName,
                'teamWorkspace.common.personNew',
              )
              // Only what the project's members wrote counts as its name, not the server's code for it.
              const project = detail.projects.find((p) => p.projectId === req.projectId)?.name
              const canStart = canApproveThis && !byLink && !req.approverChallengeSent
              const hints = !canApproveThis
                ? []
                : [
                    req.isAllDevicesLostReset && t('teamWorkspace.members.allRevoked', { name }),
                    byLink && t('teamWorkspace.members.linkHere'),
                    canStart &&
                      !req.isOwnDevice &&
                      req.hasLinkMac &&
                      t('teamWorkspace.members.linkElsewhere'),
                    canStart && !req.isOwnDevice && t('teamWorkspace.members.sasBefore'),
                    canStart && req.isOwnDevice && t('teamWorkspace.members.qrPasteHint'),
                  ].filter((hint) => hint !== false)

              return (
                <div key={req.requestId} className="k-row">
                  <TeamItem
                    mark={<TeamFace name={name} />}
                    name={`${name} · ${deviceKindText(t, req.kind)}`}
                    badge={
                      <Pill tone="attention">
                        {req.isOwnDevice
                          ? t('teamWorkspace.members.pendingMethodOwnQr')
                          : req.hasLinkMac
                            ? t('teamWorkspace.members.pendingMethodLink')
                            : t('teamWorkspace.members.pendingMethodSas')}
                      </Pill>
                    }
                    lines={
                      <>
                        <TeamMono>{req.fingerprint}</TeamMono>
                        {req.projectId && (
                          <span className="block text-(--ink)">
                            {project
                              ? t('teamWorkspace.members.requestProject', { project })
                              : t('teamWorkspace.members.requestProjectUnread')}
                          </span>
                        )}
                      </>
                    }
                  >
                    {canApproveThis && byLink && (
                      <Button
                        size="sm"
                        disabled={blocked || busyKey === `approve:${req.requestId}`}
                        onClick={() => void handleApproveRequest(req, 'invite-link')}
                      >
                        {t('teamWorkspace.members.approveLinkBtn')}
                      </Button>
                    )}
                    {canStart && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={blocked || busyKey === `sas-start:${req.requestId}`}
                        onClick={() => void handleStartSas(req)}
                      >
                        {t('teamWorkspace.members.startSasCheck')}
                      </Button>
                    )}
                  </TeamItem>

                  {hints.length > 0 && (
                    <p className="yy-team-inline-hint">
                      {hints.map((hint) => (
                        <span key={hint} className="block">
                          {hint}
                        </span>
                      ))}
                    </p>
                  )}

                  {canApproveThis && req.isOwnDevice && !req.approverChallengeSent && (
                    <div className="pr-3 pb-3 pl-4">
                      <div className="yy-team-input-row">
                        <SetInput
                          type="text"
                          spellCheck={false}
                          aria-label={t('teamWorkspace.members.qrPasteLabel')}
                          placeholder={t('teamWorkspace.members.qrPastePlaceholder')}
                          value={qrVal}
                          onChange={(e) =>
                            setQrInputs((prev) => ({ ...prev, [req.requestId]: e.target.value }))
                          }
                        />
                        <Button
                          size="sm"
                          disabled={
                            blocked || !qrVal.trim() || busyKey === `approve:${req.requestId}`
                          }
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
                      <p className="yy-team-status-hero__sub pb-2">
                        {req.isOwnDevice
                          ? t('teamWorkspace.members.sasPromptOwn')
                          : t('teamWorkspace.members.sasPrompt')}
                      </p>
                      <div className="yy-team-sas-row">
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
                          disabled={blocked || !sasReady || busyKey === `approve:${req.requestId}`}
                          onClick={() =>
                            void handleApproveRequest(
                              req,
                              req.isOwnDevice ? 'own-sas' : 'admin-sas',
                            )
                          }
                        >
                          {t('teamWorkspace.members.sasConfirmApprove')}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </TeamCard>
        </>
      )}

      {canManage && (
        <>
          <Head title={t('teamWorkspace.members.invitesHeading')} />
          <TeamCard>
            {canEscalate ? (
              <>
                <TeamLine
                  title={t('teamWorkspace.members.inviteEmailLabel')}
                  note={t('teamWorkspace.members.inviteEmailHint')}
                >
                  <SetInput
                    type="text"
                    spellCheck={false}
                    aria-label={t('teamWorkspace.members.inviteEmailLabel')}
                    placeholder={t('teamWorkspace.members.inviteEmailPlaceholder')}
                    value={inviteTargetAccountId}
                    onChange={(e) => setInviteTargetAccountId(e.target.value)}
                  />
                </TeamLine>
                {leadProjects.length > 0 && (
                  <TeamLine title={t('teamWorkspace.members.inviteProjectLabel')}>
                    <SettingSelect
                      label={t('teamWorkspace.members.inviteProjectLabel')}
                      value={inviteProjectId}
                      options={[
                        { value: '', label: t('teamWorkspace.members.inviteProjectNone') },
                        ...leadProjects.map((p) => ({
                          value: p.projectId,
                          label: p.name ?? p.code,
                        })),
                      ]}
                      onChange={setInviteProjectId}
                    />
                  </TeamLine>
                )}
                <TeamQuiet text={t('teamWorkspace.members.inviteCreateHint')}>
                  <Button
                    size="sm"
                    disabled={blocked || busyKey === 'invite-create'}
                    icon={<TeamIcon icon={Link01Icon} size={14} />}
                    onClick={() => void handleCreateInvite()}
                  >
                    {t('teamWorkspace.members.inviteCreate')}
                  </Button>
                </TeamQuiet>
              </>
            ) : (
              !isWebShrinkOnly && <TeamQuiet text={t('teamWorkspace.members.inviteNeedsDevice')} />
            )}

            {detail.invites.length === 0 ? (
              <TeamQuiet
                text={emptyText(t, detail.summary, 'teamWorkspace.members.invitesEmpty')}
              />
            ) : (
              detail.invites.map((inv) => {
                const usable =
                  (inv.status === 'open' || inv.status === 'pending') &&
                  !(Date.parse(inv.expiresAt) <= now)
                const waiting = inv.status === 'pending'
                return (
                  <TeamItem
                    key={inv.inviteId}
                    mark={<TeamIcon icon={Link01Icon} size={16} />}
                    name={inviteName(inv)}
                    badge={
                      !usable || waiting ? (
                        <Pill tone="neutral">
                          {waiting && usable
                            ? t('teamWorkspace.common.inviteStatusPending')
                            : inv.status === 'claimed'
                              ? t('teamWorkspace.common.inviteStatusClaimed')
                              : inv.status === 'revoked'
                                ? t('teamWorkspace.common.inviteStatusRevoked')
                                : t('teamWorkspace.common.inviteStatusExpired')}
                        </Pill>
                      ) : undefined
                    }
                    lines={
                      <TeamFacts
                        items={[
                          inv.targetAccountId
                            ? t('teamWorkspace.members.inviteDirectedNote')
                            : t('teamWorkspace.members.inviteOpenNote'),
                          inv.projectName,
                          usable && timeLeftText(t, inv.expiresAt, now),
                        ]}
                      />
                    }
                  >
                    {usable && (
                      <div className="yy-team-buttons">
                        {!waiting && (
                          <>
                            {copyButton(
                              `n:${inv.inviteId}`,
                              inv.nativeLink,
                              t('teamWorkspace.members.inviteLinkCopy'),
                              true,
                            )}
                            {copyButton(
                              `c:${inv.inviteId}`,
                              inv.fourPartCode,
                              t('teamWorkspace.members.inviteCodeCopy'),
                            )}
                            {!inv.nativeLink &&
                              copyButton(
                                `w:${inv.inviteId}`,
                                inv.webLink,
                                t('teamWorkspace.members.inviteWebLinkCopy'),
                                true,
                              )}
                          </>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={away || busyKey === `invite-revoke:${inv.inviteId}`}
                          onClick={() => void handleRevokeInvite(inv.inviteId)}
                        >
                          {t('teamWorkspace.members.inviteWithdraw')}
                        </Button>
                      </div>
                    )}
                  </TeamItem>
                )
              })
            )}
          </TeamCard>
        </>
      )}

      <Head title={t('teamWorkspace.members.membersHeading')} />
      <TeamCard>
        {detail.members.length === 0 ? (
          <TeamQuiet text={emptyText(t, detail.summary, 'teamWorkspace.members.membersEmpty')} />
        ) : (
          detail.members.map((member) => {
            const labelName = personName(t, detail, member.accountId)
            const isSelf = member.accountId === detail.summary.myAccountId
            const canChangeRole =
              canEscalate && member.status !== 'suspended' && member.role !== 'owner' && !isSelf
            const showRestore =
              !isWebShrinkOnly &&
              Boolean(window.kettu?.teams?.restoreMember) &&
              showRestoreMember(detail.summary, member)
            const disabledAccount = member.accountStatus === 'disabled'
            // On a computer this takes the team's keys. The web asks the server instead.
            const canShrinkMember =
              canManage &&
              (isWebShrinkOnly || isApproved) &&
              member.role !== 'owner' &&
              !isSelf &&
              (detail.summary.myRole === 'owner' || member.role === 'member')

            return (
              <TeamItem
                key={member.accountId}
                mark={<TeamFace name={labelName} />}
                name={labelName}
                lines={
                  member.restorePending
                    ? t('teamWorkspace.members.restorePending')
                    : showRestore &&
                      t(
                        disabledAccount
                          ? 'teamWorkspace.members.restoreDisabled'
                          : 'teamWorkspace.members.restoreNote',
                      )
                }
                badge={
                  <span className="inline-flex items-center gap-1.5">
                    {isSelf && <Pill>{t('teamWorkspace.common.you')}</Pill>}
                    <Pill tone="neutral">{roleLabel(member.role)}</Pill>
                    {!member.restorePending && memberStatusPill(member.status)}
                  </span>
                }
              >
                <div className="yy-team-buttons">
                  {isSelf && !isWebShrinkOnly && (
                    <LeaveMembership
                      key={`${detail.summary.instanceId}/${teamId}`}
                      detail={detail}
                      disabled={away || busyKey !== null}
                    />
                  )}
                  {canChangeRole && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={blocked || busyKey === `role:${member.accountId}`}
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
                  {showRestore && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={disabledAccount || restoreBlocked || busyKey !== null}
                      onClick={() => askToRestore(member.accountId, labelName)}
                    >
                      {t('teamWorkspace.members.restore')}
                    </Button>
                  )}
                  {canShrinkMember && member.status !== 'suspended' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={blocked || busyKey === `suspend:${member.accountId}`}
                      onClick={() => askToRemove(member.accountId, labelName, 'suspend')}
                    >
                      {t('teamWorkspace.members.suspend')}
                    </Button>
                  )}
                  {canShrinkMember && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={
                        blocked ||
                        busyKey === `remove:${member.accountId}` ||
                        busyKey === `restore:${member.accountId}`
                      }
                      onClick={() => askToRemove(member.accountId, labelName, 'remove')}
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
      {!canManage && <GroupNote>{t('teamWorkspace.members.askManager')}</GroupNote>}
    </TeamPageLayout>
  )
}
