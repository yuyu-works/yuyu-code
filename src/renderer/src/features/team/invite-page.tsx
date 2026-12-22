// Full-page team invitation flow (Section 7 / Frame 4):
// Paste link -> 3-step guide (Check server -> Sign in -> Review invite) -> Preview & Join/Decline.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Link01Icon,
  Tick02Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { formatTeamError, useTeamText, useTeamWorkspaceText, type TeamTranslate } from './team-i18n'
import {
  OFFICIAL_INSTANCE_ID,
  parseNativeTeamInviteDeepLink,
  parseTeamInviteLink,
  type InviteActionErrorCode,
  type InvitePreviewResult,
  type TeamInvitePreview,
} from '@shared/instances'
import type { TeamErrorCode } from '@shared/teams'
import { selectActiveTeam, syncAllTeams } from '@renderer/stores/teams'
import {
  goBack,
  openNewSession,
  openTeamDevices,
  openTeamServerAdd,
  useViewStore,
} from '@renderer/stores/view'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { canShow } from '@renderer/app/history'
import { Spinner } from '@renderer/components/ui/spinner'
import { ProjectFolderMark } from '@renderer/features/shell/project-icon'
import { isWeb } from '@renderer/lib/platform'
import {
  cancelSignIn,
  signIn as signInOfficial,
  signOut as signOutOfficial,
  useAccountStore,
} from '@renderer/stores/account'
import {
  cancelInstanceSignIn,
  signInInstance,
  signOutInstance,
  switchActiveInstance,
  useInstancesStore,
} from '@renderer/stores/instances'
import {
  BrowserSignInCard,
  Button,
  Head,
  Pill,
  TeamCard,
  TeamCardSkeleton,
  TeamFace,
  TeamIcon,
  TeamLine,
  TeamMarks,
  TeamMono,
  TeamPageLayout,
} from './team-parts'

export interface InvitePageProps {
  initialLink?: string
}

type InviteFlowState =
  | { kind: 'empty' }
  | { kind: 'loading' }
  | {
      kind: 'preview'
      preview: TeamInvitePreview
      chainVerified?: boolean
      requiresMethod4Confirm?: boolean
    }
  | { kind: 'needs-server'; origin: string }
  | { kind: 'needs-sign-in'; instanceId: string; instanceName: string; origin: string }
  | {
      kind: 'claimed'
      status: 'active' | 'pending'
      teamName: string
      inviterName: string
      instanceId: string
      instanceName: string
    }
  | { kind: 'declined'; teamName: string }
  | {
      kind: 'error'
      code: InviteActionErrorCode
      teamErrorCode?: TeamErrorCode
      origin?: string
      instanceId?: string
      minimumClientVersion?: string | null
    }

function remainingLabel(expiresAt: string, t: TeamTranslate): string {
  if (!expiresAt) return ''
  const deltaMs = Date.parse(expiresAt) - Date.now()
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) {
    return t('teamInstances.invite.expiredSoon')
  }
  const hours = Math.floor(deltaMs / 3_600_000)
  if (hours >= 1) return t('teamInstances.invite.expiresInHours', { hours })
  const minutes = Math.max(1, Math.ceil(deltaMs / 60_000))
  return t('teamInstances.invite.expiresInMinutes', { minutes })
}

function mapTeamErrorToInviteError(code: TeamErrorCode): {
  code: InviteActionErrorCode
  teamErrorCode: TeamErrorCode
} {
  if (code === 'network') return { code: 'network', teamErrorCode: code }
  if (code === 'unauthorized') return { code: 'forbidden', teamErrorCode: code }
  if (code === 'not_found') return { code: 'expired', teamErrorCode: code }
  if (code === 'invalid_code' || code === 'validation') {
    return { code: 'invalid-link', teamErrorCode: code }
  }
  return { code: 'service', teamErrorCode: code }
}

export default function InvitePage({ initialLink }: InvitePageProps) {
  const { t } = useTeamText()
  const { t: tw } = useTeamWorkspaceText()
  const [link, setLink] = useState(initialLink ?? '')
  const [explicitServerId, setExplicitServerId] = useState<string>('')
  const [flow, setFlow] = useState<InviteFlowState>({ kind: 'empty' })
  const [submitting, setSubmitting] = useState<'claim' | 'decline' | null>(null)
  const snapshot = useInstancesStore((s) => s.snapshot)
  const officialStatus = useAccountStore((s) => s.status)
  const linkInputRef = useRef<HTMLInputElement | null>(null)
  const autoPreviewedRef = useRef(false)
  const awaitingSignInIdRef = useRef<string | null>(null)

  const isBare4PartCode = (raw: string): boolean => {
    const trimmed = raw.trim()
    return (
      !/^https?:\/\//i.test(trimmed) &&
      !/^yuyu:\/\//i.test(trimmed) &&
      trimmed.split('.').length === 4
    )
  }

  const leave = useCallback(() => {
    if (useViewStore.getState().history.back.length > 0) {
      goBack(canShow)
      return
    }
    openNewSession(null, null)
  }, [])

  useEffect(() => {
    if (flow.kind === 'empty') {
      linkInputRef.current?.focus()
    }
  }, [flow.kind])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      leave()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [leave])

  const loadPreview = useCallback(
    async (raw?: string) => {
      const target = (raw ?? link).trim()
      if (!target) {
        setFlow({ kind: 'empty' })
        return
      }
      const isHttps = Boolean(parseTeamInviteLink(target))
      const isNative = Boolean(parseNativeTeamInviteDeepLink(target))
      const isBare = isBare4PartCode(target)
      if (!isHttps && !isNative && !isBare) {
        setFlow({ kind: 'error', code: 'invalid-link' })
        return
      }
      const teamsApi = window.kettu?.teams
      const instancesApi = window.kettu?.instances
      setFlow({ kind: 'loading' })
      try {
        if (teamsApi && !isWeb) {
          const chosenInstance = isBare
            ? explicitServerId || snapshot?.activeInstanceId || OFFICIAL_INSTANCE_ID
            : undefined
          const chainRes = await teamsApi.previewInviteWithChain(target, chosenInstance)
          if (chainRes.ok && chainRes.data) {
            awaitingSignInIdRef.current = null
            const data = chainRes.data
            const matchedInstance = snapshot?.instances.find((i) => i.id === data.instanceId)
            setFlow({
              kind: 'preview',
              preview: {
                origin: data.origin,
                instanceId: data.instanceId,
                instanceName: data.instanceName,
                egress: matchedInstance?.egress ?? 'hosted',
                teamId: data.teamId,
                teamName: data.teamName,
                inviterId: data.inviterId,
                inviterName: data.inviterName,
                projectId: data.projectId,
                projectCode: data.projectCode,
                projectName: null,
                recovery: data.recoveryMode,
                expiresAt: data.expiresAt,
                retentionDays: snapshot?.effectivePolicy.retentionDays ?? null,
              },
              chainVerified: data.anchorVerified,
              requiresMethod4Confirm: data.method === 4,
            })
            return
          }
          // Only fall through to instancesApi.previewInvite for HTTPS server/sign-in onboarding.
          const needsOnboarding =
            isHttps &&
            !chainRes.ok &&
            (chainRes.code === 'needs_server' || chainRes.code === 'needs_sign_in')
          if (!needsOnboarding) {
            const mapped = mapTeamErrorToInviteError(chainRes.ok ? 'service' : chainRes.code)
            setFlow({
              kind: 'error',
              code: mapped.code,
              teamErrorCode: mapped.teamErrorCode,
            })
            return
          }
        }
        if (!instancesApi || !isHttps) {
          setFlow({ kind: 'error', code: 'invalid-link' })
          return
        }
        const result: InvitePreviewResult = await instancesApi.previewInvite(target)
        if (result.ok) {
          awaitingSignInIdRef.current = null
          setFlow({ kind: 'preview', preview: result.preview, chainVerified: false })
          return
        }
        if (result.code === 'needs-server' && result.origin) {
          setFlow({ kind: 'needs-server', origin: result.origin })
          return
        }
        if (result.code === 'needs-sign-in' && result.instanceId && result.origin) {
          setFlow({
            kind: 'needs-sign-in',
            instanceId: result.instanceId,
            instanceName: result.instanceName ?? result.origin,
            origin: result.origin,
          })
          return
        }
        setFlow({
          kind: 'error',
          code: result.code,
          origin: result.origin,
          instanceId: result.instanceId,
          minimumClientVersion: result.minimumClientVersion,
        })
      } catch {
        setFlow({ kind: 'error', code: 'network' })
      }
    },
    [explicitServerId, link, snapshot],
  )

  useEffect(() => {
    if (initialLink && !autoPreviewedRef.current) {
      autoPreviewedRef.current = true
      void loadPreview(initialLink)
    }
  }, [initialLink, loadPreview])

  // Auto-resume invite preview once sign-in finishes for the target server.
  useEffect(() => {
    const waitingId = awaitingSignInIdRef.current
    if (!waitingId || flow.kind !== 'needs-sign-in') return
    if (waitingId === OFFICIAL_INSTANCE_ID && officialStatus?.state === 'signed-in') {
      awaitingSignInIdRef.current = null
      void loadPreview()
      return
    }
    if (
      waitingId !== OFFICIAL_INSTANCE_ID &&
      snapshot?.accounts[waitingId]?.state === 'signed-in'
    ) {
      awaitingSignInIdRef.current = null
      void loadPreview()
    }
  }, [flow.kind, loadPreview, officialStatus?.state, snapshot])

  const onLinkKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (link.trim()) void loadPreview()
    }
  }

  const handleStartSignIn = (instanceId: string) => {
    awaitingSignInIdRef.current = instanceId
    if (instanceId === OFFICIAL_INSTANCE_ID) {
      void signInOfficial()
    } else {
      void signInInstance(instanceId)
    }
  }

  const handleCancelSignIn = (instanceId: string) => {
    awaitingSignInIdRef.current = null
    if (instanceId === OFFICIAL_INSTANCE_ID) {
      void cancelSignIn()
    } else {
      void cancelInstanceSignIn(instanceId)
    }
  }

  const handleClaim = async () => {
    if (flow.kind !== 'preview' || isWeb) return
    const teamsApi = window.kettu?.teams
    const instancesApi = window.kettu?.instances
    setSubmitting('claim')
    try {
      if (teamsApi) {
        const chosenInstance = isBare4PartCode(link)
          ? explicitServerId || snapshot?.activeInstanceId || OFFICIAL_INSTANCE_ID
          : undefined
        const joined = await teamsApi.joinAndEnrollFromInvite(link.trim(), chosenInstance)
        if (joined.ok && joined.data) {
          await syncAllTeams()
          await selectActiveTeam(joined.data.teamId)
          openTeamDevices(joined.data.teamId)
          return
        }
        // Never fall back to legacy claimInvite when chain verification or enrollment failed.
        const mapped = mapTeamErrorToInviteError(joined.ok ? 'service' : joined.code)
        setFlow({
          kind: 'error',
          code: mapped.code,
          teamErrorCode: mapped.teamErrorCode,
          origin: flow.preview.origin,
          instanceId: flow.preview.instanceId,
        })
        return
      }
      if (!instancesApi) return
      const result = await instancesApi.claimInvite(link.trim())
      if (result.ok) {
        setFlow({
          kind: 'claimed',
          status: result.status,
          teamName: flow.preview.teamName,
          inviterName: flow.preview.inviterName ?? t('teamInstances.invite.inviterFallback'),
          instanceId: result.instanceId,
          instanceName: flow.preview.instanceName,
        })
      } else {
        setFlow({
          kind: 'error',
          code: result.code,
          origin: result.origin,
          instanceId: result.instanceId,
        })
      }
    } catch {
      setFlow({ kind: 'error', code: 'network' })
    } finally {
      setSubmitting(null)
    }
  }

  const handleDecline = async () => {
    if (flow.kind !== 'preview') return
    const api = window.kettu?.instances
    if (!api) return
    setSubmitting('decline')
    try {
      const result = await api.declineInvite(link.trim())
      if (result.ok) {
        setFlow({ kind: 'declined', teamName: flow.preview.teamName })
      } else {
        setFlow({ kind: 'error', code: result.code })
      }
    } catch {
      setFlow({ kind: 'error', code: 'network' })
    } finally {
      setSubmitting(null)
    }
  }

  const targetInstance =
    flow.kind === 'needs-sign-in' && flow.instanceId !== OFFICIAL_INSTANCE_ID
      ? (snapshot?.instances.find((item) => item.id === flow.instanceId) ?? null)
      : null
  const targetOidc = targetInstance?.identityProviders.find((p) => p.type === 'oidc')
  const targetLoginHost =
    flow.kind === 'needs-sign-in'
      ? ((targetOidc ? URL.parse(targetOidc.issuer)?.host : null) ??
        URL.parse(flow.origin)?.host ??
        flow.origin)
      : ''
  const targetSession =
    flow.kind === 'needs-sign-in' && flow.instanceId !== OFFICIAL_INSTANCE_ID
      ? snapshot?.accounts[flow.instanceId]
      : null
  const isSigningInTarget =
    flow.kind === 'needs-sign-in' &&
    (flow.instanceId === OFFICIAL_INSTANCE_ID
      ? officialStatus?.state === 'signing-in'
      : targetSession?.state === 'signing-in')

  const headerState = (() => {
    switch (flow.kind) {
      case 'loading':
        return { text: t('teamInstances.invite.stateLoading'), tone: undefined }
      case 'preview':
        return { text: remainingLabel(flow.preview.expiresAt, t), tone: undefined }
      case 'needs-server':
        return { text: t('teamInstances.invite.stateTwoSteps'), tone: undefined }
      case 'needs-sign-in':
        return { text: t('teamInstances.invite.stateOneStep'), tone: undefined }
      case 'claimed':
        return {
          text:
            flow.status === 'active'
              ? t('teamInstances.invite.stateDone')
              : t('teamInstances.invite.stateWaiting'),
          tone: 'ok' as const,
        }
      case 'declined':
        return { text: t('teamInstances.invite.stateDeclined'), tone: undefined }
      case 'error':
        return { text: t('teamInstances.invite.stateError'), tone: 'fail' as const }
      default:
        return { text: t('teamInstances.invite.stateEmpty'), tone: undefined }
    }
  })()

  const dock = (() => {
    if (flow.kind === 'needs-server') {
      return (
        <>
          <span className="yy-team-dock-note">{t('teamInstances.invite.stepsDockNote')}</span>
          <span className="yy-team-dock-actions">
            <Button size="md" variant="secondary" onClick={leave}>
              {t('teamInstances.common.cancel')}
            </Button>
            <Button
              size="md"
              onClick={() =>
                openTeamServerAdd({ initialUrl: flow.origin, returnToInvite: link.trim() })
              }
            >
              {t('teamInstances.invite.checkServerAction')}
            </Button>
          </span>
        </>
      )
    }
    if (flow.kind === 'needs-sign-in' && !isSigningInTarget) {
      return (
        <>
          <span className="yy-team-dock-note">{t('teamInstances.invite.stepsDockNote')}</span>
          <span className="yy-team-dock-actions">
            <Button size="md" variant="secondary" onClick={leave}>
              {t('teamInstances.common.cancel')}
            </Button>
            {(!isWeb || flow.instanceId === OFFICIAL_INSTANCE_ID) && (
              <Button size="md" onClick={() => handleStartSignIn(flow.instanceId)}>
                {t('teamInstances.common.signIn')}
              </Button>
            )}
          </span>
        </>
      )
    }
    if (flow.kind === 'preview') {
      return (
        <>
          {isWeb ? (
            <span className="yy-team-dock-note">
              {tw('teamWorkspace.inviteExtra.webJoinBlocked')}
            </span>
          ) : (
            <div className="k-ov-dock__spacer" />
          )}
          <span className="yy-team-dock-actions">
            <Button
              size="md"
              variant="secondary"
              disabled={submitting !== null}
              onClick={() => void handleDecline()}
            >
              {submitting === 'decline' ? (
                <Spinner className="size-3.5" />
              ) : (
                t('teamInstances.invite.declineAction')
              )}
            </Button>
            <Button
              size="md"
              disabled={isWeb || submitting !== null}
              onClick={() => void handleClaim()}
            >
              {submitting === 'claim' ? (
                <Spinner className="size-3.5" />
              ) : (
                t('teamInstances.invite.joinAction')
              )}
            </Button>
          </span>
        </>
      )
    }
    return undefined
  })()

  const renderErrorHero = (err: Extract<InviteFlowState, { kind: 'error' }>) => {
    const host = err.origin ? (URL.parse(err.origin)?.host ?? err.origin) : ''
    if (err.teamErrorCode === 'anchor_mismatch') {
      return {
        title: tw('teamWorkspace.inviteExtra.errAnchorMismatchTitle'),
        body: tw('teamWorkspace.inviteExtra.errAnchorMismatchBody'),
        primary: (
          <Button size="md" onClick={leave}>
            {t('teamInstances.common.close')}
          </Button>
        ),
      }
    }
    if (err.teamErrorCode === 'chain_conflict' || err.teamErrorCode === 'scope_locked') {
      return {
        title: tw('teamWorkspace.inviteExtra.errChainConflictTitle'),
        body: tw('teamWorkspace.inviteExtra.errChainConflictBody'),
        primary: (
          <Button size="md" onClick={leave}>
            {t('teamInstances.common.close')}
          </Button>
        ),
      }
    }
    if (err.teamErrorCode === 'keyring_unavailable') {
      return {
        title: tw('teamWorkspace.inviteExtra.errKeyringTitle'),
        body: tw('teamWorkspace.inviteExtra.errKeyringBody'),
        primary: (
          <Button size="md" onClick={() => void loadPreview()}>
            {t('teamInstances.common.retry')}
          </Button>
        ),
      }
    }
    if (err.teamErrorCode === 'invalid_code' || err.teamErrorCode === 'validation') {
      return {
        title: tw('teamWorkspace.inviteExtra.errInvalidCodeTitle'),
        body: tw('teamWorkspace.inviteExtra.errInvalidCodeBody'),
        primary: (
          <Button
            size="md"
            onClick={() => {
              setFlow({ kind: 'empty' })
              window.setTimeout(() => linkInputRef.current?.focus(), 0)
            }}
          >
            {t('teamInstances.invite.pasteAgain')}
          </Button>
        ),
      }
    }
    if (err.teamErrorCode && err.code === 'service') {
      return {
        title: t('teamInstances.invite.errServiceTitle'),
        body: formatTeamError(tw, err.teamErrorCode),
        primary: (
          <Button size="md" onClick={() => void loadPreview()}>
            {t('teamInstances.common.retry')}
          </Button>
        ),
      }
    }
    switch (err.code) {
      case 'invalid-link':
        return {
          title: t('teamInstances.invite.errIncompleteTitle'),
          body: t('teamInstances.invite.errIncompleteBody'),
          primary: (
            <Button
              size="md"
              onClick={() => {
                setFlow({ kind: 'empty' })
                window.setTimeout(() => linkInputRef.current?.focus(), 0)
              }}
            >
              {t('teamInstances.invite.pasteAgain')}
            </Button>
          ),
        }
      case 'revoked':
        return {
          title: t('teamInstances.invite.errRevokedTitle'),
          body: t('teamInstances.invite.errRevokedBody'),
          primary: (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
      case 'used':
        return {
          title: t('teamInstances.invite.errUsedTitle'),
          body: t('teamInstances.invite.errUsedBody'),
          primary: (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
      case 'forbidden':
        return {
          title: t('teamInstances.invite.errWrongAccountTitle'),
          body: t('teamInstances.invite.errWrongAccountBody'),
          primary: err.instanceId ? (
            <Button
              size="md"
              onClick={async () => {
                const targetId = err.instanceId
                if (!targetId) return
                // Sign out first so the completion effect does not immediately fire on the old session.
                if (targetId === OFFICIAL_INSTANCE_ID) {
                  await signOutOfficial()
                  awaitingSignInIdRef.current = OFFICIAL_INSTANCE_ID
                  setFlow({
                    kind: 'needs-sign-in',
                    instanceId: OFFICIAL_INSTANCE_ID,
                    instanceName: PRODUCT_NAME,
                    origin: err.origin ?? '',
                  })
                  await signInOfficial()
                } else {
                  const saved = snapshot?.instances.find((item) => item.id === targetId) ?? null
                  await signOutInstance(targetId)
                  awaitingSignInIdRef.current = targetId
                  setFlow({
                    kind: 'needs-sign-in',
                    instanceId: targetId,
                    instanceName: saved?.name ?? host,
                    origin: saved?.origin ?? err.origin ?? '',
                  })
                  await signInInstance(targetId)
                }
              }}
            >
              {t('teamInstances.invite.switchAccountAction')}
            </Button>
          ) : (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
      case 'already-member':
        return {
          title: t('teamInstances.invite.errAlreadyMemberTitle'),
          body: t('teamInstances.invite.errAlreadyMemberBody'),
          primary: (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
      case 'certificate-changed':
        return {
          title: t('teamInstances.home.certChangedTitle', { server: host }),
          body: t('teamInstances.home.certChangedBody'),
          primary: err.origin ? (
            <Button
              size="md"
              onClick={() =>
                openTeamServerAdd({ initialUrl: err.origin, returnToInvite: link.trim() })
              }
            >
              {t('teamInstances.invite.checkServerAction')}
            </Button>
          ) : (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
      case 'upgrade-required':
        return {
          title: t('teamInstances.home.upgradeTitle'),
          body: t('teamInstances.home.upgradeBody', {
            server: host,
            minimum: err.minimumClientVersion ?? '',
            current: snapshot?.clientVersion ?? '',
          }),
          primary: (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
      case 'disabled':
        return {
          title: t('teamInstances.home.disabledTitle', { server: host }),
          body: t('teamInstances.home.disabledBody'),
          primary: (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
      case 'network':
        return {
          title: t('teamInstances.invite.errNetworkTitle'),
          body: t('teamInstances.invite.errNetworkBody'),
          primary: (
            <Button size="md" onClick={() => void loadPreview()}>
              {t('teamInstances.common.retry')}
            </Button>
          ),
        }
      case 'service':
        return {
          title: t('teamInstances.invite.errServiceTitle'),
          body: t('teamInstances.invite.errServiceBody'),
          primary: (
            <Button size="md" onClick={() => void loadPreview()}>
              {t('teamInstances.common.retry')}
            </Button>
          ),
        }
      default:
        return {
          title: t('teamInstances.invite.errExpiredTitle'),
          body: t('teamInstances.invite.errExpiredBody'),
          primary: (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
    }
  }

  return (
    <TeamPageLayout
      backLabel={t('teamInstances.common.back')}
      onBack={leave}
      glyph={UserGroupIcon}
      title={t('teamInstances.invite.title')}
      state={<span>{headerState.text}</span>}
      tone={headerState.tone}
      dock={dock}
    >
      {flow.kind === 'empty' && (
        <>
          <Head title={t('teamInstances.invite.linkSection')} />
          <TeamCard>
            <TeamLine
              title={t('teamInstances.invite.linkLabel')}
              note={tw('teamWorkspace.inviteExtra.nativeCodeHint')}
            >
              <div className="yy-team-input-row">
                <input
                  ref={linkInputRef}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  className="ui-sg-input k-input"
                  placeholder={t('teamInstances.invite.linkPlaceholder')}
                  aria-label={t('teamInstances.invite.linkLabel')}
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  onKeyDown={onLinkKeyDown}
                />
                <Button size="md" disabled={!link.trim()} onClick={() => void loadPreview()}>
                  {t('teamInstances.invite.inspectAction')}
                </Button>
              </div>
            </TeamLine>
            {isBare4PartCode(link) && (snapshot?.instances.length ?? 0) > 0 && (
              <TeamLine title={tw('teamWorkspace.inviteExtra.serverSelectLabel')}>
                <select
                  className="yy-team-select"
                  aria-label={tw('teamWorkspace.inviteExtra.serverSelectLabel')}
                  value={explicitServerId || snapshot?.activeInstanceId || OFFICIAL_INSTANCE_ID}
                  onChange={(e) => setExplicitServerId(e.target.value)}
                >
                  <option value={OFFICIAL_INSTANCE_ID}>{PRODUCT_NAME}</option>
                  {(snapshot?.instances ?? []).map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.name}
                    </option>
                  ))}
                </select>
              </TeamLine>
            )}
          </TeamCard>
          <TeamCard className="mt-4">
            <div className="yy-team-status-hero">
              <div className="yy-team-status-hero__head">
                <TeamIcon icon={Link01Icon} size={18} />
                <h1>{t('teamInstances.invite.emptyTitle')}</h1>
              </div>
              <p className="yy-team-status-hero__body">{t('teamInstances.invite.emptyBody')}</p>
            </div>
          </TeamCard>
        </>
      )}

      {flow.kind === 'loading' && (
        <div className="grid gap-4">
          <TeamCardSkeleton rows={4} />
          <TeamCardSkeleton rows={2} />
        </div>
      )}

      {(flow.kind === 'needs-server' || flow.kind === 'needs-sign-in') && (
        <>
          <header className="k-page-head yy-team-page-head">
            <h1 className="ui-as-page-title">
              {t('teamInstances.invite.fromHostHeading', {
                host: URL.parse(flow.origin)?.host ?? flow.origin,
              })}
            </h1>
            <p className="ui-as-page-sub k-page-sub">
              {flow.kind === 'needs-server'
                ? t('teamInstances.invite.fromHostSub')
                : t('teamInstances.invite.fromHostSignInSub')}
            </p>
          </header>
          <TeamCard>
            <ol className="yy-team-steps">
              <li
                data-done={flow.kind === 'needs-sign-in' ? 'true' : undefined}
                data-current={flow.kind === 'needs-server' ? 'true' : undefined}
              >
                <span className="yy-team-steps__num" aria-hidden="true">
                  {flow.kind === 'needs-sign-in' ? <TeamIcon icon={Tick02Icon} size={12} /> : '1'}
                </span>
                <span>{t('teamInstances.invite.stepCheckServer')}</span>
              </li>
              <li data-current={flow.kind === 'needs-sign-in' ? 'true' : undefined}>
                <span className="yy-team-steps__num" aria-hidden="true">
                  2
                </span>
                <span>{t('teamInstances.invite.stepSignIn')}</span>
              </li>
              <li>
                <span className="yy-team-steps__num" aria-hidden="true">
                  3
                </span>
                <span>{t('teamInstances.invite.stepReview')}</span>
              </li>
            </ol>
          </TeamCard>

          {flow.kind === 'needs-sign-in' && isWeb && flow.instanceId !== OFFICIAL_INSTANCE_ID && (
            <p className="yy-team-status-hero__sub mt-3">
              {t('teamInstances.addServer.webSignInNote', { server: flow.instanceName })}
            </p>
          )}

          {flow.kind === 'needs-sign-in' && isSigningInTarget && (
            <div className="mt-4">
              <BrowserSignInCard
                loginHost={targetLoginHost}
                certificate={targetInstance?.certificate}
                signInUrl={targetSession?.signInUrl}
                startedAt={targetSession?.signInStartedAt}
                openFailed={targetSession?.failure === 'local'}
                onOpenAgain={() => {
                  if (targetSession?.signInUrl) {
                    window.open(targetSession.signInUrl, '_blank', 'noreferrer')
                  } else {
                    handleStartSignIn(flow.instanceId)
                  }
                }}
                onCancel={() => handleCancelSignIn(flow.instanceId)}
              />
            </div>
          )}
        </>
      )}

      {flow.kind === 'error' &&
        (() => {
          const hero = renderErrorHero(flow)
          return (
            <TeamCard>
              <div className="yy-team-status-hero">
                <div className="yy-team-status-hero__head" data-tone="bad">
                  <TeamIcon icon={Alert02Icon} size={18} />
                  <h1>{hero.title}</h1>
                </div>
                <p className="yy-team-status-hero__body">{hero.body}</p>
                <div className="yy-team-buttons">{hero.primary}</div>
              </div>
            </TeamCard>
          )
        })()}

      {flow.kind === 'preview' && (
        <>
          <header className="k-page-head yy-team-page-head">
            <h1 className="ui-as-page-title">
              {t('teamInstances.invite.previewHeading', {
                inviter: flow.preview.inviterName ?? t('teamInstances.invite.inviterFallback'),
                team: flow.preview.teamName,
              })}
            </h1>
            <p className="ui-as-page-sub k-page-sub">{t('teamInstances.invite.previewSub')}</p>
          </header>
          <TeamCard>
            <TeamLine title={t('teamInstances.invite.serverLabel')}>
              <span className="yy-team-val">
                <span>{flow.preview.instanceName}</span>
                <TeamMono>{URL.parse(flow.preview.origin)?.host ?? flow.preview.origin}</TeamMono>
                {flow.chainVerified && (
                  <Pill tone="success">{tw('teamWorkspace.inviteExtra.chainVerified')}</Pill>
                )}
              </span>
            </TeamLine>
            <TeamLine title={t('teamInstances.invite.inviterLabel')}>
              <span className="yy-team-who">
                <TeamFace
                  name={flow.preview.inviterName ?? t('teamInstances.invite.inviterFallback')}
                  size={20}
                />
                <span>{flow.preview.inviterName ?? t('teamInstances.invite.inviterFallback')}</span>
              </span>
            </TeamLine>
            {(flow.preview.projectName || flow.preview.projectCode) && (
              <TeamLine title={t('teamInstances.invite.projectLabel')}>
                <span className="yy-team-val">
                  <ProjectFolderMark size={16} />
                  <span>{flow.preview.projectName ?? flow.preview.projectCode}</span>
                </span>
              </TeamLine>
            )}
            {flow.preview.recovery !== null && (
              <TeamLine
                title={t('teamInstances.invite.recoveryLabel')}
                note={
                  flow.chainVerified
                    ? undefined
                    : tw('teamWorkspace.inviteExtra.chainUnverifiedWeb')
                }
              >
                <span className="yy-team-val">
                  {flow.preview.recovery === 'members-only'
                    ? t('teamInstances.invite.recoveryMembers')
                    : t('teamInstances.invite.recoveryCompany')}
                </span>
              </TeamLine>
            )}
            {flow.preview.retentionDays && (
              <TeamLine title={t('teamInstances.invite.retentionLabel')}>
                <span className="yy-team-val">
                  {t('teamInstances.invite.retentionValue', {
                    tasks: flow.preview.retentionDays.tasks,
                    audit: flow.preview.retentionDays.audit,
                  })}
                </span>
              </TeamLine>
            )}
          </TeamCard>

          <Head title={t('teamInstances.invite.afterJoiningTitle')} />
          <TeamCard>
            <div className="yy-team-marks-card">
              <TeamMarks
                items={[
                  {
                    kind: 'ok',
                    text: t('teamInstances.invite.promiseComputerTitle'),
                    note: t('teamInstances.invite.promiseComputerNote'),
                  },
                  {
                    kind: 'ok',
                    text: t('teamInstances.invite.promisePersonalTitle'),
                    note: t('teamInstances.invite.promisePersonalNote'),
                  },
                  {
                    kind: 'ok',
                    text: t('teamInstances.invite.promiseKeyTitle', {
                      inviter:
                        flow.preview.inviterName ?? t('teamInstances.invite.inviterFallback'),
                    }),
                    note: t('teamInstances.invite.promiseKeyNote'),
                  },
                ]}
              />
            </div>
          </TeamCard>
        </>
      )}

      {flow.kind === 'claimed' && (
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head" data-tone="ok">
              <TeamIcon icon={CheckmarkCircle02Icon} size={20} />
              <h1>
                {flow.status === 'active'
                  ? t('teamInstances.invite.joinedTitle', { team: flow.teamName })
                  : t('teamInstances.invite.pendingTitle', { inviter: flow.inviterName })}
              </h1>
            </div>
            <p className="yy-team-status-hero__body">
              {flow.status === 'active'
                ? t('teamInstances.invite.joinedBody', { inviter: flow.inviterName })
                : t('teamInstances.invite.pendingBody', { inviter: flow.inviterName })}
            </p>
            <div className="yy-team-buttons">
              {flow.status === 'active' && flow.instanceId !== OFFICIAL_INSTANCE_ID ? (
                <Button
                  size="md"
                  onClick={async () => {
                    await switchActiveInstance(flow.instanceId)
                    openNewSession(null, null)
                  }}
                >
                  {t('teamInstances.invite.openTeam', { team: flow.teamName })}
                </Button>
              ) : (
                <Button size="md" onClick={leave}>
                  {t('teamInstances.common.close')}
                </Button>
              )}
            </div>
          </div>
        </TeamCard>
      )}

      {flow.kind === 'declined' && (
        <TeamCard>
          <div className="yy-team-status-hero">
            <div className="yy-team-status-hero__head">
              <TeamIcon icon={UserGroupIcon} size={18} />
              <h1>{t('teamInstances.invite.declinedTitle', { team: flow.teamName })}</h1>
            </div>
            <p className="yy-team-status-hero__body">{t('teamInstances.invite.declinedBody')}</p>
            <div className="yy-team-buttons">
              <Button size="md" onClick={leave}>
                {t('teamInstances.common.close')}
              </Button>
            </div>
          </div>
        </TeamCard>
      )}
    </TeamPageLayout>
  )
}
