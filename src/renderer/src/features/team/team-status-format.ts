// Formatting and status helpers for company server switcher, home, and info screens.

import type {
  EffectiveInstancePolicy,
  InstanceAccountSession,
  SavedInstanceRecord,
} from '@shared/instances'
import type { TeamDetailSnapshot, TeamDeviceKind, TeamSummary } from '@shared/teams'
import type { TeamTranslate, TeamWorkspaceKey, TeamWorkspaceTranslate } from './team-i18n'
import { teamSwitcherStatusKind } from './team-ui-model'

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

/** Where this computer stands with a team that has not let it in, or not all the way. */
export function ownDeviceText(
  t: TeamWorkspaceTranslate,
  { myDeviceStatus }: Pick<TeamSummary, 'myDeviceStatus'>,
): string {
  return t(DEVICE_STATUS_TEXT[myDeviceStatus] ?? 'teamWorkspace.common.statusComputerPending')
}

/** What a team's row says about it. */
export function teamStatusText(
  team: TeamSummary,
  t: TeamWorkspaceTranslate,
  ty: TeamTranslate,
): string {
  switch (teamSwitcherStatusKind(team)) {
    case 'offline':
      return ty('teamInstances.switcher.rowUnreachablePlain')
    case 'signed-out':
      return ty('teamInstances.switcher.rowExpired')
    case 'removed':
      return t('teamWorkspace.common.statusRemoved')
    case 'locked':
      return t('teamWorkspace.common.statusLocked')
    case 'pending-device':
      return ownDeviceText(t, team)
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

export function formatRelativeAgo(timestampMs: number, nowMs: number, locale: string): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  try {
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
    if (diffSec < 60) return rtf.format(0, 'minute')
    const mins = Math.floor(diffSec / 60)
    if (mins < 60) return rtf.format(-mins, 'minute')
    const hours = Math.floor(mins / 60)
    if (hours < 24) return rtf.format(-hours, 'hour')
    const days = Math.floor(hours / 24)
    return rtf.format(-days, 'day')
  } catch {
    const mins = Math.max(1, Math.floor(diffSec / 60))
    return `${mins}m`
  }
}

export type ServerDisplayStatus =
  | 'computer-offline'
  | 'cert-changed'
  | 'upgrade'
  | 'policy-paused'
  | 'disabled'
  | 'connecting'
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
