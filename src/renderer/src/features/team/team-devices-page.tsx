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
import type {
  Method4PreviewConfirmation,
  PreparedRecoveryCode,
  TeamDetailSnapshot,
  TeamDeviceRecord,
} from '@shared/teams'
import { Spinner } from '@renderer/components/ui/spinner'
import { monthDayTime } from '@renderer/lib/format'
import { isWeb } from '@renderer/lib/platform'
import {
  selectActiveTeam,
  syncSingleTeam,
  useIsWebShrinkOnly,
  useTeamDetail,
  useTeamPolling,
  useTeamsStore,
} from '@renderer/stores/teams'
import { openNewSession } from '@renderer/stores/view'
import { useConfirmDialog } from './confirm-dialog'
import { OwnDeviceCard } from './own-device-card'
import { RecoveryCodeConfirmPanel } from './recovery-code-panel'
import { TeamConnectionNotice } from './team-connection'
import { formatTeamError, useTeamText, useTeamWorkspaceText } from './team-i18n'
import { TeamPeopleNotices } from './team-notices'
import { deviceKindText, emptyText, ownDeviceText, personName } from './team-status-format'
import {
  buildConfirmedGroups,
  isTeamAway,
  isYcrsShareInput,
  otherOwnDevices,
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
  const { t } = useTeamWorkspaceText()
  const { t: ty } = useTeamText()
  const loaded = useTeamsStore((s) => s.loaded)
  const syncing = useTeamsStore((s) => s.syncing)
  const detail = useTeamDetail(teamId)
  const isWebShrinkOnly = useIsWebShrinkOnly() || isWeb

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

  const { dialog, confirm } = useConfirmDialog()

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
  // New keys replace one that does not open, so this pause ends without the server's help.
  const badKey = isLocked && detail.summary.lockState.reasonCode === 'invalid_envelope'
  const blocked = busy !== null || isTeamAway(detail.summary)
  const isYcrsInput = isYcrsShareInput(recoverCode)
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

  const requestApproval = () =>
    void runAction('enroll-own', async () => {
      const res = await window.kettu?.teams?.startOwnDeviceEnrollment(
        teamId,
        detail.summary.instanceId,
      )
      if (res && !res.ok) setError(formatTeamError(t, res.code))
    })

  const revealCode = async (approverDeviceId: string): Promise<string | null> => {
    let code: string | null = null
    await runAction('sas-reveal', async () => {
      const res = await window.kettu?.teams?.lockAndRevealSas(teamId, approverDeviceId)
      if (res?.ok) code = res.data.safetyCode
      else if (res) setError(formatTeamError(t, res.code))
    })
    return code
  }

  const askToRevoke = (dev: TeamDeviceRecord) => {
    const isOwn = dev.accountId === detail.summary.myAccountId
    const isLast =
      isOwn && devices.filter((d) => d.accountId === dev.accountId && d.kind in LIVE).length === 1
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
          const res = await window.kettu?.teams?.revokeDevice(teamId, dev.deviceId)
          if (res && !res.ok) setError(formatTeamError(t, res.code))
        }),
    })
  }

  const recoverTeam = (
    <>
      <Head title={t('teamWorkspace.devices.recoverTeamHeading')} />
      <TeamCard>
        <TeamLine
          title={t('teamWorkspace.devices.recoverCodeLabel')}
          note={recoverNewDraft ? undefined : t('teamWorkspace.devices.recoverTeamHint')}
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
            {!recoverNewDraft && (
              <Button
                size="sm"
                disabled={!recoverCode.trim() || isYcrsInput || blocked || isLocked}
                onClick={() =>
                  void runAction('recover-prep', async () => {
                    const prep = await window.kettu?.teams?.prepareRecoveryCode(3)
                    if (prep?.ok) {
                      setRecoverNewDraft(prep.data)
                      setRecoverNewAnswers({})
                    } else if (prep) {
                      setError(formatTeamError(t, prep.code))
                    }
                  })
                }
              >
                {ty('teamInstances.common.next')}
              </Button>
            )}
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
              <div className="yy-team-buttons mt-3 justify-end">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void window.kettu?.teams?.cancelRecoveryDraft(recoverNewDraft.draftToken)
                    setRecoverNewDraft(null)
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
                    blocked ||
                    isLocked
                  }
                  onClick={() =>
                    void runAction('recover-team', async () => {
                      const res = await window.kettu?.teams?.recoverTeamWithCode({
                        teamId,
                        recoveryCode: recoverCode.trim(),
                        newRecoveryDraftToken: recoverNewDraft.draftToken,
                        confirmedGroups: buildConfirmedGroups(recoverNewDraft, recoverNewAnswers),
                      })
                      if (res?.ok) {
                        setRecoverCode('')
                        setRecoverNewDraft(null)
                      } else if (res) {
                        setError(formatTeamError(t, res.code))
                      }
                    })
                  }
                >
                  {t('teamWorkspace.devices.recoverTeamBtn')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </TeamCard>
    </>
  )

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
                : ownDeviceText(t, detail.summary)}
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
          <TeamPeopleNotices detail={detail} />
          {isLocked && (
            <div className="yy-team-banner mb-4" data-tone="bad" role="alert">
              <TeamIcon icon={Alert02Icon} size={16} />
              <div className="yy-team-banner__content">
                <b>{t('teamWorkspace.devices.lockedTitle')}</b>
                <span>
                  {badKey
                    ? t('teamWorkspace.devices.lockedKeyBody')
                    : isAlarm
                      ? t('teamWorkspace.devices.lockedAlarmBody')
                      : t('teamWorkspace.devices.lockedBody')}
                </span>
                {!isWebShrinkOnly && isApproved && detail.summary.restoreReplayMode && (
                  <span>{t('teamWorkspace.devices.lockedReplayBody')}</span>
                )}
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

      {toConfirm && (
        <ConfirmTeamCard
          detail={detail}
          joined={toConfirm}
          disabled={busy !== null}
          onKeep={() =>
            void runAction('m4-accept', async () => {
              const res = await window.kettu?.teams?.confirmMethod4Join(teamId, true)
              if (res && !res.ok) setError(formatTeamError(t, res.code))
            })
          }
          onLeave={() =>
            confirm({
              title: t('teamWorkspace.devices.method4LeaveTitle', { team: detail.summary.name }),
              body: t('teamWorkspace.devices.method4LeaveBody'),
              action: t('teamWorkspace.devices.method4LeaveBtn'),
              run: () =>
                void runAction('m4-reject', async () => {
                  await window.kettu?.teams?.confirmMethod4Join(teamId, false)
                }),
            })
          }
        />
      )}

      {notIn && (
        <OwnDeviceCard
          detail={detail}
          blocked={blocked}
          onRequest={requestApproval}
          onReveal={revealCode}
        />
      )}

      {notIn && isOwner && recoverTeam}

      {!toConfirm && (!notIn || devices.length > 0) && (
        <>
          <Head title={t('teamWorkspace.devices.devicesHeading')} />
          <TeamCard>
            {devices.length === 0 ? (
              <TeamLine
                title={emptyText(t, detail.summary, 'teamWorkspace.devices.devicesEmpty')}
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
                    dev.isCurrentDevice && (
                      <Pill tone="primary">{t('teamWorkspace.devices.thisDeviceTag')}</Pill>
                    )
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
                      : t('teamWorkspace.devices.rekeyHealthy')
              }
            >
              {!isWebShrinkOnly && isManager && (!isLocked || badKey) && (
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
        </>
      )}

      {isApproved && isOwner && (
        <>
          <Head title={t('teamWorkspace.devices.recoveryHeading')} />
          <TeamCard>
            {!rotateYtrkDraft && (
              <TeamLine
                title={t('teamWorkspace.devices.rotateYtrkBtn')}
                note={t('teamWorkspace.devices.rotateYtrkHint')}
              >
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

            {emptyProjects.length > 0 && (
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
                      {emptyProjects.map((p) => (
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
                            {personName(t, detail, m.accountId)}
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
        </>
      )}

      {isApproved && (
        <>
          <Head title={t('teamWorkspace.devices.transferHeading')} />
          <TeamCard>
            {!isOwner ? (
              <div className="px-4 py-3">
                {myTransferAccept ? (
                  <div className="grid gap-2">
                    <p className="yy-team-status-hero__body">
                      {t('teamWorkspace.devices.transferAcceptActive', {
                        expires: monthDayTime(Date.parse(myTransferAccept.expiresAt)),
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
                          disabled={blocked || isLocked}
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
                          {personName(t, detail, cand.accountId, cand.accountName)}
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
  const { t } = useTeamWorkspaceText()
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
      <TeamLine title={ty('teamInstances.switcher.teamsTitle')}>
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
      <TeamLine title={ty('teamInstances.invite.recoveryLabel')}>
        <span className="yy-team-val">
          {joined.verifiedRecovery === 'company'
            ? ty('teamInstances.invite.recoveryCompany')
            : ty('teamInstances.invite.recoveryMembers')}
        </span>
      </TeamLine>
      {joined.verifiedCompanyFingerprint && (
        <TeamLine
          title={t('teamWorkspace.devices.method4CompanyFpLabel')}
          note={t('teamWorkspace.devices.method4CompanyFpNote')}
        >
          <TeamMono>{joined.verifiedCompanyFingerprint}</TeamMono>
        </TeamLine>
      )}
      <div className="yy-team-buttons px-5 py-4">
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
