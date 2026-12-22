// Full-page Team Devices, Enrollment QR + 3-Group SAS Reveal, Key Rotation,
// Recovery (YTRK / YPRK with immediate YCRS offline-only rejection), Atomic Owner Transfer,
// Method-4 Secondary Confirmation, and Removed-From-Team Screen (Frames B7 & B8).

import { useMemo, useState } from 'react'
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  ComputerIcon,
  Copy01Icon,
  Key01Icon,
  RefreshIcon,
  SecurityCheckIcon,
  Shield01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { PreparedRecoveryCode } from '@shared/teams'
import { Spinner } from '@renderer/components/ui/spinner'
import { qrPath } from '@renderer/features/settings/qr-path'
import { isWeb } from '@renderer/lib/platform'
import {
  selectActiveTeam,
  syncSingleTeam,
  useIsWebShrinkOnly,
  useTeamDetail,
  useTeamsStore,
} from '@renderer/stores/teams'
import { openNewSession } from '@renderer/stores/view'
import { RecoveryCodeConfirmPanel } from './recovery-code-panel'
import { TeamConnectionNotice } from './team-connection'
import { formatTeamError, useTeamWorkspaceText } from './team-i18n'
import { emptyText } from './team-status-format'
import {
  buildConfirmedGroups,
  isTeamAway,
  isYcrsShareInput,
  recoveryAnswersMatch,
} from './team-ui-model'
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

export interface TeamDevicesPageProps {
  teamId: string
}

export default function TeamDevicesPage({ teamId }: TeamDevicesPageProps) {
  const { t } = useTeamWorkspaceText()
  const loaded = useTeamsStore((s) => s.loaded)
  const syncing = useTeamsStore((s) => s.syncing)
  const detail = useTeamDetail(teamId)
  const isWebShrinkOnly = useIsWebShrinkOnly() || isWeb

  const [approverDeviceId, setApproverDeviceId] = useState('')
  const [revealedSas, setRevealedSas] = useState<string | null>(null)
  const [copiedQr, setCopiedQr] = useState(false)

  const [recoverCode, setRecoverCode] = useState('')
  const [recoverNewDraft, setRecoverNewDraft] = useState<PreparedRecoveryCode | null>(null)
  const [recoverNewAnswers, setRecoverNewAnswers] = useState<Record<number, string>>({})

  const [rotateYtrkDraft, setRotateYtrkDraft] = useState<PreparedRecoveryCode | null>(null)
  const [rotateYtrkAnswers, setRotateYtrkAnswers] = useState<Record<number, string>>({})

  const [recoverProjId, setRecoverProjId] = useState('')
  const [recoverProjLead, setRecoverProjLead] = useState('')
  const [recoverProjCode, setRecoverProjCode] = useState('')

  const [transferAcceptDraft, setTransferAcceptDraft] = useState<PreparedRecoveryCode | null>(null)
  const [transferAcceptAnswers, setTransferAcceptAnswers] = useState<Record<number, string>>({})
  const [transferTargetId, setTransferTargetId] = useState('')
  const [transferOldCode, setTransferOldCode] = useState('')

  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [infoNotice, setInfoNotice] = useState<string | null>(null)

  const qrSvg = useMemo(() => {
    const payload = detail?.myPendingEnrollment?.qrPayload
    if (!payload) return null
    return qrPath(payload)
  }, [detail?.myPendingEnrollment?.qrPayload])

  if (!loaded) {
    return (
      <TeamPageLayout glyph={SecurityCheckIcon} title={t('teamWorkspace.devices.title')}>
        <TeamCardSkeleton rows={4} />
      </TeamPageLayout>
    )
  }

  if (!detail) {
    return (
      <TeamPageLayout glyph={SecurityCheckIcon} title={t('teamWorkspace.devices.title')}>
        <TeamCard>
          <div className="yy-team-status-hero">
            <p className="yy-team-status-hero__body">{t('teamWorkspace.common.emptyNoTeam')}</p>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  // Frame B7: Full-page removed-from-team state
  if (detail.summary.myDeviceStatus === 'removed' || detail.summary.removedInfo) {
    return (
      <TeamPageLayout
        glyph={Shield01Icon}
        title={detail.summary.name}
        state={<span>{t('teamWorkspace.common.statusRemoved')}</span>}
        tone="warn"
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={Shield01Icon} size={18} />
              <h1>{t('teamWorkspace.devices.removedTitle', { team: detail.summary.name })}</h1>
            </div>
            <p className="yy-team-status-hero__body">{t('teamWorkspace.devices.removedBody')}</p>
            <div className="yy-team-buttons">
              <Button
                size="md"
                onClick={async () => {
                  await window.kettu?.teams?.dismissRemovedTeam(teamId)
                  await selectActiveTeam(null)
                  openNewSession(null, null)
                }}
              >
                {t('teamWorkspace.devices.dismissRemoved')}
              </Button>
            </div>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  const isOwner = detail.summary.myRole === 'owner'
  const isManager = isOwner || detail.summary.myRole === 'admin'
  const isApproved = detail.summary.myDeviceStatus === 'approved'
  const isLocked = detail.summary.lockState.level !== 'none'
  const isAlarm = detail.summary.lockState.level === 'alarm'
  // The team's confirmation after joining by a browser link is this computer's alone.
  const blocked = busy !== null || isTeamAway(detail.summary)
  const isYcrsInput = isYcrsShareInput(recoverCode)
  const pendingExpired = Boolean(detail.myPendingEnrollment?.expired)
  const pendingSasTimedOut = Boolean(detail.myPendingEnrollment?.sasTimedOut)
  const activeSasText =
    pendingExpired || pendingSasTimedOut
      ? null
      : (revealedSas ?? detail.myPendingEnrollment?.safetyCode ?? null)
  const sasGroups = activeSasText ? activeSasText.split(/[-\s]+/).filter(Boolean) : []
  const defaultApproverId =
    detail.myPendingEnrollment?.lockedApproverDeviceId ??
    detail.myPendingEnrollment?.challenges[0]?.approverDeviceId ??
    ''
  const myTransferAccept = detail.transferAccepts.find((entry) => entry.isMyAcceptance)

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    setError(null)
    setInfoNotice(null)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const copyQrPayload = async (payload: string) => {
    try {
      await navigator.clipboard.writeText(payload)
      setCopiedQr(true)
      window.setTimeout(() => setCopiedQr(false), 1800)
    } catch {
      // Ignore clipboard failures.
    }
  }

  return (
    <TeamPageLayout
      glyph={SecurityCheckIcon}
      title={`${detail.summary.name} · ${t('teamWorkspace.devices.title')}`}
      state={
        isLocked ? (
          <span>{t('teamWorkspace.common.statusLocked')}</span>
        ) : isApproved ? (
          <span>{t('teamWorkspace.devices.thisDeviceApproved')}</span>
        ) : (
          <span>{t('teamWorkspace.devices.thisDevicePending')}</span>
        )
      }
      tone={isLocked ? 'fail' : isApproved ? 'ok' : 'warn'}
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
          <TeamConnectionNotice
            summary={detail.summary}
            waiting={!isApproved && detail.myPendingEnrollment !== null && !pendingExpired}
          />
          {isWebShrinkOnly && (
            <div className="yy-team-banner mb-4" data-tone="warn">
              <TeamIcon icon={Shield01Icon} size={16} />
              <div className="yy-team-banner__content">
                {t('teamWorkspace.common.webShrinkBanner')}
              </div>
            </div>
          )}
          {!isWebShrinkOnly && detail.summary.myDeviceStatus === 'keyring-unavailable' && (
            <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.common.keyringUnavailableTitle')}</b>
                <span>{t('teamWorkspace.common.keyringUnavailableBody')}</span>
              </div>
            </div>
          )}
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
            <div
              key={notice.accountId}
              className="yy-team-banner mb-4"
              data-tone="warn"
              role="status"
            >
              <TeamIcon icon={SecurityCheckIcon} size={16} />
              <div className="yy-team-banner__content">
                <b>
                  {t('teamWorkspace.members.deviceResetNoticeTitle', { name: notice.displayName })}
                </b>
                <span>
                  {t('teamWorkspace.members.deviceResetNoticeBody', { name: notice.displayName })}
                </span>
              </div>
            </div>
          ))}
          {isLocked && (
            <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.devices.lockedTitle')}</b>
                <span>
                  {isAlarm
                    ? t('teamWorkspace.devices.lockedAlarmBody')
                    : t('teamWorkspace.devices.lockedBody')}
                </span>
                <div className="yy-team-buttons mt-1">
                  {!isAlarm && (
                    <Button
                      size="sm"
                      disabled={blocked}
                      onClick={() =>
                        void runAction('resync', async () => {
                          const res = await window.kettu?.teams?.resyncScope(teamId)
                          if (res && !res.ok) setError(formatTeamError(t, res.code))
                        })
                      }
                    >
                      {t('teamWorkspace.devices.resyncBtn')}
                    </Button>
                  )}
                  {!isWebShrinkOnly && isApproved && detail.summary.restoreReplayMode && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={blocked}
                      onClick={() =>
                        void runAction('replay', async () => {
                          const res = await window.kettu?.teams?.replayRestoreHistory(teamId)
                          if (res && !res.ok) setError(formatTeamError(t, res.code))
                        })
                      }
                    >
                      {t('teamWorkspace.devices.replayBtn')}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
          {detail.summary.method4Confirmation !== null && !isWebShrinkOnly && (
            <div className="yy-team-banner mb-4" data-tone="warn" role="alert">
              <TeamIcon icon={SecurityCheckIcon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.devices.method4Title')}</b>
                <span>
                  {t('teamWorkspace.devices.method4Body', {
                    team: detail.summary.name,
                    server: detail.summary.instanceName,
                  })}
                </span>
                <span>
                  {t('teamWorkspace.devices.method4RecoveryLabel')}:{' '}
                  <b>
                    {detail.summary.method4Confirmation.verifiedRecovery === 'company'
                      ? t('teamWorkspace.create.recoveryCompanyTitle')
                      : t('teamWorkspace.create.recoveryMembersTitle')}
                  </b>
                  {detail.summary.method4Confirmation.verifiedCompanyFingerprint && (
                    <>
                      {' · '}
                      {t('teamWorkspace.devices.method4CompanyFpLabel')}:{' '}
                      <TeamMono>
                        {detail.summary.method4Confirmation.verifiedCompanyFingerprint}
                      </TeamMono>
                    </>
                  )}
                </span>
                <div className="yy-team-buttons mt-1">
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction('m4-accept', async () => {
                        const res = await window.kettu?.teams?.confirmMethod4Join(teamId, true)
                        if (res && !res.ok) setError(formatTeamError(t, res.code))
                      })
                    }
                  >
                    {t('teamWorkspace.devices.method4Keep')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction('m4-reject', async () => {
                        await window.kettu?.teams?.confirmMethod4Join(teamId, false)
                      })
                    }
                  >
                    {t('teamWorkspace.devices.method4Leave')}
                  </Button>
                </div>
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
      {infoNotice && (
        <div className="yy-team-banner mb-4" data-tone="ok">
          <TeamIcon icon={CheckmarkCircle02Icon} size={16} />
          <div className="yy-team-banner__content">{infoNotice}</div>
        </div>
      )}

      <Head title={t('teamWorkspace.devices.thisDeviceHeading')} />
      <TeamCard>
        <TeamLine
          title={
            isApproved
              ? t('teamWorkspace.devices.thisDeviceApproved')
              : pendingExpired
                ? t('teamWorkspace.devices.requestExpiredTitle')
                : pendingSasTimedOut
                  ? t('teamWorkspace.devices.sasTimedOutTitle')
                  : detail.myPendingEnrollment
                    ? t('teamWorkspace.devices.thisDevicePending')
                    : t('teamWorkspace.devices.thisDeviceNotEnrolled')
          }
          note={
            detail.myPendingEnrollment ? (
              <TeamMono>{detail.myPendingEnrollment.fingerprint}</TeamMono>
            ) : detail.summary.myDeviceFingerprint ? (
              <TeamMono>{detail.summary.myDeviceFingerprint}</TeamMono>
            ) : undefined
          }
        >
          {!isWebShrinkOnly && !isApproved && !detail.myPendingEnrollment && (
            <Button
              size="sm"
              disabled={blocked}
              onClick={() =>
                void runAction('enroll-own', async () => {
                  const res = await window.kettu?.teams?.startOwnDeviceEnrollment(
                    teamId,
                    detail.summary.instanceId,
                  )
                  if (res && !res.ok) setError(formatTeamError(t, res.code))
                })
              }
            >
              {t('teamWorkspace.devices.requestApprovalBtn')}
            </Button>
          )}
          {!isWebShrinkOnly && !isApproved && detail.myPendingEnrollment && (
            <Button
              size="sm"
              variant={pendingExpired || pendingSasTimedOut ? 'primary' : 'secondary'}
              disabled={blocked}
              onClick={() =>
                void runAction('re-enroll-own', async () => {
                  setRevealedSas(null)
                  setApproverDeviceId('')
                  const res = await window.kettu?.teams?.startOwnDeviceEnrollment(
                    teamId,
                    detail.summary.instanceId,
                  )
                  if (res && !res.ok) setError(formatTeamError(t, res.code))
                })
              }
            >
              {t('teamWorkspace.devices.requestAgainBtn')}
            </Button>
          )}
        </TeamLine>

        {!isWebShrinkOnly && detail.myPendingEnrollment && pendingExpired && (
          <div className="px-4 pb-3">
            <div className="yy-team-banner" data-tone="warn" role="status">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.devices.requestExpiredTitle')}</b>
                <span>{t('teamWorkspace.devices.requestExpiredBody')}</span>
              </div>
            </div>
          </div>
        )}

        {!isWebShrinkOnly &&
          detail.myPendingEnrollment &&
          !pendingExpired &&
          pendingSasTimedOut && (
            <div className="px-4 pb-3">
              <div className="yy-team-banner" data-tone="warn" role="status">
                <TeamIcon icon={Alert02Icon} size={16} />
                <div className="yy-team-banner__content">
                  <b>{t('teamWorkspace.devices.sasTimedOutTitle')}</b>
                  <span>{t('teamWorkspace.devices.sasTimedOutBody')}</span>
                </div>
              </div>
            </div>
          )}

        {!isWebShrinkOnly && detail.myPendingEnrollment && !pendingExpired && (
          <>
            <div className="yy-team-qr-wrap">
              {qrSvg && (
                <div className="yy-team-qr-box" aria-label={t('teamWorkspace.devices.qrAriaLabel')}>
                  <svg viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`} role="img">
                    <path d={qrSvg.path} fill="currentColor" />
                  </svg>
                </div>
              )}
              <div className="grid flex-1 gap-2">
                <p className="yy-team-status-hero__sub">{t('teamWorkspace.devices.qrHint')}</p>
                <TeamMono>{detail.myPendingEnrollment.qrPayload}</TeamMono>
                <div>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<TeamIcon icon={copiedQr ? Tick02Icon : Copy01Icon} size={14} />}
                    onClick={() => void copyQrPayload(detail.myPendingEnrollment!.qrPayload)}
                  >
                    {copiedQr ? t('teamWorkspace.common.copied') : t('teamWorkspace.common.copy')}
                  </Button>
                </div>
              </div>
            </div>

            <TeamLine
              title={t('teamWorkspace.devices.sasRevealHeading')}
              note={t('teamWorkspace.devices.sasRevealHint')}
            />
            {sasGroups.length === 3 ? (
              <div className="yy-team-sas-row" aria-live="polite">
                {sasGroups.map((grp, idx) => (
                  <span key={idx} className="yy-team-sas-group">
                    {grp}
                  </span>
                ))}
              </div>
            ) : (
              <div className="px-4 pb-3">
                <div className="yy-team-input-row">
                  {detail.myPendingEnrollment.challenges.length > 0 ? (
                    <select
                      className="yy-team-select flex-1"
                      aria-label={t('teamWorkspace.devices.approverSelectLabel')}
                      value={approverDeviceId || defaultApproverId}
                      onChange={(e) => setApproverDeviceId(e.target.value)}
                    >
                      {detail.myPendingEnrollment.challenges.map((c) => (
                        <option key={c.approverDeviceId} value={c.approverDeviceId}>
                          {(c.approverName ?? c.approverAccountId.slice(0, 8)) +
                            ' · ' +
                            c.approverFingerprint}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="yy-team-status-hero__sub flex-1">
                      {t('teamWorkspace.devices.approverSelectEmpty')}
                    </span>
                  )}
                  <Button
                    size="sm"
                    disabled={blocked || !(approverDeviceId || defaultApproverId)}
                    onClick={() =>
                      void runAction('sas-reveal', async () => {
                        const targetApprover = (approverDeviceId || defaultApproverId).trim()
                        const res = await window.kettu?.teams?.lockAndRevealSas(
                          teamId,
                          targetApprover,
                        )
                        if (res?.ok && res.data) {
                          setRevealedSas(res.data.safetyCode)
                        } else if (res && !res.ok) {
                          setError(formatTeamError(t, res.code))
                        }
                      })
                    }
                  >
                    {t('teamWorkspace.devices.sasRevealBtn')}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </TeamCard>

      <Head title={t('teamWorkspace.devices.devicesHeading')} />
      <TeamCard>
        {detail.devices.length === 0 ? (
          <TeamLine title={emptyText(t, detail.summary, 'teamWorkspace.devices.devicesEmpty')} />
        ) : (
          detail.devices.map((dev) => {
            const isOwn = dev.accountId === detail.summary.myAccountId
            const canRevoke =
              !dev.revoked &&
              (isOwn || isManager) &&
              dev.kind !== 'team-recovery' &&
              dev.kind !== 'company-recovery'
            return (
              <TeamItem
                key={dev.deviceId}
                mark={<TeamIcon icon={ComputerIcon} size={16} />}
                name={`${dev.ownerName ?? dev.deviceId.slice(0, 8)} · ${
                  dev.kind === 'phone'
                    ? t('teamWorkspace.common.devicePhone')
                    : dev.kind === 'computer'
                      ? t('teamWorkspace.common.deviceComputer')
                      : t('teamWorkspace.common.deviceRecovery')
                }`}
                badge={
                  <span className="inline-flex items-center gap-1.5">
                    {dev.isCurrentDevice && (
                      <Pill tone="primary">{t('teamWorkspace.devices.thisDeviceTag')}</Pill>
                    )}
                    {dev.revoked && (
                      <Pill tone="neutral">{t('teamWorkspace.common.statusRemoved')}</Pill>
                    )}
                  </span>
                }
                lines={<TeamMono>{dev.fingerprint}</TeamMono>}
              >
                {canRevoke && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={blocked}
                    onClick={() =>
                      void runAction(`revoke:${dev.deviceId}`, async () => {
                        const res = await window.kettu?.teams?.revokeDevice(teamId, dev.deviceId)
                        if (res && !res.ok) setError(formatTeamError(t, res.code))
                      })
                    }
                  >
                    {t('teamWorkspace.devices.revokeDevice')}
                  </Button>
                )}
              </TeamItem>
            )
          })
        )}
      </TeamCard>

      <Head title={t('teamWorkspace.devices.rekeyHeading')} />
      <TeamCard>
        <TeamLine
          title={
            isAlarm
              ? t('teamWorkspace.devices.rekeyAlarm')
              : detail.rekeyTasks.length > 0
                ? t('teamWorkspace.devices.rekeyPending', { count: detail.rekeyTasks.length })
                : t('teamWorkspace.devices.rekeyHealthy')
          }
        >
          {!isWebShrinkOnly && isApproved && isManager && (
            <Button
              size="sm"
              variant="secondary"
              disabled={blocked}
              onClick={() =>
                void runAction('rotate-keys', async () => {
                  const res = await window.kettu?.teams?.rotateScopeKeys(teamId)
                  if (res && !res.ok) setError(formatTeamError(t, res.code))
                })
              }
            >
              {busy === 'rotate-keys' ? (
                <Spinner className="size-3.5" />
              ) : (
                t('teamWorkspace.devices.rotateNow')
              )}
            </Button>
          )}
        </TeamLine>
      </TeamCard>

      {!isWebShrinkOnly && (
        <>
          <Head title={t('teamWorkspace.devices.recoveryHeading')} />
          <TeamCard>
            {isOwner && isApproved && (
              <TeamLine title={t('teamWorkspace.devices.rotateYtrkBtn')}>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={blocked}
                  icon={<TeamIcon icon={Key01Icon} size={14} />}
                  onClick={() =>
                    void runAction('prep-ytrk-rot', async () => {
                      const res = await window.kettu?.teams?.prepareRecoveryCode(3)
                      if (res?.ok && res.data) {
                        setRotateYtrkDraft(res.data)
                        setRotateYtrkAnswers({})
                      } else if (res && !res.ok) {
                        setError(formatTeamError(t, res.code))
                      }
                    })
                  }
                >
                  {t('teamWorkspace.devices.rotateYtrkBtn')}
                </Button>
              </TeamLine>
            )}

            {rotateYtrkDraft && (
              <div className="px-4 pb-4">
                <RecoveryCodeConfirmPanel
                  prepared={rotateYtrkDraft}
                  answers={rotateYtrkAnswers}
                  onAnswerChange={(idx, val) =>
                    setRotateYtrkAnswers((prev) => ({ ...prev, [idx]: val }))
                  }
                />
                <div className="yy-team-buttons mt-2 justify-end">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      void window.kettu?.teams?.cancelRecoveryDraft(rotateYtrkDraft.draftToken)
                      setRotateYtrkDraft(null)
                    }}
                  >
                    {t('teamWorkspace.common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!recoveryAnswersMatch(rotateYtrkDraft, rotateYtrkAnswers) || blocked}
                    onClick={() =>
                      void runAction('commit-ytrk-rot', async () => {
                        const res = await window.kettu?.teams?.rotateTeamRecoveryCode({
                          teamId,
                          recoveryDraftToken: rotateYtrkDraft.draftToken,
                          confirmedGroups: buildConfirmedGroups(rotateYtrkDraft, rotateYtrkAnswers),
                        })
                        if (res?.ok) setRotateYtrkDraft(null)
                        else if (res && !res.ok) setError(formatTeamError(t, res.code))
                      })
                    }
                  >
                    {t('teamWorkspace.common.save')}
                  </Button>
                </div>
              </div>
            )}

            <TeamLine
              title={t('teamWorkspace.devices.recoverTeamHeading')}
              note={t('teamWorkspace.devices.recoverCodeLabel')}
            />
            <div className="px-4 pb-3">
              <div className="yy-team-input-row max-w-none">
                <input
                  type="text"
                  className="yy-team-input max-w-none"
                  aria-label={t('teamWorkspace.devices.recoverCodeLabel')}
                  placeholder={t('teamWorkspace.devices.recoverCodePlaceholder')}
                  value={recoverCode}
                  onChange={(e) => setRecoverCode(e.target.value)}
                />
                <Button
                  size="sm"
                  disabled={!recoverCode.trim() || isYcrsInput || blocked}
                  onClick={() =>
                    void runAction('recover-team', async () => {
                      if (!recoverNewDraft) {
                        const prep = await window.kettu?.teams?.prepareRecoveryCode(3)
                        if (prep?.ok && prep.data) {
                          setRecoverNewDraft(prep.data)
                          setRecoverNewAnswers({})
                        } else if (prep && !prep.ok) {
                          setError(formatTeamError(t, prep.code))
                        }
                        return
                      }
                      const res = await window.kettu?.teams?.recoverTeamWithCode({
                        teamId,
                        recoveryCode: recoverCode.trim(),
                        newRecoveryDraftToken: recoverNewDraft.draftToken,
                        confirmedGroups: buildConfirmedGroups(recoverNewDraft, recoverNewAnswers),
                      })
                      if (res?.ok) {
                        setRecoverCode('')
                        setRecoverNewDraft(null)
                      } else if (res && !res.ok) {
                        setError(
                          res.code === 'offline_only'
                            ? t('teamWorkspace.devices.ycrsBlocked')
                            : formatTeamError(t, res.code),
                        )
                      }
                    })
                  }
                >
                  {t('teamWorkspace.devices.recoverTeamBtn')}
                </Button>
              </div>
              {isYcrsInput && (
                <div className="yy-team-inline-error px-0 pt-2" role="alert">
                  {t('teamWorkspace.devices.ycrsBlocked')}
                </div>
              )}
              {recoverNewDraft && (
                <div className="mt-2">
                  <RecoveryCodeConfirmPanel
                    prepared={recoverNewDraft}
                    answers={recoverNewAnswers}
                    onAnswerChange={(idx, val) =>
                      setRecoverNewAnswers((prev) => ({ ...prev, [idx]: val }))
                    }
                  />
                </div>
              )}
            </div>

            {detail.projects.length > 0 && (
              <>
                <TeamLine title={t('teamWorkspace.devices.recoverProjectHeading')} />
                <div className="grid gap-2 px-4 pb-4">
                  <div className="yy-team-input-row max-w-none">
                    <select
                      className="yy-team-select"
                      aria-label={t('teamWorkspace.devices.recoverProjectSelect')}
                      value={recoverProjId}
                      onChange={(e) => setRecoverProjId(e.target.value)}
                    >
                      <option value="">{t('teamWorkspace.devices.recoverProjectSelect')}</option>
                      {detail.projects.map((p) => (
                        <option key={p.projectId} value={p.projectId}>
                          {p.name ?? p.code}
                        </option>
                      ))}
                    </select>
                    <select
                      className="yy-team-select"
                      aria-label={t('teamWorkspace.devices.recoverProjectLead')}
                      value={recoverProjLead}
                      onChange={(e) => setRecoverProjLead(e.target.value)}
                    >
                      <option value="">{t('teamWorkspace.devices.recoverProjectLead')}</option>
                      {detail.members
                        .filter((m) => m.status === 'active')
                        .map((m) => (
                          <option key={m.accountId} value={m.accountId}>
                            {m.displayName || m.accountId.slice(0, 8)}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="yy-team-input-row max-w-none">
                    <input
                      type="text"
                      className="yy-team-input max-w-none"
                      aria-label={t('teamWorkspace.devices.recoverProjectCodeLabel')}
                      placeholder={t('teamWorkspace.devices.recoverProjectCode')}
                      value={recoverProjCode}
                      onChange={(e) => setRecoverProjCode(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={
                        !recoverProjId || !recoverProjLead || !recoverProjCode.trim() || blocked
                      }
                      onClick={() =>
                        void runAction('recover-proj', async () => {
                          const res = await window.kettu?.teams?.recoverEmptyProjectWithCode({
                            teamId,
                            projectId: recoverProjId,
                            recoveryCode: recoverProjCode.trim(),
                            newLeadAccountId: recoverProjLead,
                          })
                          if (res?.ok) {
                            setRecoverProjCode('')
                            setInfoNotice(t('teamWorkspace.members.checklistDone'))
                          } else if (res && !res.ok) {
                            setError(formatTeamError(t, res.code))
                          }
                        })
                      }
                    >
                      {t('teamWorkspace.devices.recoverProjectBtn')}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </TeamCard>

          <Head title={t('teamWorkspace.devices.transferHeading')} />
          <TeamCard>
            {!isOwner ? (
              <div className="px-4 py-3">
                {myTransferAccept ? (
                  <div className="grid gap-2">
                    <p className="yy-team-status-hero__body">
                      {t('teamWorkspace.devices.transferAcceptActive', {
                        expires: myTransferAccept.expiresAt,
                      })}
                    </p>
                    <div>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={blocked}
                        onClick={() =>
                          void runAction('revoke-ta', async () => {
                            await window.kettu?.teams?.revokeTransferAccept(teamId)
                          })
                        }
                      >
                        {t('teamWorkspace.devices.transferAcceptCancel')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="grid gap-2">
                    <p className="yy-team-status-hero__sub">
                      {t('teamWorkspace.devices.transferAcceptHint')}
                    </p>
                    {!transferAcceptDraft ? (
                      <div>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!isApproved || blocked}
                          onClick={() =>
                            void runAction('prep-ta', async () => {
                              const res = await window.kettu?.teams?.prepareRecoveryCode(3)
                              if (res?.ok && res.data) {
                                setTransferAcceptDraft(res.data)
                                setTransferAcceptAnswers({})
                              } else if (res && !res.ok) {
                                setError(formatTeamError(t, res.code))
                              }
                            })
                          }
                        >
                          {t('teamWorkspace.devices.transferAcceptBtn')}
                        </Button>
                      </div>
                    ) : (
                      <>
                        <RecoveryCodeConfirmPanel
                          prepared={transferAcceptDraft}
                          answers={transferAcceptAnswers}
                          onAnswerChange={(idx, val) =>
                            setTransferAcceptAnswers((prev) => ({ ...prev, [idx]: val }))
                          }
                        />
                        <div className="yy-team-buttons justify-end">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              void window.kettu?.teams?.cancelRecoveryDraft(
                                transferAcceptDraft.draftToken,
                              )
                              setTransferAcceptDraft(null)
                            }}
                          >
                            {t('teamWorkspace.common.cancel')}
                          </Button>
                          <Button
                            size="sm"
                            disabled={
                              !recoveryAnswersMatch(transferAcceptDraft, transferAcceptAnswers) ||
                              blocked
                            }
                            onClick={() =>
                              void runAction('commit-ta', async () => {
                                const res = await window.kettu?.teams?.prepareTransferAccept({
                                  teamId,
                                  recoveryDraftToken: transferAcceptDraft.draftToken,
                                  confirmedGroups: buildConfirmedGroups(
                                    transferAcceptDraft,
                                    transferAcceptAnswers,
                                  ),
                                })
                                if (res?.ok) setTransferAcceptDraft(null)
                                else if (res && !res.ok) setError(formatTeamError(t, res.code))
                              })
                            }
                          >
                            {t('teamWorkspace.common.confirm')}
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="grid gap-3 px-4 py-3">
                <p className="yy-team-status-hero__sub">
                  {t('teamWorkspace.devices.transferExecuteHint')}
                </p>
                {detail.transferAccepts.length === 0 ? (
                  <p className="yy-team-status-hero__body">
                    {t('teamWorkspace.devices.transferNoCandidates')}
                  </p>
                ) : (
                  <>
                    <select
                      className="yy-team-select"
                      aria-label={t('teamWorkspace.devices.transferTargetLabel')}
                      value={transferTargetId}
                      onChange={(e) => setTransferTargetId(e.target.value)}
                    >
                      <option value="">{t('teamWorkspace.devices.transferTargetLabel')}</option>
                      {detail.transferAccepts.map((cand) => (
                        <option key={cand.accountId} value={cand.accountId}>
                          {cand.accountName ?? cand.accountId.slice(0, 8)}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      className="yy-team-input max-w-none"
                      aria-label={t('teamWorkspace.devices.transferOldCodeLabel')}
                      placeholder={t('teamWorkspace.devices.transferOldCodeLabel')}
                      value={transferOldCode}
                      onChange={(e) => setTransferOldCode(e.target.value)}
                    />
                    {!transferOldCode.trim() && (
                      <span className="yy-team-status-hero__sub">
                        {t('teamWorkspace.devices.transferNoOldCodeWarn')}
                      </span>
                    )}
                    <div>
                      <Button
                        size="sm"
                        disabled={!transferTargetId || !isApproved || blocked}
                        onClick={() =>
                          void runAction('exec-transfer', async () => {
                            const res = await window.kettu?.teams?.executeOwnerTransfer({
                              teamId,
                              newOwnerAccountId: transferTargetId,
                              ...(transferOldCode.trim()
                                ? { oldRecoveryCode: transferOldCode.trim() }
                                : {}),
                            })
                            if (res?.ok) {
                              setTransferTargetId('')
                              setTransferOldCode('')
                              setInfoNotice(t('teamWorkspace.members.checklistDone'))
                            } else if (res && !res.ok) {
                              setError(formatTeamError(t, res.code))
                            }
                          })
                        }
                      >
                        {t('teamWorkspace.devices.transferExecuteBtn')}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}
          </TeamCard>
        </>
      )}
    </TeamPageLayout>
  )
}
