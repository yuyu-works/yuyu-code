// Formatting and status helpers for company server switcher, home, and info screens.

import type {
  EffectiveInstancePolicy,
  InstanceAccountSession,
  SavedInstanceRecord,
} from '@shared/instances'
import type { TeamDetailSnapshot, TeamDeviceKind, TeamSummary } from '@shared/teams'
import { platform } from '@renderer/lib/platform'
import type { TeamTranslate, TeamWorkspaceKey, TeamWorkspaceTranslate } from './team-i18n'
import { teamSwitcherStatusKind } from './team-ui-model'

export function declinedOwnerDevice({ lockState, myRole }: TeamSummary): boolean {
  return (
    lockState.reasonCode === 'code_mismatch_approved' &&
    (myRole === 'owner' || lockState.ownerDevice === true)
  )
}

/** The same warning appears on the page and when confirming a new request. */
export function teamLockNotice(t: TeamWorkspaceTranslate, summary: TeamSummary, canRekey = false) {
  const { reasonCode, level } = summary.lockState
  const title = t('teamWorkspace.devices.lockedTitle')
  switch (reasonCode) {
    case 'code_mismatch':
      return {
        title: t('teamWorkspace.devices.otherCodeTitle'),
        body: t('teamWorkspace.devices.otherCodeBody'),
      }
    case 'code_mismatch_approved':
      return {
        title: t('teamWorkspace.devices.otherCodeTitle'),
        body: declinedOwnerDevice(summary)
          ? t('teamWorkspace.devices.listedOwnerBody')
          : t('teamWorkspace.devices.listedBody'),
      }
    case 'approver_mismatch':
      return {
        title: t('teamWorkspace.devices.unconfirmedTitle'),
        body: t('teamWorkspace.devices.unconfirmedBody'),
      }
    case 'team_missing':
      return { title, body: t('teamWorkspace.devices.lockedMissingBody') }
    case 'invalid_envelope':
      return {
        title,
        body: canRekey
          ? t('teamWorkspace.devices.lockedKeyRenew')
          : t('teamWorkspace.devices.lockedKeyBody'),
      }
    default:
      return {
        title,
        body:
          level === 'alarm'
            ? t('teamWorkspace.devices.lockedAlarmBody')
            : t('teamWorkspace.devices.lockedBody'),
      }
  }
}

/** The text for a list that is empty, which is only sure while the server answers. */
export function emptyText(
  t: TeamWorkspaceTranslate,
  { connection }: Pick<TeamSummary, 'connection'>,
  empty: TeamWorkspaceKey,
): string {
  return t(connection === 'online' ? empty : 'teamWorkspace.common.notRead')
}

/** A person's name, or what they are in the team while the server has given none. */
export function personName(
  t: TeamWorkspaceTranslate,
  { members }: Pick<TeamDetailSnapshot, 'members'>,
  accountId: string | null,
  name?: string | null,
  fallback: TeamWorkspaceKey = 'teamWorkspace.common.personAccount',
): string {
  const member = members.find((m) => m.accountId === accountId)
  const known = name || member?.displayName
  if (known) return known
  if (member?.role === 'owner') return t('teamWorkspace.common.personOwner')
  if (member?.role === 'admin') return t('teamWorkspace.common.personAdmin')
  return t(fallback)
}

const DEVICE_KIND_TEXT: Record<TeamDeviceKind, TeamWorkspaceKey> = {
  computer: 'teamWorkspace.common.deviceComputer',
  phone: 'teamWorkspace.common.devicePhone',
  'team-recovery': 'teamWorkspace.common.deviceTeamRecovery',
  'project-recovery': 'teamWorkspace.common.deviceProjectRecovery',
  'company-recovery': 'teamWorkspace.common.deviceCompanyRecovery',
}

export function deviceKindText(t: TeamWorkspaceTranslate, kind: TeamDeviceKind): string {
  return t(DEVICE_KIND_TEXT[kind])
}

/** How long a request, a check or an invite still lasts. Null when it is over or not known. */
export function timeLeftText(
  t: TeamWorkspaceTranslate,
  expiresAt: string,
  now: number,
): string | null {
  const ms = Date.parse(expiresAt) - now
  if (!(ms > 0)) return null
  const hours = Math.floor(ms / 3_600_000)
  return hours > 0
    ? t('teamWorkspace.common.hoursLeft', { count: hours })
    : t('teamWorkspace.common.minutesLeft', { minutes: Math.ceil(ms / 60_000) })
}

const DEVICE_STATUS_TEXT: Partial<Record<TeamSummary['myDeviceStatus'], TeamWorkspaceKey>> = {
  'waiting-approval': 'teamWorkspace.common.statusWaiting',
  'needs-method4-confirm': 'teamWorkspace.devices.method4Title',
  'keyring-unavailable': 'teamWorkspace.common.keyringUnavailableTitle',
  removed: 'teamWorkspace.common.statusRemoved',
}

/**
 * Where this computer stands with a team that has not let it in, or not all the way. Nobody can
 * approve a `request` that ran out, so that one is not waited for.
 */
export function ownDeviceText(
  t: TeamWorkspaceTranslate,
  { myDeviceStatus, removedInfo }: Pick<TeamSummary, 'myDeviceStatus' | 'removedInfo'>,
  request?: TeamDetailSnapshot['myPendingEnrollment'],
): string {
  if (removedInfo?.deviceRevoked) return t('teamWorkspace.common.statusRevoked')
  const over = request?.expired || request?.sasTimedOut
  if (!over && myDeviceStatus === 'waiting-approval' && request?.safetyCode) {
    if (!request.codeConfirmed) return t('teamWorkspace.common.statusCodeAsked')
  }
  const text = over ? null : DEVICE_STATUS_TEXT[myDeviceStatus]
  return t(text ?? 'teamWorkspace.common.statusComputerPending')
}

/** How to get a keyring that does not open to do so. */
export function keyringHelpText(t: TeamWorkspaceTranslate): string {
  return platform === 'linux'
    ? t('teamWorkspace.common.keyringUnavailableLinux')
    : t('teamWorkspace.common.keyringUnavailableBody')
}

/** What a team's row says about it. */
export function teamStatusText(
  team: TeamSummary,
  t: TeamWorkspaceTranslate,
  ty: TeamTranslate,
  request?: TeamDetailSnapshot['myPendingEnrollment'],
): string {
  if (team.updateRequired && team.lockState.level === 'none')
    return t('teamWorkspace.errors.client_upgrade_required')
  switch (teamSwitcherStatusKind(team)) {
    case 'offline':
      return ty('teamInstances.switcher.rowUnreachablePlain')
    case 'signed-out':
      return ty('teamInstances.switcher.rowExpired')
    case 'removed':
      return ownDeviceText(t, team)
    case 'locked':
      return t('teamWorkspace.common.statusLocked')
    case 'pending-device':
      return ownDeviceText(t, team, request)
    case 'pending-approvals':
      return t('teamWorkspace.nav.pendingApprovals', { count: team.pendingApprovalsCount })
    default:
      return t('teamWorkspace.nav.projectCount', { count: team.projectCount })
  }
}

export function formatShortDate(iso: string | number, locale: string): string {
  const ts = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(ts)) return typeof iso === 'string' ? iso : ''
  try {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(ts))
  } catch {
    return new Date(ts).toISOString().slice(0, 10)
  }
}

/** Whether the app keeps this sign-in going by itself, which it also does while it waits. */
export function isKeptSignIn(session: InstanceAccountSession | null | undefined): boolean {
  return session?.sessionEndsAt != null
}

export type ServerDisplayStatus =
  | 'computer-offline'
  | 'cert-changed'
  | 'upgrade'
  | 'policy-paused'
  | 'disabled'
  | 'no-access'
  | 'connecting'
  | 'unconfirmed'
  | 'unreachable'
  | 'expired'
  | 'signed-out'
  | 'ready'

export function resolveServerDisplayStatus(options: {
  instance: SavedInstanceRecord
  session: InstanceAccountSession | undefined
  policy: EffectiveInstancePolicy | undefined
  isActive: boolean
  computerOffline: boolean
}): ServerDisplayStatus {
  const { session, policy, isActive, computerOffline } = options
  if (computerOffline) return 'computer-offline'
  if (session?.failure === 'certificate-changed' || session?.changedCertificate) {
    return 'cert-changed'
  }
  if (
    session?.failure === 'upgrade-required' ||
    (isActive && policy?.blockedReason === 'client-version-too-old')
  ) {
    return 'upgrade'
  }
  if (
    session?.failure === 'policy-blocked' ||
    (isActive && policy?.blockedReason !== null && policy?.blockedReason !== undefined)
  ) {
    return 'policy-paused'
  }
  if (session?.state === 'disabled' || session?.failure === 'disabled') {
    return 'disabled'
  }
  if (session?.state === 'signing-in') {
    return 'connecting'
  }
  if (session?.failure === 'network') {
    return 'unreachable'
  }
  if (session?.failure === 'no-access') {
    return 'no-access'
  }
  if (session?.failure === 'sign-in-unconfirmed') {
    return 'unconfirmed'
  }
  // A server in trouble, which signing in again does not help.
  if (session?.failure === 'service' && isKeptSignIn(session)) {
    return 'unreachable'
  }
  if (session?.state === 'expired') {
    return 'expired'
  }
  if (session?.state === 'signed-in') {
    return 'ready'
  }
  return 'signed-out'
}

export function companyAccountDisplayName(
  session: InstanceAccountSession | null | undefined,
  fallbackLabel: string,
): string {
  const raw = session?.account?.name?.trim()
  return raw ? raw : fallbackLabel
}

/** Extracts a human-readable CN or O label from an X.509 issuer DN for summary cards. */
export function friendlyIssuerName(dn: string): string {
  const cn = /(?:^|[,\n/]\s*)CN=([^,\n/]+)/i.exec(dn)?.[1]?.trim()
  if (cn) return cn
  const org = /(?:^|[,\n/]\s*)O=([^,\n/]+)/i.exec(dn)?.[1]?.trim()
  if (org) return org
  return dn
}
