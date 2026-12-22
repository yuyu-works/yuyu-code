// Formatting and status helpers for company server switcher, home, and info screens.

import type {
  EffectiveInstancePolicy,
  InstanceAccountSession,
  SavedInstanceRecord,
} from '@shared/instances'
import type { TeamSummary } from '@shared/teams'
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
      return t('teamWorkspace.common.statusPending')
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
