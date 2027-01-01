// Company server home & full-page status screens (Sections 4, 5, 6, 9, 11).

import { useEffect, useState } from 'react'
import {
  Alert02Icon,
  Building03Icon,
  Link01Icon,
  Login01Icon,
  PlusSignIcon,
  RefreshIcon,
  Shield01Icon,
  UserGroupIcon,
  WifiOff01Icon,
} from '@hugeicons/core-free-icons'
import { useTeamText, useTeamWorkspaceText, type TeamTextKey } from './team-i18n'
import {
  OFFICIAL_INSTANCE_ID,
  markPageFingerprint,
  normalizeFingerprintInput,
  type InstanceSignInFailure,
  type ServerProbeResult,
} from '@shared/instances'
import type { TeamSummary } from '@shared/teams'
import { mediumAgo } from '@renderer/lib/format'
import { isWeb } from '@renderer/lib/platform'
import { useNow } from '@renderer/lib/use-now'
import { useTimedValue } from '@renderer/lib/use-timed-value'
import {
  applyInstancesSnapshot,
  cancelInstanceSignIn,
  checkInstanceSession,
  signInInstance,
  signOutInstance,
  useActiveCompanyInstance,
  useActiveInstanceSession,
  useEffectiveInstancePolicy,
  useInstancesStore,
} from '@renderer/stores/instances'
import {
  openSettings,
  openTeamCreate,
  openTeamInvite,
  openTeamServerAdd,
} from '@renderer/stores/view'
import {
  syncAllTeams,
  useTeamListState,
  useTeamsForInstance,
  useTeamsStore,
} from '@renderer/stores/teams'
import {
  BrowserSignInCard,
  Button,
  CertChangedPanel,
  Pill,
  TeamCard,
  TeamCardSkeleton,
  TeamIcon,
  TeamItem,
  TeamMono,
  TeamPageLayout,
} from './team-parts'
import { companySignInProblem } from './server-sign-in'
import { SignInEndsSoon, TeamUpdateNotice } from './team-connection'
import { isKeptSignIn, teamStatusText } from './team-status-format'
import { openServer, openTeam } from './team-landing'
import { teamSwitcherStatusKind } from './team-ui-model'

/** Sign-ins a server ended, turned down or cannot confirm: the bar's note and what helps first. */
const ACCESS_PAGES: Partial<
  Record<
    InstanceSignInFailure,
    { note: TeamTextKey; first: 'leave' | 'sign-in' | 'try-again' | 'wait' }
  >
> = {
  'not-provisioned': { note: 'teamInstances.switcher.noteSignedOut', first: 'try-again' },
  'provider-failed': { note: 'teamInstances.switcher.noteSignedOut', first: 'try-again' },
  'wrong-server': { note: 'teamInstances.switcher.noteSignedOut', first: 'try-again' },
  'no-access': { note: 'teamInstances.switcher.noteNoAccess', first: 'leave' },
  'signed-out-for-safety': { note: 'teamInstances.switcher.noteExpired', first: 'sign-in' },
  'signed-out-elsewhere': { note: 'teamInstances.switcher.noteExpired', first: 'sign-in' },
  'signed-out-by-admin': { note: 'teamInstances.switcher.noteExpired', first: 'sign-in' },
  'sign-in-unconfirmed': { note: 'teamInstances.switcher.noteUnconfirmed', first: 'wait' },
}

/** Only requests to approve wait for the user; the other states say what is wrong. */
const teamTone = (kind: ReturnType<typeof teamSwitcherStatusKind>) =>
  kind === 'ready' ? 'success' : kind === 'pending-approvals' ? 'attention' : 'warning'

/** The teams of a server, each with a way in. What was saved of them opens without the server too. */
function TeamRows({ teams, saved = false }: { teams: readonly TeamSummary[]; saved?: boolean }) {
  const { t: ty } = useTeamText()
  const { t } = useTeamWorkspaceText()
  const details = useTeamsStore((s) => s.snapshot?.byTeamId)
  return teams.map((team) => (
    <TeamItem
      key={team.teamId}
      mark={<TeamIcon icon={UserGroupIcon} size={18} />}
      name={team.name}
      badge={
        <Pill tone={teamTone(teamSwitcherStatusKind(team))}>
          {teamStatusText(team, t, ty, details?.[team.teamId]?.myPendingEnrollment)}
        </Pill>
      }
    >
      <Button
        size="sm"
        variant={saved ? 'secondary' : 'primary'}
        onClick={() => void openTeam(team.teamId)}
      >
        {t('teamWorkspace.nav.openTeam')}
      </Button>
    </TeamItem>
  ))
}

export default function CompanyHomePage() {
  const { t } = useTeamText()
  const { t: tw } = useTeamWorkspaceText()
  const snapshot = useInstancesStore((s) => s.snapshot)
  const loaded = useInstancesStore((s) => s.loaded)
  const checkingInstanceId = useInstancesStore((s) => s.checkingInstanceId)
  const switchEpoch = useInstancesStore((s) => s.switchEpoch)
  const instance = useActiveCompanyInstance()
  const serverTeams = useTeamsForInstance(instance?.id)
  const teamList = useTeamListState(instance?.id)
  const syncingTeams = useTeamsStore((s) => s.syncing)
  const isWebShrinkOnly = useTeamsStore((s) => s.snapshot?.isWebShrinkOnly ?? false) || isWeb
  const session = useActiveInstanceSession()
  const policy = useEffectiveInstancePolicy()
  const now = useNow()

  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' && navigator.onLine === false,
  )
  const [slowLoading, setSlowLoading] = useState(false)
  const [expectedFp, setExpectedFp] = useState('')
  const [certProbe, setCertProbe] = useState<ServerProbeResult | null>(null)
  const [savingCert, setSavingCert] = useState(false)
  const [certError, setCertError] = useState<string | null>(null)
  const [copiedDetails, setCopiedDetails] = useTimedValue(false, 1800)

  useEffect(() => {
    const onOnline = () => setOffline(false)
    const onOffline = () => setOffline(true)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  const isLoading = !loaded || (Boolean(instance) && checkingInstanceId === instance?.id)

  useEffect(() => {
    if (!isLoading) return
    const timer = window.setTimeout(() => setSlowLoading(true), 10_000)
    return () => window.clearTimeout(timer)
  }, [isLoading])

  // A sign-in the app keeps going has its own pauses between tries.
  const kept = isKeptSignIn(session)

  // Refresh probe metadata automatically when certificate changed so "Trust new certificate" has a live probe.
  const isCertChanged = Boolean(
    session?.failure === 'certificate-changed' || session?.changedCertificate,
  )
  useEffect(() => {
    if (!instance || !isCertChanged) return
    let active = true
    void window.kettu?.instances
      ?.probe(instance.origin)
      .then((res) => {
        if (active) setCertProbe(res)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [instance, isCertChanged])

  const liveCertProbe =
    isCertChanged && certProbe?.normalizedOrigin === instance?.origin ? certProbe : null

  if (isLoading || !instance) {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance?.name ?? t('teamInstances.addServer.title')}
        fadeKey={`loading-${switchEpoch}`}
      >
        <div className="grid gap-3">
          {slowLoading && instance && (
            <p className="yy-team-status-hero__sub">
              {t('teamInstances.home.stillConnecting', { server: instance.name })}
            </p>
          )}
          <TeamCardSkeleton rows={3} />
          <TeamCardSkeleton rows={2} />
        </div>
      </TeamPageLayout>
    )
  }

  const host = URL.parse(instance.origin)?.host ?? instance.origin
  const oidc = instance.identityProviders.find((p) => p.type === 'oidc')
  const loginHost = oidc ? (URL.parse(oidc.issuer)?.host ?? oidc.issuer) : host
  const canBackToPersonal = policy.allowPersonalSpace

  const savedTeams = serverTeams.length > 0 && (
    <TeamCard className="mt-4">
      <TeamRows teams={serverTeams} saved />
    </TeamCard>
  )

  const backToMyComputer = () => openServer(OFFICIAL_INSTANCE_ID)

  const handleTrustRotatedCert = async () => {
    const api = window.kettu?.instances
    if (!api) return
    const normalized = normalizeFingerprintInput(expectedFp)
    if (!normalized) return
    setSavingCert(true)
    setCertError(null)
    try {
      const freshProbe = liveCertProbe?.ok ? liveCertProbe : await api.probe(instance.origin)
      const result = await api.trustAndAdd({
        origin: instance.origin,
        instanceId: freshProbe.discovery?.instanceId ?? instance.id,
        expectedSha256: normalized,
        confirmedCertificateChange: true,
        activate: true,
      })
      if (!result.ok) {
        // A check holds for ten minutes. Do it again, so that trying again can work.
        if (result.code === 'not-probed') setCertProbe(await api.probe(instance.origin))
        setCertError(
          result.code === 'cleanup-pending'
            ? t('teamInstances.info.cleanupPending')
            : t('teamInstances.addServer.errTrustFailed'),
        )
        return
      }
      applyInstancesSnapshot(result.snapshot)
      setExpectedFp('')
      if (!kept) void signInInstance(instance.id)
    } catch {
      setCertError(t('teamInstances.common.notSaved'))
    } finally {
      setSavingCert(false)
    }
  }

  const handleCopyCertDetails = async (currentSha?: string) => {
    const lines = [
      `Server: ${instance.name}`,
      `Address: ${instance.origin}`,
      ...(instance.certificate?.sha256
        ? [`Previously trusted: ${instance.certificate.sha256}`]
        : []),
      ...(currentSha ? [`Received now: ${currentSha}`] : []),
    ]
    try {
      await navigator.clipboard.writeText(markPageFingerprint(lines.join('\n')))
      setCopiedDetails(true)
    } catch {
      // Ignore clipboard failures.
    }
  }

  // 1. Computer offline
  if (offline) {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteComputerOffline')}</span>}
        tone="warn"
        fadeKey={`${instance.id}-offline-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={WifiOff01Icon} size={18} />
              <h1>{t('teamInstances.home.offlineTitle')}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {t('teamInstances.home.offlineBody', { server: instance.name })}
            </p>
            <div className="yy-team-buttons">
              <Button size="md" onClick={() => void checkInstanceSession(instance.id)}>
                {t('teamInstances.common.retry')}
              </Button>
            </div>
          </div>
        </TeamCard>
        {savedTeams}
      </TeamPageLayout>
    )
  }

  // 2a. Saved server list temporarily unreadable: keep all network access closed until Retry reads it.
  if (policy.blockedReason === 'registry-unreadable') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.notePolicyPaused')}</span>}
        tone="fail"
        fadeKey={`${instance.id}-registry-err-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="bad">
              <TeamIcon icon={Shield01Icon} size={18} />
              <h1>{t('teamInstances.home.registryUnreadableTitle')}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {t('teamInstances.home.registryUnreadableBody')}
            </p>
            <div className="yy-team-buttons">
              <Button size="md" onClick={() => void window.kettu?.unreadFiles?.retry()}>
                {t('teamInstances.common.retry')}
              </Button>
            </div>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  // 2. Managed device policy unreadable (Section 9)
  if (policy.blockedReason === 'managed-policy-unreadable') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.notePolicyPaused')}</span>}
        tone="fail"
        fadeKey={`${instance.id}-managed-err-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="bad">
              <TeamIcon icon={Shield01Icon} size={18} />
              <h1>{t('teamInstances.home.managedUnreadableTitle')}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {t('teamInstances.home.managedUnreadableBody', { server: instance.name })}
            </p>
            <div className="yy-team-buttons">
              <Button size="md" onClick={() => void checkInstanceSession(instance.id)}>
                {t('teamInstances.common.checkAgain')}
              </Button>
            </div>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  // 3. Certificate changed (Section 6 — 3 aligned rows, IT new fingerprint input, NO checkbox)
  if (isCertChanged) {
    const prevSha = instance.certificate?.sha256 ?? ''
    const currentSha =
      session?.changedCertificate?.sha256 ?? liveCertProbe?.certificate?.sha256 ?? ''
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteCertChanged')}</span>}
        tone="fail"
        fadeKey={`${instance.id}-cert-changed-${switchEpoch}`}
      >
        <CertChangedPanel
          serverName={instance.name}
          previousSha256={prevSha}
          currentSha256={currentSha}
          expectedFp={expectedFp}
          onExpectedFpChange={setExpectedFp}
          saving={savingCert}
          errorText={certError}
          onTrustNew={() => void handleTrustRotatedCert()}
          onNotNow={canBackToPersonal ? () => void backToMyComputer() : undefined}
          onCopyDetails={() => void handleCopyCertDetails(currentSha)}
          copiedDetails={copiedDetails}
        />
      </TeamPageLayout>
    )
  }

  // 4. Different server at same address (instance-mismatch)
  if (session?.failure === 'instance-mismatch') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteCertChanged')}</span>}
        tone="fail"
        fadeKey={`${instance.id}-mismatch-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="bad">
              <TeamIcon icon={Alert02Icon} size={18} />
              <h1>{t('teamInstances.home.differentServerTitle', { host })}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {t('teamInstances.home.differentServerBody')}
            </p>
            <div className="yy-team-buttons">
              <Button size="md" onClick={() => openTeamServerAdd({ initialUrl: instance.origin })}>
                {t('teamInstances.home.addAgain')}
              </Button>
              <Button
                size="md"
                variant="secondary"
                onClick={() => void signInInstance(instance.id)}
              >
                {t('teamInstances.common.retry')}
              </Button>
            </div>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  // 5. Update required (client version below minimum or HTTP 426)
  if (
    policy.blockedReason === 'client-version-too-old' ||
    session?.failure === 'upgrade-required'
  ) {
    const minimum =
      session?.minimumClientVersion ?? policy.requiredMinimumVersion ?? policy.minimumClientVersion
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteUpgrade')}</span>}
        tone="warn"
        fadeKey={`${instance.id}-upgrade-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={Alert02Icon} size={18} />
              <h1>{t('teamInstances.home.upgradeTitle')}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {t('teamInstances.home.upgradeBody', {
                server: instance.name,
                minimum,
                current: snapshot?.clientVersion ?? '',
              })}
            </p>
            {!policy.allowPublicUpdates && (
              <p className="yy-team-status-hero__sub">
                {t('teamInstances.home.upgradeManagedNote')}
              </p>
            )}
            <div className="yy-team-buttons">
              {policy.allowPublicUpdates ? (
                <Button size="md" onClick={() => openSettings('about')}>
                  {t('teamInstances.common.checkForUpdates')}
                </Button>
              ) : canBackToPersonal ? (
                <Button size="md" onClick={() => void backToMyComputer()}>
                  {t('teamInstances.common.backToMyComputer')}
                </Button>
              ) : null}
            </div>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  // 6. Company settings need update / missing safety feature (policy blocked)
  if (policy.blockedReason !== null || session?.failure === 'policy-blocked') {
    const missingFeature = policy.blockedReason === 'policy-unsupported-capability'
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.notePolicyPaused')}</span>}
        tone="fail"
        fadeKey={`${instance.id}-policy-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="bad">
              <TeamIcon icon={Shield01Icon} size={18} />
              <h1>
                {missingFeature
                  ? t('teamInstances.home.policyCapabilityTitle')
                  : t('teamInstances.home.policyUpdateTitle', { server: instance.name })}
              </h1>
            </div>
            <p className="yy-team-status-hero__body">
              {missingFeature
                ? t('teamInstances.home.policyCapabilityBody')
                : t('teamInstances.home.policyUpdateBody')}
            </p>
            <div className="yy-team-buttons">
              {missingFeature && policy.allowPublicUpdates ? (
                <Button size="md" onClick={() => openSettings('about')}>
                  {t('teamInstances.common.checkForUpdates')}
                </Button>
              ) : missingFeature && canBackToPersonal ? (
                <Button size="md" onClick={() => void backToMyComputer()}>
                  {t('teamInstances.common.backToMyComputer')}
                </Button>
              ) : (
                <Button size="md" onClick={() => void checkInstanceSession(instance.id)}>
                  {t('teamInstances.common.checkAgain')}
                </Button>
              )}
            </div>
            {policy.blockedReason && (
              <details className="yy-team-details yy-team-details--inline">
                <summary>{t('teamInstances.common.details')}</summary>
                <div className="yy-team-details__body">
                  {t('teamInstances.home.reasonCodeLabel')}:{' '}
                  <TeamMono>{policy.blockedReason}</TeamMono>
                </div>
              </details>
            )}
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  // 7. Account disabled
  if (session?.state === 'disabled' || session?.failure === 'disabled') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteDisabled')}</span>}
        tone="fail"
        fadeKey={`${instance.id}-disabled-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="bad">
              <TeamIcon icon={Alert02Icon} size={18} />
              <h1>{t('teamInstances.home.disabledTitle', { server: instance.name })}</h1>
            </div>
            <p className="yy-team-status-hero__body">{t('teamInstances.home.disabledBody')}</p>
            <div className="yy-team-buttons">
              {canBackToPersonal && (
                <Button size="md" onClick={() => void backToMyComputer()}>
                  {t('teamInstances.common.backToMyComputer')}
                </Button>
              )}
              <Button
                size="md"
                variant="secondary"
                onClick={() => void signOutInstance(instance.id)}
              >
                {t('teamInstances.account.signOut')}
              </Button>
            </div>
          </div>
        </TeamCard>
      </TeamPageLayout>
    )
  }

  // 8. The server ended the sign-in, turned it down, or cannot confirm it for now
  const access = session?.failure ? ACCESS_PAGES[session.failure] : undefined
  const problem = companySignInProblem(t, instance, session, snapshot?.clientVersion ?? '')
  if (session && access && problem) {
    const signsIn = access.first === 'sign-in' || access.first === 'try-again'
    const leave = canBackToPersonal && !signsIn
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t(access.note)}</span>}
        tone={access.first === 'leave' ? 'fail' : 'warn'}
        fadeKey={`${instance.id}-${session.failure}-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div
              className="yy-team-status-hero__head"
              data-tone={access.first === 'leave' ? 'bad' : 'warn'}
            >
              <TeamIcon icon={signsIn ? Login01Icon : Alert02Icon} size={18} />
              <h1>{problem.title}</h1>
            </div>
            <p className="yy-team-status-hero__body">{problem.body}</p>
            <div className="yy-team-buttons">
              {access.first === 'wait' && (
                <Button
                  size="md"
                  icon={<TeamIcon icon={RefreshIcon} size={14} />}
                  onClick={() => void checkInstanceSession(instance.id)}
                >
                  {t('teamInstances.common.retry')}
                </Button>
              )}
              {access.first === 'leave' && leave && (
                <Button size="md" onClick={() => void backToMyComputer()}>
                  {t('teamInstances.common.backToMyComputer')}
                </Button>
              )}
              <Button
                size="md"
                variant={access.first === 'wait' || leave ? 'secondary' : 'primary'}
                onClick={() => void signInInstance(instance.id)}
              >
                {access.first === 'try-again'
                  ? t('teamInstances.common.retry')
                  : access.first === 'sign-in'
                    ? t('teamInstances.common.signIn')
                    : t('teamInstances.common.signInAgain')}
              </Button>
              {access.first === 'wait' && leave && (
                <Button size="md" variant="secondary" onClick={() => void backToMyComputer()}>
                  {t('teamInstances.common.backToMyComputer')}
                </Button>
              )}
            </div>
          </div>
        </TeamCard>
        {access.first !== 'leave' && savedTeams}
      </TeamPageLayout>
    )
  }

  // 9. Unreachable (explicitly states "won't switch to public internet")
  if (session?.failure === 'network') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteUnreachable')}</span>}
        tone="warn"
        fadeKey={`${instance.id}-unreachable-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={WifiOff01Icon} size={18} />
              <h1>{t('teamInstances.home.unreachableTitle', { server: instance.name })}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {session.lastConnectedAt
                ? t('teamInstances.home.unreachableBodyAgo', {
                    ago: mediumAgo(session.lastConnectedAt, now),
                  })
                : t('teamInstances.home.unreachableBody')}
            </p>
            {kept && (
              <p className="yy-team-status-hero__sub">
                {t('teamInstances.home.unreachableAutoRetry')}
              </p>
            )}
            <div className="yy-team-buttons">
              <Button
                size="md"
                icon={<TeamIcon icon={RefreshIcon} size={14} />}
                onClick={() =>
                  void (kept ? checkInstanceSession(instance.id) : signInInstance(instance.id))
                }
              >
                {t('teamInstances.common.retry')}
              </Button>
              {canBackToPersonal && (
                <Button size="md" variant="secondary" onClick={() => void backToMyComputer()}>
                  {t('teamInstances.common.backToMyComputer')}
                </Button>
              )}
            </div>
          </div>
        </TeamCard>
        {savedTeams}
      </TeamPageLayout>
    )
  }

  // 10. Browser sign-in in flight or failed to open browser (Section 4)
  if (session?.state === 'signing-in' || session?.failure === 'local') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteConnecting')}</span>}
        fadeKey={`${instance.id}-signing-in-${switchEpoch}`}
      >
        <BrowserSignInCard
          loginHost={loginHost}
          certificate={instance.certificate}
          signInUrl={session.signInUrl}
          startedAt={session.signInStartedAt}
          openFailed={session.failure === 'local'}
          onOpenAgain={() => {
            if (session.signInUrl) {
              window.open(session.signInUrl, '_blank', 'noreferrer')
            } else {
              void signInInstance(instance.id)
            }
          }}
          onCancel={() => void cancelInstanceSignIn(instance.id)}
        />
      </TeamPageLayout>
    )
  }

  // 11. Sign-in timed out or server error
  if (session?.failure === 'timeout' || session?.failure === 'service') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={
          <span>
            {kept
              ? t('teamInstances.switcher.noteUnreachable')
              : t('teamInstances.switcher.noteSignedOut')}
          </span>
        }
        tone="warn"
        fadeKey={`${instance.id}-err-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={Alert02Icon} size={18} />
              <h1>
                {session.failure === 'timeout'
                  ? t('teamInstances.browserSignIn.timeoutTitle')
                  : t('teamInstances.home.serverErrorTitle', { server: instance.name })}
              </h1>
            </div>
            <p className="yy-team-status-hero__body">
              {session.failure === 'timeout'
                ? t('teamInstances.browserSignIn.timeoutBody')
                : t('teamInstances.home.serverErrorBody')}
            </p>
            <div className="yy-team-buttons">
              <Button
                size="md"
                onClick={() =>
                  void (kept ? checkInstanceSession(instance.id) : signInInstance(instance.id))
                }
              >
                {t('teamInstances.common.retry')}
              </Button>
              {/* The app keeps trying by itself. Should the sign-in be over after all, this helps. */}
              {kept && (
                <Button
                  size="md"
                  variant="secondary"
                  onClick={() => void signInInstance(instance.id)}
                >
                  {t('teamInstances.common.signInAgain')}
                </Button>
              )}
            </div>
          </div>
        </TeamCard>
        {savedTeams}
      </TeamPageLayout>
    )
  }

  // 12. Sign-in expired (never auto-pops browser; user clicks Sign in)
  if (session?.state === 'expired') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteExpired')}</span>}
        tone="warn"
        fadeKey={`${instance.id}-expired-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={Login01Icon} size={18} />
              <h1>{t('teamInstances.home.expiredTitle', { server: instance.name })}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {isWeb
                ? t('teamInstances.addServer.webSignInNote', { server: instance.name })
                : t('teamInstances.home.expiredBody')}
            </p>
            {!isWeb && (
              <div className="yy-team-buttons">
                <Button size="md" onClick={() => void signInInstance(instance.id)}>
                  {t('teamInstances.common.signIn')}
                </Button>
              </div>
            )}
          </div>
        </TeamCard>
        {savedTeams}
      </TeamPageLayout>
    )
  }

  // 13. Signed out
  if (!session || session.state === 'signed-out') {
    return (
      <TeamPageLayout
        glyph={Building03Icon}
        title={instance.name}
        state={<span>{t('teamInstances.switcher.noteSignedOut')}</span>}
        fadeKey={`${instance.id}-signed-out-${switchEpoch}`}
      >
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head">
              <TeamIcon icon={Login01Icon} size={18} />
              <h1>{t('teamInstances.home.signInTitle', { server: instance.name })}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {isWeb
                ? t('teamInstances.addServer.webSignInNote', { server: instance.name })
                : t('teamInstances.home.signInBody')}
            </p>
            {!isWeb && (
              <div className="yy-team-buttons">
                <Button size="md" onClick={() => void signInInstance(instance.id)}>
                  {t('teamInstances.common.signIn')}
                </Button>
              </div>
            )}
          </div>
        </TeamCard>
        {savedTeams}
      </TeamPageLayout>
    )
  }

  // 14. Signed in — company server home with joined teams list & create/join actions
  return (
    <TeamPageLayout
      glyph={Building03Icon}
      title={instance.name}
      state={
        <span>
          {instance.egress === 'internal'
            ? t('teamInstances.home.barSignedInInternal')
            : t('teamInstances.home.barSignedIn')}
        </span>
      }
      tone="ok"
      fadeKey={`${instance.id}-home-${switchEpoch}`}
    >
      {teamList === 'update-required' ? (
        <>
          <TeamUpdateNotice />
          {savedTeams}
        </>
      ) : serverTeams.length > 0 ? (
        <TeamCard>
          <TeamRows teams={serverTeams} />
          <div className="k-row">
            <div className="ui-sg-row">
              <div className="yy-team-buttons">
                {!isWebShrinkOnly && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<TeamIcon icon={PlusSignIcon} size={14} />}
                    onClick={() => openTeamCreate(instance.id)}
                  >
                    {tw('teamWorkspace.nav.newTeam')}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<TeamIcon icon={Link01Icon} size={14} />}
                  onClick={() => openTeamInvite()}
                >
                  {t('teamInstances.switcher.joinWithInvite')}
                </Button>
              </div>
            </div>
          </div>
        </TeamCard>
      ) : teamList === undefined ? (
        <TeamCardSkeleton rows={2} />
      ) : teamList === 'failed' ? (
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="warn">
              <TeamIcon icon={WifiOff01Icon} size={18} />
              <h1>{tw('teamWorkspace.common.teamsNotRead')}</h1>
            </div>
            <p className="yy-team-status-hero__body">
              {t('teamInstances.home.unreachableAutoRetry')}
            </p>
            <div className="yy-team-buttons">
              <Button
                size="md"
                disabled={syncingTeams}
                icon={<TeamIcon icon={RefreshIcon} size={14} />}
                onClick={() => void syncAllTeams()}
              >
                {t('teamInstances.common.retry')}
              </Button>
            </div>
          </div>
        </TeamCard>
      ) : (
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head">
              <TeamIcon icon={UserGroupIcon} size={18} />
              <h1>{t('teamInstances.home.emptyTitle')}</h1>
            </div>
            <p className="yy-team-status-hero__body">{t('teamInstances.home.emptyBody')}</p>
            <div className="yy-team-buttons">
              {!isWebShrinkOnly && (
                <Button
                  size="md"
                  icon={<TeamIcon icon={PlusSignIcon} size={14} />}
                  onClick={() => openTeamCreate(instance.id)}
                >
                  {tw('teamWorkspace.nav.newTeam')}
                </Button>
              )}
              <Button
                size="md"
                variant={isWebShrinkOnly ? 'primary' : 'secondary'}
                icon={<TeamIcon icon={Link01Icon} size={14} />}
                onClick={() => openTeamInvite()}
              >
                {t('teamInstances.switcher.joinWithInvite')}
              </Button>
            </div>
          </div>
        </TeamCard>
      )}
      <SignInEndsSoon className="mt-4 px-5" instanceId={instance.id} server={instance.name} />
    </TeamPageLayout>
  )
}
