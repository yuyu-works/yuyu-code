// Full-page Devices & security: letting this computer in, the team's approved devices, its keys,
// recovery codes, handing over ownership, and what is left after a removal.

import { useState } from 'react'
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  ComputerIcon,
  Key01Icon,
  RefreshIcon,
  SecurityCheckIcon,
  Shield01Icon,
  SmartPhone01Icon,
} from '@hugeicons/core-free-icons'
import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import type {
  Method4PreviewConfirmation,
  PreparedRecoveryCode,
  TeamDetailSnapshot,
  TeamDeviceRecord,
  TeamRemovalTarget,
  TeamRestoreReport,
} from '@shared/teams'
import { Spinner } from '@renderer/components/ui/spinner'
import { monthDayTime } from '@renderer/lib/format'
import { isWeb } from '@renderer/lib/platform'
import { useAccountStore } from '@renderer/stores/account'
import { cancelInstanceSignIn, signInInstance, useInstancesStore } from '@renderer/stores/instances'
import {
  selectActiveTeam,
  syncAllTeams,
  syncSingleTeam,
  useIsWebShrinkOnly,
  useTeamDetail,
  useTeamPolling,
  useTeamsStore,
} from '@renderer/stores/teams'
import { openNewSession, openSettings, useViewStore } from '@renderer/stores/view'
import { useConfirmDialog } from './confirm-dialog'
import { OwnDeviceCard } from './own-device-card'
import { RecoveryCodeConfirmPanel } from './recovery-code-panel'
import { TeamConnectionNotice } from './team-connection'
import { formatResyncError, formatTeamError, useTeamText, useTeamWorkspaceText } from './team-i18n'
import { TeamPeopleNotices, TeamWebNotice } from './team-notices'
import { manageCopies } from './tasks/left'
import { RemoveQuestion } from './tasks/remove-question'
import { RolledBackNotice, TeamRestoreNotice } from './team-restore'
import {
  declinedOwnerDevice,
  deviceKindText,
  emptyText,
  keyringHelpText,
  ownDeviceText,
  personName,
  teamLockNotice,
} from './team-status-format'
import {
  buildConfirmedGroups,
  isTeamAway,
  isYcrsShareInput,
  otherOwnDevices,
  recoveryAnswersMatch,
  restoreStep,
  rolledBackItems,
} from './team-ui-model'
import {
  Button,
  ControlError,
  Head,
  Pill,
  SetInput,
  SettingSelect,
  TeamCard,
  TeamCardSkeleton,
  TeamIcon,
  TeamItem,
  TeamLine,
  TeamMono,
  TeamPageLayout,
  TeamQuiet,
} from './team-parts'

const DEVICE_ICON: Record<TeamDeviceRecord['kind'], typeof ComputerIcon> = {
  computer: ComputerIcon,
  phone: SmartPhone01Icon,
  'team-recovery': Key01Icon,
  'project-recovery': Key01Icon,
  'company-recovery': Key01Icon,
}

/** Kinds that someone holds in their hands. The others are recovery codes and keys. */
const LIVE: Partial<Record<TeamDeviceRecord['kind'], true>> = { computer: true, phone: true }

/** This computer first, then the user's other devices, then everyone else's. */
function deviceOrder(accountId: string) {
  const rank = (d: TeamDeviceRecord) => (d.isCurrentDevice ? 0 : d.accountId === accountId ? 1 : 2)
  return (a: TeamDeviceRecord, b: TeamDeviceRecord) => rank(a) - rank(b)
}

export interface TeamDevicesPageProps {
  teamId: string
}

export default function TeamDevicesPage({ teamId }: TeamDevicesPageProps) {
  const loaded = useTeamsStore((s) => s.loaded)
  const syncing = useTeamsStore((s) => s.syncing)
  const detail = useTeamDetail(teamId)
  const { t } = useTeamWorkspaceText(detail?.summary.company === false)
  const isWebShrinkOnly = useIsWebShrinkOnly() || isWeb

  const officialId = useAccountStore((s) =>
    s.status?.state === 'signed-in' ? s.status.account.id : null,
  )
  const session = useInstancesStore((s) =>
    detail ? s.snapshot?.accounts[detail.summary.instanceId] : undefined,
  )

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
  const [restored, setRestored] = useState<TeamRestoreReport | null>(null)
  const [requested, request] = useState<Extract<TeamRemovalTarget, { of: 'team' }> | null>(null)

  const { dialog, confirm, confirmEnrollment } = useConfirmDialog()

  const asked = detail?.myPendingEnrollment
  const waits = Boolean(asked && !asked.expired && !asked.sasTimedOut)
  useTeamPolling(detail?.summary, !waits ? null : asked?.challenges.length ? 4_000 : 10_000)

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

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (busy) return
    setBusy(key)
    setError(null)
    setInfoNotice(null)
    try {
      await fn()
    } catch {
      setError(formatTeamError(t, 'service'))
    } finally {
      setBusy(null)
    }
  }

  const dismissTeam = async () => {
    const page = useViewStore.getState().main
    const res = await window.kettu?.teams?.dismissRemovedTeam(teamId)
    if (res && !res.ok) return setError(formatTeamError(t, res))
    if (page !== useViewStore.getState().main) return
    await selectActiveTeam(null)
    if (page === useViewStore.getState().main) openNewSession(null, null)
  }
  const { instanceId, myAccountId } = detail.summary
  // Sign-in can change the account before the team snapshot catches up.
  const official = instanceId === OFFICIAL_INSTANCE_ID
  const signingIn = !official && session?.state === 'signing-in'
  const signedInId = official
    ? officialId
    : signingIn || session?.state === 'signed-in'
      ? session?.account?.id
      : null
  const removing =
    requested?.teamId === teamId &&
    requested.instanceId === instanceId &&
    requested.myAccountId === myAccountId
  const askToRemove = () => {
    setError(null)
    request({ of: 'team', teamId, instanceId, myAccountId })
  }
  const removeQuestion = (action: string, dismissIfEmpty = false) =>
    requested && (
      <RemoveQuestion
        target={requested}
        dismissIfEmpty={dismissIfEmpty}
        action={action}
        onCancel={() => request(null)}
        onAnswer={(answer) => {
          request(null)
          if (answer.ok) openNewSession(null, null)
          else setError(formatTeamError(t, answer))
        }}
      />
    )

  const sendRequest = (alarmId?: string) =>
    void runAction('enroll-own', async () => {
      const res = await window.kettu?.teams?.startOwnDeviceEnrollment(
        teamId,
        detail.summary.instanceId,
        alarmId,
      )
      if (res && !res.ok) setError(formatTeamError(t, res))
    })

  const requestApproval = () => confirmEnrollment(detail.summary, sendRequest)

  // Frame B7: Full-page removed-from-team state
  if (detail.summary.myDeviceStatus === 'removed' || detail.summary.removedInfo) {
    const revoked = detail.summary.removedInfo?.deviceRevoked
    return (
      <TeamPageLayout
        glyph={Shield01Icon}
        title={detail.summary.name}
        state={<span>{ownDeviceText(t, detail.summary)}</span>}
        tone="warn"
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={Shield01Icon} size={18} />
              <h1>
                {revoked
                  ? t(
                      revoked === 'self'
                        ? 'teamWorkspace.devices.selfRevokedTitle'
                        : 'teamWorkspace.devices.revokedTitle',
                    )
                  : t('teamWorkspace.devices.removedTitle', { team: detail.summary.name })}
              </h1>
            </div>
            <p className="yy-team-status-hero__body">
              {t(
                revoked ? 'teamWorkspace.devices.revokedBody' : 'teamWorkspace.devices.removedBody',
              )}
            </p>
            {error && (
              <p role="alert" className="yy-team-inline-error">
                {error}
              </p>
            )}
            {!removing && (
              <div className="yy-team-buttons">
                {revoked && !isWebShrinkOnly && (
                  <Button
                    size="md"
                    disabled={busy !== null || signedInId !== myAccountId}
                    onClick={requestApproval}
                  >
                    {t('teamWorkspace.devices.requestAgainBtn')}
                  </Button>
                )}
                <Button
                  size="md"
                  loading={busy !== null}
                  onClick={() =>
                    manageCopies ? askToRemove() : void runAction('dismiss', dismissTeam)
                  }
                >
                  {t('teamWorkspace.devices.dismissRemoved')}
                </Button>
              </div>
            )}
          </div>
          {dialog}
          {removing && (
            <div className="yy-team-remove-box">
              {removeQuestion(t('teamWorkspace.devices.dismissRemoved'), true)}
            </div>
          )}
        </TeamCard>
      </TeamPageLayout>
    )
  }

  const isOwner = detail.summary.myRole === 'owner'
  const isManager = isOwner || detail.summary.myRole === 'admin'
  const isApproved = detail.summary.myDeviceStatus === 'approved'
  const isLocked = detail.summary.lockState.level !== 'none'
  // New keys replace one that does not open, so this pause ends without the server's help.
  const badKey = isLocked && detail.summary.lockState.reasonCode === 'invalid_envelope'
  // An owner without another usable device needs to resync before using the recovery code.
  const { reasonCode } = detail.summary.lockState
  const canResync =
    declinedOwnerDevice(detail.summary) ||
    (reasonCode !== 'code_mismatch' &&
      reasonCode !== 'code_mismatch_approved' &&
      reasonCode !== 'approver_mismatch')
  const isMissing = isLocked && !detail.summary.updateRequired && reasonCode === 'team_missing'
  const wentBack = isWebShrinkOnly ? [] : rolledBackItems(detail)
  // These have a notice of their own, which says what to do about them.
  const isExplained =
    (wentBack.length > 0 && detail.summary.lockState.reasonCode === 'content_rolled_back') ||
    (isMissing && restoreStep(detail.summary) === 'wait')
  const removeMissingTitle = t('teamWorkspace.devices.removeMissingTitle', {
    team: detail.summary.name,
  })
  const canRekey = !isWebShrinkOnly && isApproved && isManager && (!isLocked || badKey)
  const notice = teamLockNotice(t, detail.summary, canRekey)
  const blocked = busy !== null || isTeamAway(detail.summary)
  const others = otherOwnDevices(detail)
  const status = detail.summary.myDeviceStatus
  const toConfirm = isWebShrinkOnly ? null : detail.summary.method4Confirmation
  // The keys of a computer that is in, or is about to be, only come once the keyring opens.
  const notIn = !isWebShrinkOnly && !isApproved && !toConfirm && status !== 'keyring-unavailable'
  const devices = detail.devices
    .filter((d) => !d.revoked && (!notIn || others.includes(d)))
    .sort(deviceOrder(detail.summary.myAccountId))
  const emptyProjects = detail.projects.filter((p) => p.empty)
  const myTransferAccept = detail.transferAccepts.find((entry) => entry.isMyAcceptance)

  const resync = () =>
    void runAction('resync', async () => {
      const res = await window.kettu?.teams?.resyncScope(teamId)
      if (res && !res.ok) setError(formatResyncError(t, res))
    })

  const compareRecords = () =>
    void runAction('replay', async () => {
      setRestored(null)
      const res = await window.kettu?.teams?.replayRestoreHistory(teamId)
      if (!res) return
      if (res.ok) setRestored(res.data)
      else if (res.code === 'restore_over') setInfoNotice(formatTeamError(t, res))
      else setError(t('teamWorkspace.restore.brokeOff', { reason: formatTeamError(t, res) }))
    })

  const goOnWithOlder = () =>
    void runAction('go-on', async () => {
      const res = await window.kettu?.teams?.acceptRolledBack(teamId, wentBack)
      if (res && !res.ok) setError(formatResyncError(t, res))
    })

  const revealCode = async (approverDeviceId: string): Promise<string | null> => {
    let code: string | null = null
    await runAction('sas-reveal', async () => {
      const res = await window.kettu?.teams?.lockAndRevealSas(teamId, approverDeviceId)
      if (res?.ok) code = res.data.safetyCode
      else if (res) setError(formatTeamError(t, res))
    })
    return code
  }

  const answerCode = (requestId: string, matches: boolean) =>
    void runAction('sas-answer', async () => {
      const res = await window.kettu?.teams?.answerSafetyCode(teamId, requestId, matches)
      if (res && !res.ok) setError(formatTeamError(t, res))
    })

  const askToRevoke = (dev: TeamDeviceRecord, saidLast = false) => {
    const isOwn = dev.accountId === detail.summary.myAccountId
    const isLast =
      saidLast ||
      (isOwn && devices.filter((d) => d.accountId === dev.accountId && d.kind in LIVE).length === 1)
    confirm({
      title: dev.isCurrentDevice
        ? t('teamWorkspace.devices.revokeThisTitle')
        : t('teamWorkspace.devices.revokeTitle', {
            name: personName(t, detail, dev.accountId, dev.ownerName),
            device: deviceKindText(t, dev.kind),
          }),
      body: !isLast
        ? t('teamWorkspace.devices.revokeBody')
        : isOwner
          ? t('teamWorkspace.devices.revokeLastOwnerBody')
          : t('teamWorkspace.devices.revokeLastBody'),
      action: t('teamWorkspace.devices.revokeDevice'),
      run: () =>
        void runAction(`revoke:${dev.deviceId}`, async () => {
          const res = await window.kettu?.teams?.revokeDevice(teamId, dev.deviceId, isLast)
          if (!res || res.ok) return
          // Another device may have gone since this page was read.
          if (res.code === 'last_device' && !isLast) askToRevoke(dev, true)
          else setError(formatTeamError(t, res))
        }),
    })
  }

  return (
    <TeamPageLayout
      glyph={SecurityCheckIcon}
      title={`${detail.summary.name} · ${t('teamWorkspace.devices.title')}`}
      state={
        isWebShrinkOnly ? undefined : (
          <span>
            {isLocked
              ? t('teamWorkspace.common.statusLocked')
              : isApproved
                ? t('teamWorkspace.devices.thisDeviceApproved')
                : ownDeviceText(t, detail.summary, asked)}
          </span>
        )
      }
      tone={isWebShrinkOnly ? undefined : isLocked ? 'fail' : isApproved ? 'ok' : 'warn'}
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
          <TeamConnectionNotice summary={detail.summary} waiting={!isApproved && waits} />
          {isWebShrinkOnly && <TeamWebNotice />}
          {!isWebShrinkOnly && detail.summary.myDeviceStatus === 'keyring-unavailable' && (
            <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.common.keyringUnavailableTitle')}</b>
                <span>{keyringHelpText(t)}</span>
              </div>
              {/* Only a sync of everything looks at the keyring again. */}
              <Button
                size="sm"
                variant="secondary"
                disabled={syncing}
                icon={<TeamIcon icon={RefreshIcon} size={14} />}
                onClick={() => void syncAllTeams()}
              >
                {t('teamWorkspace.common.retry')}
              </Button>
            </div>
          )}
          <TeamPeopleNotices detail={detail} />
          <TeamRestoreNotice
            detail={detail}
            report={restored}
            disabled={blocked}
            onCompare={compareRecords}
          />
          {wentBack.length > 0 && (
            <RolledBackNotice
              detail={detail}
              items={wentBack}
              disabled={blocked}
              confirm={confirm}
              onGoOn={goOnWithOlder}
              onResync={resync}
            />
          )}
          {isLocked && !isExplained && (
            <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{notice.title}</b>
                <span>{notice.body}</span>
              </div>
              <div className="yy-team-buttons">
                {canResync && (
                  <Button size="sm" variant="secondary" disabled={blocked} onClick={resync}>
                    {t('teamWorkspace.devices.resyncBtn')}
                  </Button>
                )}
                {isMissing && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null || removing}
                    onClick={() =>
                      manageCopies
                        ? askToRemove()
                        : confirm({
                            title: removeMissingTitle,
                            body: t('teamWorkspace.devices.removeMissingBody'),
                            action: t('teamWorkspace.devices.removeMissing'),
                            run: () => void runAction('remove-missing', dismissTeam),
                          })
                    }
                  >
                    {t('teamWorkspace.devices.removeMissing')}
                  </Button>
                )}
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

      {dialog}

      {isMissing && !isExplained && removing && (
        <TeamCard>
          <div
            className="yy-team-remove-box"
            role="alertdialog"
            aria-labelledby="yy-remove-title"
            aria-describedby="yy-remove-keys"
          >
            <b id="yy-remove-title">{removeMissingTitle}</b>
            <p id="yy-remove-keys" className="yy-team-remove-box__keys">
              {t('teamWorkspace.devices.removeMissingBody')}
            </p>
            {removeQuestion(t('teamWorkspace.devices.removeMissing'))}
          </div>
        </TeamCard>
      )}

      {toConfirm && (
        <ConfirmTeamCard
          detail={detail}
          joined={toConfirm}
          disabled={busy !== null}
          onKeep={() =>
            void runAction('m4-accept', async () => {
              const res = await window.kettu?.teams?.confirmMethod4Join(teamId, true)
              if (res && !res.ok) setError(formatTeamError(t, res))
            })
          }
          onLeave={() =>
            confirm({
              title: t('teamWorkspace.devices.method4LeaveTitle', { team: detail.summary.name }),
              body: t('teamWorkspace.devices.method4LeaveBody'),
              action: t('teamWorkspace.devices.method4LeaveBtn'),
              run: () =>
                void runAction('m4-reject', async () => {
                  const res = await window.kettu?.teams?.confirmMethod4Join(teamId, false)
                  if (res && !res.ok) setError(formatTeamError(t, res))
                }),
            })
          }
        />
      )}

      {notIn && (
        <OwnDeviceCard
          detail={detail}
          busy={busy !== null}
          blocked={blocked || !!detail.summary.pendingRecovery}
          onRequest={requestApproval}
          onReveal={revealCode}
          onAnswer={answerCode}
        />
      )}

      {(notIn || (!isWebShrinkOnly && detail.summary.pendingRecoveryId)) &&
        isOwner &&
        signedInId === myAccountId && (
          <OwnerRecovery
            key={`${instanceId}/${teamId}/${myAccountId}`}
            teamId={teamId}
            instanceId={instanceId}
            blocked={blocked || isLocked}
            submitting={busy === 'recover-team'}
            pending={!!detail.summary.pendingRecovery}
            retryPending={detail.summary.pendingRecoveryId}
            signingIn={signingIn}
            runAction={runAction}
            setError={setError}
          />
        )}

      {!toConfirm && (!notIn || devices.length > 0) && (
        <>
          <Head title={t('teamWorkspace.devices.devicesHeading')} />
          <TeamCard>
            {!detail.summary.company && (
              <TeamQuiet text={t('teamWorkspace.devices.deviceVisibility')} />
            )}
            {devices.length === 0 ? (
              <TeamQuiet
                text={emptyText(t, detail.summary, 'teamWorkspace.devices.devicesEmpty')}
              />
            ) : (
              devices.map((dev) => (
                <TeamItem
                  key={dev.deviceId}
                  mark={<TeamIcon icon={DEVICE_ICON[dev.kind]} size={16} />}
                  name={
                    dev.accountId && dev.kind in LIVE
                      ? `${personName(t, detail, dev.accountId, dev.ownerName)} · ${deviceKindText(t, dev.kind)}`
                      : deviceKindText(t, dev.kind)
                  }
                  badge={
                    dev.isCurrentDevice && <Pill>{t('teamWorkspace.devices.thisDeviceTag')}</Pill>
                  }
                  lines={dev.fingerprint && <TeamMono>{dev.fingerprint}</TeamMono>}
                >
                  {(isWebShrinkOnly || isApproved) &&
                    (isManager || dev.accountId === detail.summary.myAccountId) &&
                    dev.kind in LIVE && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={blocked || isLocked}
                        onClick={() => askToRevoke(dev)}
                      >
                        {t('teamWorkspace.devices.revokeDevice')}
                      </Button>
                    )}
                </TeamItem>
              ))
            )}
          </TeamCard>
        </>
      )}

      {(isWebShrinkOnly || isApproved) && (
        <>
          <Head title={t('teamWorkspace.devices.rekeyHeading')} />
          <TeamCard>
            <TeamLine
              title={
                badKey
                  ? t('teamWorkspace.devices.rekeyBroken')
                  : isLocked
                    ? t('teamWorkspace.devices.rekeyAlarm')
                    : detail.rekeyTasks.length > 0
                      ? t('teamWorkspace.devices.rekeyPending', { count: detail.rekeyTasks.length })
                      : detail.summary.rekeyPending
                        ? formatTeamError(t, 'rekey_pending')
                        : t('teamWorkspace.devices.rekeyHealthy')
              }
            >
              {canRekey && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={blocked}
                  onClick={() =>
                    void runAction('rotate-keys', async () => {
                      const res = await window.kettu?.teams?.rotateScopeKeys(teamId)
                      if (res && !res.ok) setError(formatTeamError(t, res))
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
        </>
      )}

      {isApproved && isOwner && (
        <>
          <Head title={t('teamWorkspace.devices.recoveryHeading')} />
          <TeamCard>
            {!rotateYtrkDraft && (
              <TeamLine
                title={t('teamWorkspace.common.deviceTeamRecovery')}
                note={t('teamWorkspace.devices.rotateYtrkHint')}
              >
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={blocked || isLocked}
                  icon={<TeamIcon icon={Key01Icon} size={14} />}
                  onClick={() =>
                    void runAction('prep-ytrk-rot', async () => {
                      const res = await window.kettu?.teams?.prepareRecoveryCode(3)
                      if (res?.ok && res.data) {
                        setRotateYtrkDraft(res.data)
                        setRotateYtrkAnswers({})
                      } else if (res && !res.ok) {
                        setError(formatTeamError(t, res))
                      }
                    })
                  }
                >
                  {t('teamWorkspace.devices.rotateYtrkBtn')}
                </Button>
              </TeamLine>
            )}

            {rotateYtrkDraft && (
              <>
                {detail.summary.missingPreJoinKeys && (
                  <p className="px-4 py-2 text-small text-warning">
                    {t('teamWorkspace.errors.recoveryBeforeJoining')}
                  </p>
                )}
                <RecoveryCodeConfirmPanel
                  inCard
                  prepared={rotateYtrkDraft}
                  answers={rotateYtrkAnswers}
                  onAnswerChange={(idx, val) =>
                    setRotateYtrkAnswers((prev) => ({ ...prev, [idx]: val }))
                  }
                />
                <div className="yy-team-buttons justify-end pr-3 pb-3 pl-4">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy !== null}
                    onClick={() => {
                      void window.kettu?.teams?.cancelRecoveryDraft(rotateYtrkDraft.draftToken)
                      setRotateYtrkDraft(null)
                    }}
                  >
                    {t('teamWorkspace.common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    disabled={
                      !recoveryAnswersMatch(rotateYtrkDraft, rotateYtrkAnswers) ||
                      busy !== null ||
                      detail.summary.connection === 'signed-out' ||
                      isLocked
                    }
                    onClick={() =>
                      void runAction('commit-ytrk-rot', async () => {
                        const res = await window.kettu?.teams?.rotateTeamRecoveryCode({
                          teamId,
                          recoveryDraftToken: rotateYtrkDraft.draftToken,
                          confirmedGroups: buildConfirmedGroups(rotateYtrkDraft, rotateYtrkAnswers),
                        })
                        if (res?.ok) setRotateYtrkDraft(null)
                        else if (res && !res.ok) setError(formatTeamError(t, res))
                      })
                    }
                  >
                    {t('teamWorkspace.common.save')}
                  </Button>
                </div>
              </>
            )}

            {emptyProjects.length > 0 && (
              <>
                <TeamLine title={t('teamWorkspace.devices.recoverProjectHeading')} />
                <div className="yy-team-fields">
                  <SettingSelect
                    fullWidth
                    label={t('teamWorkspace.devices.recoverProjectSelect')}
                    placeholder={t('teamWorkspace.devices.recoverProjectSelect')}
                    value={recoverProjId}
                    options={emptyProjects.map((p) => ({
                      value: p.projectId,
                      label: p.name ?? p.code,
                    }))}
                    onChange={setRecoverProjId}
                  />
                  <SettingSelect
                    fullWidth
                    label={t('teamWorkspace.devices.recoverProjectLead')}
                    placeholder={t('teamWorkspace.devices.recoverProjectLead')}
                    value={recoverProjLead}
                    options={detail.members
                      .filter((m) => m.status === 'active')
                      .map((m) => ({
                        value: m.accountId,
                        label: personName(t, detail, m.accountId),
                      }))}
                    onChange={setRecoverProjLead}
                  />
                  <div className="yy-team-input-row">
                    <SetInput
                      type="text"
                      spellCheck={false}
                      autoComplete="off"
                      aria-label={t('teamWorkspace.devices.recoverProjectCodeLabel')}
                      placeholder={t('teamWorkspace.devices.recoverProjectCode')}
                      value={recoverProjCode}
                      onChange={(e) => setRecoverProjCode(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={
                        !recoverProjId ||
                        !recoverProjLead ||
                        !recoverProjCode.trim() ||
                        blocked ||
                        isLocked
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
                            setError(formatTeamError(t, res))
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
        </>
      )}

      {isApproved && (
        <>
          <Head
            title={
              isOwner
                ? t('teamWorkspace.devices.transferHeading')
                : t('teamWorkspace.devices.transferAcceptHeading')
            }
          />
          <TeamCard>
            {!isOwner ? (
              myTransferAccept ? (
                <TeamLine
                  title={t('teamWorkspace.devices.transferAcceptActive', {
                    expires: monthDayTime(Date.parse(myTransferAccept.expiresAt)),
                  })}
                >
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={blocked}
                    onClick={() =>
                      void runAction('revoke-ta', async () => {
                        const res = await window.kettu?.teams?.revokeTransferAccept(teamId)
                        if (res && !res.ok) setError(formatTeamError(t, res))
                      })
                    }
                  >
                    {t('teamWorkspace.devices.transferAcceptCancel')}
                  </Button>
                </TeamLine>
              ) : (
                <>
                  <TeamQuiet text={t('teamWorkspace.devices.transferAcceptHint')}>
                    {!transferAcceptDraft && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={blocked || isLocked}
                        onClick={() =>
                          void runAction('prep-ta', async () => {
                            const res = await window.kettu?.teams?.prepareRecoveryCode(3)
                            if (res?.ok && res.data) {
                              setTransferAcceptDraft(res.data)
                              setTransferAcceptAnswers({})
                            } else if (res && !res.ok) {
                              setError(formatTeamError(t, res))
                            }
                          })
                        }
                      >
                        {t('teamWorkspace.devices.transferAcceptBtn')}
                      </Button>
                    )}
                  </TeamQuiet>
                  {transferAcceptDraft && (
                    <>
                      <RecoveryCodeConfirmPanel
                        inCard
                        prepared={transferAcceptDraft}
                        answers={transferAcceptAnswers}
                        onAnswerChange={(idx, val) =>
                          setTransferAcceptAnswers((prev) => ({ ...prev, [idx]: val }))
                        }
                      />
                      <div className="yy-team-buttons justify-end pr-3 pb-3 pl-4">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy !== null}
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
                            blocked ||
                            isLocked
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
                              else if (res && !res.ok) setError(formatTeamError(t, res))
                            })
                          }
                        >
                          {t('teamWorkspace.common.confirm')}
                        </Button>
                      </div>
                    </>
                  )}
                </>
              )
            ) : detail.transferAccepts.length === 0 ? (
              <TeamQuiet text={t('teamWorkspace.devices.transferNoCandidates')} />
            ) : (
              <>
                <TeamLine
                  title={t('teamWorkspace.devices.transferTargetLabel')}
                  note={t('teamWorkspace.devices.transferExecuteHint')}
                >
                  <SettingSelect
                    label={t('teamWorkspace.devices.transferTargetLabel')}
                    placeholder={t('teamWorkspace.project.membersPick')}
                    value={transferTargetId}
                    options={detail.transferAccepts.map((cand) => ({
                      value: cand.accountId,
                      label: personName(t, detail, cand.accountId, cand.accountName),
                    }))}
                    onChange={setTransferTargetId}
                  />
                </TeamLine>
                <TeamLine
                  title={t('teamWorkspace.devices.transferOldCodeLabel')}
                  note={t('teamWorkspace.devices.transferNoOldCodeWarn')}
                />
                <div className="pr-3 pb-4 pl-4">
                  <div className="yy-team-input-row">
                    <SetInput
                      type="text"
                      spellCheck={false}
                      autoComplete="off"
                      aria-label={t('teamWorkspace.devices.transferOldCodeLabel')}
                      placeholder={t('teamWorkspace.devices.recoverCodePlaceholder')}
                      value={transferOldCode}
                      onChange={(e) => setTransferOldCode(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={!transferTargetId || blocked || isLocked}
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
                            setError(formatTeamError(t, res))
                          }
                        })
                      }
                    >
                      {t('teamWorkspace.devices.transferExecuteBtn')}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </TeamCard>
        </>
      )}
    </TeamPageLayout>
  )
}

/** The original code belongs only to this account on this server, for as long as this form lives. */
function OwnerRecovery({
  teamId,
  instanceId,
  blocked,
  submitting,
  pending,
  retryPending,
  signingIn,
  runAction,
  setError,
}: {
  teamId: string
  instanceId: string
  blocked: boolean
  submitting: boolean
  pending: boolean
  retryPending?: string
  signingIn: boolean
  runAction: (key: string, fn: () => Promise<void>) => Promise<void>
  setError: (message: string) => void
}) {
  const { t } = useTeamWorkspaceText(instanceId === OFFICIAL_INSTANCE_ID)
  const { t: ty } = useTeamText()
  const [recoverCode, setRecoverCode] = useState('')
  const [recoverNewDraft, setRecoverNewDraft] = useState<PreparedRecoveryCode | null>(null)
  const [recoverNewAnswers, setRecoverNewAnswers] = useState<Record<number, string>>({})
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const [wasPending, setWasPending] = useState(pending)
  // A background refresh may resolve the proposal while this form is still open.
  if (pending !== wasPending) {
    setWasPending(pending)
    if (!pending) {
      setRecoverNewDraft(null)
      setRecoverNewAnswers({})
    }
  }
  const isYcrsInput = isYcrsShareInput(recoverCode)
  const official = instanceId === OFFICIAL_INSTANCE_ID

  const signInAgain = () => {
    if (official) {
      // An official sign-in already in use can only be replaced from account settings.
      setRecoverCode('')
      openSettings('account')
    } else if (signingIn) {
      void cancelInstanceSignIn(instanceId)
    } else {
      void signInInstance(instanceId, { toast: true })
    }
  }

  return (
    <>
      <Head title={t('teamWorkspace.devices.recoverTeamHeading')} />
      {needsSignIn && (
        <div className="yy-team-banner mb-4" data-tone="warn" role="status">
          <div className="yy-team-banner__content">
            {official
              ? t('teamWorkspace.devices.recoverAccountSignIn')
              : t('teamWorkspace.devices.recoverSignIn')}
          </div>
          <Button size="sm" variant="secondary" onClick={signInAgain}>
            {signingIn
              ? ty('teamInstances.account.cancelSignIn')
              : ty('teamInstances.common.signInAgain')}
          </Button>
        </div>
      )}
      <TeamCard>
        {retryPending && (
          <TeamLine title={t('teamWorkspace.devices.recoverTeamBtn')}>
            <Button
              size="sm"
              disabled={blocked || signingIn || submitting}
              onClick={() =>
                void runAction('recover-team', async () => {
                  const result = await window.kettu?.teams?.recoverTeamWithCode({
                    teamId,
                    retryPending,
                  })
                  if (result && !result.ok) {
                    if (result.code === 'reauth_required') setNeedsSignIn(true)
                    else setError(formatTeamError(t, result))
                  } else if (result?.ok) {
                    setRecoverCode('')
                  }
                })
              }
            >
              {t('teamWorkspace.common.retry')}
            </Button>
          </TeamLine>
        )}
        {!retryPending && (
          <>
            <TeamLine
              title={t('teamWorkspace.devices.recoverCodeLabel')}
              note={recoverNewDraft ? undefined : t('teamWorkspace.devices.recoverTeamHint')}
            />
            <div className="pr-3 pb-4 pl-4">
              <div className="yy-team-input-row">
                <SetInput
                  type="text"
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={isYcrsInput || undefined}
                  aria-label={t('teamWorkspace.devices.recoverCodeLabel')}
                  placeholder={t('teamWorkspace.devices.recoverCodePlaceholder')}
                  value={recoverCode}
                  readOnly={submitting || pending}
                  onChange={(e) => setRecoverCode(e.target.value)}
                />
                {!recoverNewDraft && (
                  <Button
                    size="sm"
                    disabled={!recoverCode.trim() || isYcrsInput || blocked || signingIn || pending}
                    onClick={() =>
                      void runAction('recover-prep', async () => {
                        const prep = await window.kettu?.teams?.prepareRecoveryCode(3)
                        if (prep?.ok) {
                          setNeedsSignIn(false)
                          setRecoverNewDraft(prep.data)
                          setRecoverNewAnswers({})
                        } else if (prep) {
                          setError(formatTeamError(t, prep))
                        }
                      })
                    }
                  >
                    {ty('teamInstances.common.next')}
                  </Button>
                )}
              </div>
              {isYcrsInput && (
                <div className="mt-2">
                  <ControlError wrap error={t('teamWorkspace.devices.ycrsBlocked')} />
                </div>
              )}
            </div>
          </>
        )}
        {recoverNewDraft && (
          <>
            <RecoveryCodeConfirmPanel
              inCard
              prepared={recoverNewDraft}
              answers={recoverNewAnswers}
              onAnswerChange={(idx, val) =>
                setRecoverNewAnswers((prev) => ({ ...prev, [idx]: val }))
              }
            />
            <div className="yy-team-buttons justify-end pr-3 pb-3 pl-4">
              <Button
                size="sm"
                variant="secondary"
                disabled={submitting || pending}
                onClick={() => {
                  void window.kettu?.teams?.cancelRecoveryDraft(recoverNewDraft.draftToken)
                  setRecoverNewDraft(null)
                  setRecoverNewAnswers({})
                }}
              >
                {t('teamWorkspace.common.cancel')}
              </Button>
              <Button
                size="sm"
                disabled={
                  !recoverCode.trim() ||
                  isYcrsInput ||
                  !recoveryAnswersMatch(recoverNewDraft, recoverNewAnswers) ||
                  pending ||
                  blocked ||
                  signingIn
                }
                onClick={() =>
                  void runAction('recover-team', async () => {
                    const res = await window.kettu?.teams?.recoverTeamWithCode({
                      teamId,
                      recoveryCode: recoverCode.trim(),
                      newRecoveryDraftToken: recoverNewDraft.draftToken,
                      confirmedGroups: buildConfirmedGroups(recoverNewDraft, recoverNewAnswers),
                    })
                    if (!res) return
                    // The connection notice handles sign-in during reconciliation. The replacement
                    // may already be active, so never tell the owner to discard it in that case.
                    if (!res.ok && res.recoveryDraft === 'pending') return
                    if (
                      res.ok ||
                      res.recoveryDraft === 'discard' ||
                      res.code === 'reauth_required'
                    ) {
                      if (!res.ok)
                        void window.kettu?.teams?.cancelRecoveryDraft(recoverNewDraft.draftToken)
                      setRecoverNewDraft(null)
                      setRecoverNewAnswers({})
                    }
                    if (res.ok) {
                      setRecoverCode('')
                    } else if (res.code === 'reauth_required') {
                      setNeedsSignIn(true)
                    } else {
                      setError(formatTeamError(t, res))
                    }
                  })
                }
              >
                {t('teamWorkspace.devices.recoverTeamBtn')}
              </Button>
            </div>
          </>
        )}
      </TeamCard>
    </>
  )
}

/** Joined with a web link, whose words nothing vouched for until this computer was let in. */
function ConfirmTeamCard({
  detail,
  joined,
  disabled,
  onKeep,
  onLeave,
}: {
  detail: TeamDetailSnapshot
  joined: Method4PreviewConfirmation
  disabled: boolean
  onKeep: () => void
  onLeave: () => void
}) {
  const { t } = useTeamWorkspaceText(!detail.summary.company)
  const { t: ty } = useTeamText()
  const { summary } = detail
  const owner = detail.members.find((m) => m.role === 'owner')
  return (
    <TeamCard>
      <div className="yy-team-status-hero">
        <div className="yy-team-status-hero__head" role="status">
          <TeamIcon icon={SecurityCheckIcon} size={18} />
          <h1>{t('teamWorkspace.devices.method4Title')}</h1>
        </div>
        <p className="yy-team-status-hero__body">{t('teamWorkspace.devices.method4Body')}</p>
      </div>
      <TeamLine title={t('teamWorkspace.common.team')}>
        <span className="yy-team-val">{summary.name}</span>
      </TeamLine>
      <TeamLine title={ty('teamInstances.invite.serverLabel')}>
        <span className="yy-team-val">
          <span>{summary.instanceName}</span>
          <TeamMono>{URL.parse(summary.instanceOrigin)?.host ?? summary.instanceOrigin}</TeamMono>
        </span>
      </TeamLine>
      {owner?.displayName && (
        <TeamLine title={t('teamWorkspace.common.roleOwner')}>
          <span className="yy-team-val">{owner.displayName}</span>
        </TeamLine>
      )}
      {summary.company && (
        <TeamLine title={ty('teamInstances.invite.recoveryLabel')}>
          <span className="yy-team-val">
            {joined.verifiedRecovery === 'company'
              ? ty('teamInstances.invite.recoveryCompany')
              : ty('teamInstances.invite.recoveryMembers')}
          </span>
        </TeamLine>
      )}
      {summary.company && joined.verifiedCompanyFingerprint && (
        <TeamLine
          title={t('teamWorkspace.devices.method4CompanyFpLabel')}
          note={t('teamWorkspace.devices.method4CompanyFpNote')}
        >
          <TeamMono>{joined.verifiedCompanyFingerprint}</TeamMono>
        </TeamLine>
      )}
      <div className="yy-team-buttons px-4 py-4">
        <Button size="md" disabled={disabled} onClick={onKeep}>
          {t('teamWorkspace.devices.method4Keep')}
        </Button>
        <Button size="md" variant="secondary" disabled={disabled} onClick={onLeave}>
          {t('teamWorkspace.devices.method4Leave')}
        </Button>
      </div>
    </TeamCard>
  )
}
