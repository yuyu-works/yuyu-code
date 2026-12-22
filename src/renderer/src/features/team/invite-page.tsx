// Full-page team invitation flow (Section 7 / Frame 4):
// Paste link -> 3-step guide (Check server -> Sign in -> Review invite) -> Preview & Join/Decline.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Tick02Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { formatTeamError, useTeamText, useTeamWorkspaceText, type TeamTranslate } from './team-i18n'
import { keyringHelpText } from './team-status-format'
import {
  OFFICIAL_INSTANCE_ID,
  parseNativeTeamInviteDeepLink,
  parseTeamInviteLink,
  type InstanceAccountSession,
  type InviteActionErrorCode,
  type InvitePreviewResult,
  type TeamInvitePreview,
} from '@shared/instances'
import type { TeamErrorCode } from '@shared/teams'
import { selectActiveTeam, syncAllTeams } from '@renderer/stores/teams'
import {
  goBack,
  openNewSession,
  openSettings,
  openTeamDevices,
  openTeamServerAdd,
  useViewStore,
} from '@renderer/stores/view'
import { productName } from '@shared/yuyu/brand-text'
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
  SettingSelect,
  TeamCard,
  TeamCardSkeleton,
  TeamFace,
  TeamIcon,
  TeamLine,
  TeamMarks,
  TeamMono,
  TeamPageLayout,
  TeamQuiet,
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
  /** `origin` is null when the invite gives only the ID of a server that is not saved here. */
  | { kind: 'needs-server'; origin: string | null }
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

function isBare4PartCode(raw: string): boolean {
  const trimmed = raw.trim()
  return (
    !/^https?:\/\//i.test(trimmed) &&
    !/^yuyu:\/\//i.test(trimmed) &&
    trimmed.split('.').length === 4
  )
}

/** Signing in to the user's own account, which the page names itself. */
const OFFICIAL_SIGN_IN: InviteFlowState = {
  kind: 'needs-sign-in',
  instanceId: OFFICIAL_INSTANCE_ID,
  instanceName: '',
  origin: '',
}

/** The web form of an invite. An in-app link and a code start with the same token. */
function webInviteLink(raw: string, origin: string): string {
  if (parseTeamInviteLink(raw)) return raw
  const token = parseNativeTeamInviteDeepLink(raw)?.token ?? raw.split('.')[0]
  return `${origin}/team/invite#${token}`
}

/**
 * What stands before an invite that does not give its server's address: adding that server, or
 * signing in to it. Null when something else stopped the invite.
 */
async function stepBeforeInvite(
  serverId: string,
  code: TeamErrorCode,
): Promise<InviteFlowState | null> {
  if (code !== 'needs_server' && code !== 'unauthorized') return null
  if (serverId === OFFICIAL_INSTANCE_ID) {
    const state = useAccountStore.getState().status?.state
    return state === 'signed-out' || state === 'signing-in' ? OFFICIAL_SIGN_IN : null
  }
  // A link can open the app, and then the servers may not have been read yet.
  const saved = useInstancesStore.getState().snapshot ?? (await window.kettu?.instances?.snapshot())
  if (!saved) return null
  const server = saved.instances.find((item) => item.id === serverId)
  if (!server) {
    return saved.effectivePolicy.managedLocked && saved.instances.length > 0
      ? { kind: 'error', code: 'policy-blocked' }
      : { kind: 'needs-server', origin: null }
  }
  if (saved.accounts[serverId]?.state === 'signed-in') return null
  return {
    kind: 'needs-sign-in',
    instanceId: serverId,
    instanceName: server.name,
    origin: server.origin,
  }
}

/** Why the last sign-in to a company server brought no account back, as its home page says it. */
function companySignInProblem(
  session: InstanceAccountSession | null | undefined,
  server: string,
  clientVersion: string,
  t: TeamTranslate,
): { title: string; body: string } | null {
  switch (session?.failure) {
    case 'certificate-changed':
      return {
        title: t('teamInstances.home.certChangedTitle', { server }),
        body: t('teamInstances.home.certChangedBody'),
      }
    case 'upgrade-required':
      return {
        title: t('teamInstances.home.upgradeTitle'),
        body: t('teamInstances.home.upgradeBody', {
          server,
          minimum: session.minimumClientVersion ?? '',
          current: clientVersion,
        }),
      }
    case 'policy-blocked':
      return {
        title: t('teamInstances.home.policyUpdateTitle', { server }),
        body: t('teamInstances.home.policyUpdateBody'),
      }
    case 'disabled':
      return {
        title: t('teamInstances.home.disabledTitle', { server }),
        body: t('teamInstances.home.disabledBody'),
      }
    case 'network':
      return {
        title: t('teamInstances.home.unreachableTitle', { server }),
        body: t('teamInstances.home.unreachableBody'),
      }
    case 'timeout':
      return {
        title: t('teamInstances.browserSignIn.timeoutTitle'),
        body: t('teamInstances.browserSignIn.timeoutBody'),
      }
    case 'instance-mismatch':
    case 'local':
    case 'service':
      return {
        title: t('teamInstances.browserSignIn.rejectedTitle'),
        body: t('teamInstances.browserSignIn.rejectedBody', { server }),
      }
    default:
      return null
  }
}

function StopCard({
  tone,
  title,
  body,
  children,
}: {
  tone: 'warn' | 'bad'
  title: string
  body: string
  children?: ReactNode
}) {
  return (
    <TeamCard>
      <div className="yy-team-status-hero">
        <div className="yy-team-status-hero__head" data-tone={tone}>
          <TeamIcon icon={Alert02Icon} size={18} />
          <h1>{title}</h1>
        </div>
        <p className="yy-team-status-hero__body">{body}</p>
        {children && <div className="yy-team-buttons">{children}</div>}
      </div>
    </TeamCard>
  )
}

/** Starts over each time it is opened, also from the sidebar while an earlier invite shows. */
export default function InvitePage(props: InvitePageProps) {
  const main = useViewStore((s) => s.main)
  const [opened, setOpened] = useState({ main, times: 0 })
  if (opened.main !== main) setOpened({ main, times: opened.times + 1 })
  return <InviteFlow key={opened.times} {...props} />
}

function InviteFlow({ initialLink }: InvitePageProps) {
  const { t, i18n } = useTeamText()
  const { t: tw } = useTeamWorkspaceText()
  const { t: ts } = useTranslation('settings')
  const [link, setLink] = useState(initialLink ?? '')
  const [explicitServerId, setExplicitServerId] = useState<string>('')
  const [flow, setFlow] = useState<InviteFlowState>({ kind: 'empty' })
  const [submitting, setSubmitting] = useState<'claim' | 'decline' | null>(null)
  const snapshot = useInstancesStore((s) => s.snapshot)
  const officialStatus = useAccountStore((s) => s.status)
  const linkInputRef = useRef<HTMLInputElement | null>(null)
  const autoPreviewedRef = useRef(false)
  const awaitingSignInIdRef = useRef<string | null>(null)
  // A code names no server, so it goes to the one the page shows and to no other.
  const codeServerId = explicitServerId || snapshot?.activeInstanceId || OFFICIAL_INSTANCE_ID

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
      const web = parseTeamInviteLink(target)
      const native = parseNativeTeamInviteDeepLink(target)
      const isBare = isBare4PartCode(target)
      if (!web && !native && !isBare) {
        setFlow({ kind: 'error', code: 'invalid-link' })
        return
      }
      const teamsApi = window.kettu?.teams
      const instancesApi = window.kettu?.instances
      // Signing in and joining stay with this server, whatever becomes the current one meanwhile.
      if (isBare) setExplicitServerId(codeServerId)
      setFlow({ kind: 'loading' })
      try {
        if (teamsApi && !isWeb) {
          const chosenInstance = isBare ? codeServerId : undefined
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
            web &&
            !chainRes.ok &&
            (chainRes.code === 'needs_server' || chainRes.code === 'needs_sign_in')
          if (!needsOnboarding) {
            const before =
              web || chainRes.ok
                ? null
                : await stepBeforeInvite(native?.instanceId ?? codeServerId, chainRes.code)
            if (before) {
              setFlow(before)
              return
            }
            const mapped = mapTeamErrorToInviteError(chainRes.ok ? 'service' : chainRes.code)
            const server = snapshot?.instances.find((item) =>
              web ? item.origin === web.origin : item.id === (native?.instanceId ?? codeServerId),
            )
            setFlow({
              kind: 'error',
              code: mapped.code,
              teamErrorCode: mapped.teamErrorCode,
              origin: server?.origin,
              instanceId: server?.id,
            })
            return
          }
        }
        if (!instancesApi || !web) {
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
    [codeServerId, link, snapshot],
  )

  useEffect(() => {
    // A code waits for the user to see which server it goes to.
    if (initialLink && !isBare4PartCode(initialLink) && !autoPreviewedRef.current) {
      autoPreviewedRef.current = true
      void loadPreview(initialLink)
    }
  }, [initialLink, loadPreview])

  // Auto-resume invite preview once sign-in finishes for the target server.
  const signInId = flow.kind === 'needs-sign-in' ? flow.instanceId : null
  const signInState =
    signInId === OFFICIAL_INSTANCE_ID
      ? officialStatus?.state
      : signInId && snapshot?.accounts[signInId]?.state
  useEffect(() => {
    if (!signInId) return
    if (signInState === 'signing-in') {
      // It may have begun before this page was opened again.
      awaitingSignInIdRef.current = signInId
    } else if (signInState === 'signed-in' && awaitingSignInIdRef.current === signInId) {
      awaitingSignInIdRef.current = null
      void loadPreview()
    }
  }, [loadPreview, signInId, signInState])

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
      // An invite whose server is not known may still need one added instead.
      void cancelSignIn().then(() => loadPreview())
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
        const chosenInstance = isBare4PartCode(link) ? codeServerId : undefined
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
      const result = await api.declineInvite(webInviteLink(link.trim(), flow.preview.origin))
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

  const officialName = productName(i18n.language)
  const policy = snapshot?.effectivePolicy
  const canUseOfficial =
    officialStatus?.state === 'signed-out' &&
    (policy?.allowPersonalSpace ?? true) &&
    (policy?.allowPublicEgress ?? true)
  const signsInToOfficial =
    flow.kind === 'needs-sign-in' && flow.instanceId === OFFICIAL_INSTANCE_ID
  const targetInstance =
    flow.kind === 'needs-sign-in' && flow.instanceId !== OFFICIAL_INSTANCE_ID
      ? (snapshot?.instances.find((item) => item.id === flow.instanceId) ?? null)
      : null
  const targetOidc = targetInstance?.identityProviders.find((p) => p.type === 'oidc')
  const targetLoginHost =
    flow.kind === 'needs-sign-in'
      ? ((targetOidc ? URL.parse(targetOidc.issuer)?.host : null) ??
        URL.parse(flow.origin)?.host ??
        officialName)
      : ''
  const targetSession =
    flow.kind === 'needs-sign-in' && flow.instanceId !== OFFICIAL_INSTANCE_ID
      ? snapshot?.accounts[flow.instanceId]
      : null
  const isSigningInTarget =
    flow.kind === 'needs-sign-in' &&
    (flow.instanceId === OFFICIAL_INSTANCE_ID
      ? officialStatus?.state === 'signing-in'
      : targetSession?.state === 'signing-in' ||
        // The browser did not open, but its address can be copied.
        (targetSession?.failure === 'local' && Boolean(targetSession.signInUrl)))
  const certificateChanged = targetSession?.failure === 'certificate-changed'
  const serverChecked = flow.kind === 'needs-sign-in' && !certificateChanged

  const headerState = (() => {
    switch (flow.kind) {
      case 'loading':
        return { text: t('teamInstances.invite.stateLoading'), tone: undefined }
      case 'preview':
        return { text: remainingLabel(flow.preview.expiresAt, t), tone: undefined }
      case 'needs-server':
        return { text: t('teamInstances.invite.stateTwoSteps'), tone: undefined }
      case 'needs-sign-in':
        return {
          text: serverChecked
            ? t('teamInstances.invite.stateOneStep')
            : t('teamInstances.invite.stateTwoSteps'),
          tone: undefined,
        }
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
        return {
          text: link.trim() ? '' : t('teamInstances.invite.stateEmpty'),
          tone: undefined,
        }
    }
  })()

  const dock = (() => {
    if (flow.kind === 'needs-server') {
      const { origin } = flow
      return (
        <>
          <span className="yy-team-dock-note">{t('teamInstances.invite.stepsDockNote')}</span>
          <span className="yy-team-dock-actions">
            <Button size="md" variant="secondary" onClick={leave}>
              {t('teamInstances.common.cancel')}
            </Button>
            {origin === null && canUseOfficial && (
              <Button
                size="md"
                variant="secondary"
                onClick={() => {
                  setFlow(OFFICIAL_SIGN_IN)
                  handleStartSignIn(OFFICIAL_INSTANCE_ID)
                }}
              >
                {tw('teamWorkspace.create.noServerSignIn')}
              </Button>
            )}
            <Button
              size="md"
              onClick={() =>
                openTeamServerAdd({
                  initialUrl: origin ?? undefined,
                  returnToInvite: link.trim(),
                })
              }
            >
              {origin === null
                ? t('teamInstances.addServer.title')
                : t('teamInstances.invite.checkServerAction')}
            </Button>
          </span>
        </>
      )
    }
    if (flow.kind === 'needs-sign-in' && !isSigningInTarget) {
      const next = certificateChanged
        ? {
            text: t('teamInstances.invite.checkServerAction'),
            run: () => openTeamServerAdd({ initialUrl: flow.origin, returnToInvite: link.trim() }),
          }
        : targetSession?.failure === 'upgrade-required'
          ? {
              text: t('teamInstances.common.checkForUpdates'),
              run: () => openSettings('about'),
            }
          : {
              text: t('teamInstances.common.signIn'),
              run: () => handleStartSignIn(flow.instanceId),
            }
      return (
        <>
          <span className="yy-team-dock-note">{t('teamInstances.invite.stepsDockNote')}</span>
          <span className="yy-team-dock-actions">
            <Button size="md" variant="secondary" onClick={leave}>
              {t('teamInstances.common.cancel')}
            </Button>
            {(!isWeb || flow.instanceId === OFFICIAL_INSTANCE_ID) && (
              <Button size="md" onClick={next.run}>
                {next.text}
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

  const pasteAgain = (
    <Button
      size="md"
      onClick={() => {
        setFlow({ kind: 'empty' })
        window.setTimeout(() => linkInputRef.current?.focus(), 0)
      }}
    >
      {t('teamInstances.invite.pasteAgain')}
    </Button>
  )

  const renderErrorHero = (err: Extract<InviteFlowState, { kind: 'error' }>) => {
    const server =
      snapshot?.instances.find((item) => item.id === err.instanceId)?.name ??
      (err.origin ? (URL.parse(err.origin)?.host ?? err.origin) : '')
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
        title: tw('teamWorkspace.common.keyringUnavailableTitle'),
        body: keyringHelpText(tw),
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
        primary: pasteAgain,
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
    if (err.teamErrorCode === 'not_found' && isBare4PartCode(link)) {
      return {
        title: t('teamInstances.invite.errCodeNotFoundTitle'),
        body: t('teamInstances.invite.errCodeNotFoundBody'),
        primary: pasteAgain,
      }
    }
    switch (err.code) {
      case 'invalid-link':
        if (isWeb && (isBare4PartCode(link) || parseNativeTeamInviteDeepLink(link))) {
          return {
            title: t('teamInstances.invite.errWebTitle'),
            body: tw('teamWorkspace.inviteExtra.webJoinBlocked'),
            primary: pasteAgain,
          }
        }
        return {
          title: t('teamInstances.invite.errIncompleteTitle'),
          body: t('teamInstances.invite.errIncompleteBody'),
          primary: pasteAgain,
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
                  setFlow(OFFICIAL_SIGN_IN)
                  await signInOfficial()
                } else {
                  const saved = snapshot?.instances.find((item) => item.id === targetId) ?? null
                  await signOutInstance(targetId)
                  awaitingSignInIdRef.current = targetId
                  setFlow({
                    kind: 'needs-sign-in',
                    instanceId: targetId,
                    instanceName: server,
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
          title: t('teamInstances.home.certChangedTitle', { server }),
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
            server,
            minimum: err.minimumClientVersion ?? '',
            current: snapshot?.clientVersion ?? '',
          }),
          primary: (
            <Button size="md" onClick={() => openSettings('about')}>
              {t('teamInstances.common.checkForUpdates')}
            </Button>
          ),
        }
      case 'disabled':
        return {
          title: t('teamInstances.home.disabledTitle', { server }),
          body: t('teamInstances.home.disabledBody'),
          primary: (
            <Button size="md" onClick={leave}>
              {t('teamInstances.common.close')}
            </Button>
          ),
        }
      case 'policy-blocked':
        return {
          title: t('teamInstances.invite.errPolicyTitle'),
          body: t('teamInstances.invite.errPolicyBody'),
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

  const officialFailure = officialStatus?.state === 'signed-out' ? officialStatus.failure : null
  const signInProblem =
    flow.kind !== 'needs-sign-in' || isSigningInTarget
      ? null
      : !signsInToOfficial
        ? companySignInProblem(targetSession, flow.instanceName, snapshot?.clientVersion ?? '', t)
        : officialFailure && {
            title: t('teamInstances.browserSignIn.rejectedTitle'),
            body: ts(`account.failures.${officialFailure}`),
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
        <TeamCard>
          <TeamLine
            title={t('teamInstances.invite.emptyTitle')}
            note={isWeb ? undefined : tw('teamWorkspace.inviteExtra.nativeCodeHint')}
          />
          <div className="pr-3 pb-4 pl-4">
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
          </div>
          {!isWeb && isBare4PartCode(link) && (
            <TeamLine title={tw('teamWorkspace.inviteExtra.serverSelectLabel')}>
              {(snapshot?.instances.length ?? 0) > 0 ? (
                <SettingSelect
                  label={tw('teamWorkspace.inviteExtra.serverSelectLabel')}
                  value={codeServerId}
                  options={[
                    { value: OFFICIAL_INSTANCE_ID, label: officialName },
                    ...(snapshot?.instances ?? []).map((inst) => ({
                      value: inst.id,
                      label: inst.name,
                    })),
                  ]}
                  onChange={setExplicitServerId}
                />
              ) : (
                <>
                  <span className="yy-team-val">{officialName}</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => openTeamServerAdd({ returnToInvite: link.trim() })}
                  >
                    {t('teamInstances.addServer.title')}
                  </Button>
                </>
              )}
            </TeamLine>
          )}
          <TeamQuiet text={t('teamInstances.invite.emptyBody')} />
        </TeamCard>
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
              {flow.origin === null
                ? t('teamInstances.invite.fromUnknownHeading')
                : signsInToOfficial
                  ? t('teamInstances.invite.fromOfficialHeading')
                  : t('teamInstances.invite.fromHostHeading', {
                      host: URL.parse(flow.origin)?.host ?? flow.origin,
                    })}
            </h1>
            {!certificateChanged && (
              <p className="ui-as-page-sub k-page-sub">
                {flow.origin === null
                  ? canUseOfficial
                    ? t('teamInstances.invite.fromUnknownSubOrOfficial')
                    : t('teamInstances.invite.fromUnknownSub')
                  : signsInToOfficial
                    ? t('teamInstances.invite.fromOfficialSub')
                    : flow.kind === 'needs-server'
                      ? t('teamInstances.invite.fromHostSub')
                      : t('teamInstances.invite.fromHostSignInSub')}
              </p>
            )}
          </header>
          <TeamCard>
            <ol className="yy-team-steps">
              {!signsInToOfficial && (
                <li
                  data-done={serverChecked ? 'true' : undefined}
                  data-current={serverChecked ? undefined : 'true'}
                >
                  <span className="yy-team-steps__num" aria-hidden="true">
                    {serverChecked ? <TeamIcon icon={Tick02Icon} size={12} /> : '1'}
                  </span>
                  <span>{t('teamInstances.invite.stepCheckServer')}</span>
                </li>
              )}
              <li data-current={serverChecked ? 'true' : undefined}>
                <span className="yy-team-steps__num" aria-hidden="true">
                  {signsInToOfficial ? '1' : '2'}
                </span>
                <span>
                  {signsInToOfficial
                    ? tw('teamWorkspace.create.noServerSignIn')
                    : t('teamInstances.invite.stepSignIn')}
                </span>
              </li>
              <li>
                <span className="yy-team-steps__num" aria-hidden="true">
                  {signsInToOfficial ? '2' : '3'}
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

          {signInProblem && (
            <div className="mt-4">
              <StopCard tone="warn" title={signInProblem.title} body={signInProblem.body} />
            </div>
          )}

          {flow.kind === 'needs-sign-in' && isSigningInTarget && (
            <div className="mt-4">
              <BrowserSignInCard
                official={signsInToOfficial}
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
            <StopCard tone="bad" title={hero.title} body={hero.body}>
              {hero.primary}
            </StopCard>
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
