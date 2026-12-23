// Pure UI model helpers for Team Edition Y3 screens (zero DOM/window dependencies).

import type { PreparedRecoveryCode, TeamDetailSnapshot, TeamSummary } from './types'

/** Validates that all 4 challenged recovery code groups match exactly (never skippable). */
export function recoveryAnswersMatch(
  prepared: PreparedRecoveryCode | null,
  answers: Record<number, string>,
): boolean {
  if (!prepared || prepared.verifyGroups.length !== 4) return false
  return prepared.verifyGroups.every(
    (g) => (answers[g.index] ?? '').trim().toUpperCase() === g.expected.toUpperCase(),
  )
}

/** Converts user group answers into normalized confirmation entries for IPC submission. */
export function buildConfirmedGroups(
  prepared: PreparedRecoveryCode,
  answers: Record<number, string>,
): Array<{ index: number; value: string }> {
  return prepared.verifyGroups.map((g) => ({
    index: g.index,
    value: (answers[g.index] ?? '').trim().toUpperCase(),
  }))
}

/** True when all 3 SAS 5-digit groups are filled (zero skip allowed). */
export function sasGroupsComplete(groups: readonly string[]): boolean {
  return groups.length === 3 && groups.every((g) => /^\d{5}$/.test(g.trim()))
}

/** Detects company recovery shares (YCRS) which must be rejected immediately in online clients. */
export function isYcrsShareInput(raw: string): boolean {
  return /^YCRS[-_\s]?/i.test(raw.trim())
}

/** Whether this computer still has to be let into the team, or was put out of it. */
export function needsTeamDevice({ myDeviceStatus }: Pick<TeamSummary, 'myDeviceStatus'>): boolean {
  return myDeviceStatus !== 'approved' && myDeviceStatus !== 'browser'
}

/** The user's other devices that the team has let in and that can let this one in. */
export function otherOwnDevices({ summary, devices }: TeamDetailSnapshot) {
  return devices.filter(
    (d) =>
      d.accountId === summary.myAccountId &&
      !d.revoked &&
      d.deviceId !== summary.myDeviceId &&
      (d.kind === 'computer' || d.kind === 'phone'),
  )
}

/** Counts pending attention items shown as badges in the team sidebar navigation. */
export function teamDevicesAttentionCount(detail: TeamDetailSnapshot | null): number {
  if (!detail) return 0
  const { summary } = detail
  // A team to confirm is one of the reasons this computer is not in yet, so it counts once.
  const ownDevice = needsTeamDevice(summary) || summary.method4Confirmation !== null
  return Number(ownDevice) + Number(summary.lockState.level !== 'none')
}

/** Whether the server gives no answer now, so what shows was saved and nothing can be changed. */
export function isTeamAway({ connection }: Pick<TeamSummary, 'connection'>): boolean {
  return connection === 'offline' || connection === 'signed-out'
}

/** Summarizes team status line shown in the top computer/team switcher. */
export function teamSwitcherStatusKind(
  summary: TeamSummary,
):
  | 'offline'
  | 'signed-out'
  | 'removed'
  | 'locked'
  | 'pending-device'
  | 'pending-approvals'
  | 'ready' {
  // Without an answer the rest is only what was so before.
  if (summary.connection === 'offline' || summary.connection === 'signed-out') {
    return summary.connection
  }
  if (summary.myDeviceStatus === 'removed' || summary.removedInfo) return 'removed'
  if (summary.lockState.level !== 'none') return 'locked'
  if (needsTeamDevice(summary)) return 'pending-device'
  if (summary.pendingApprovalsCount > 0) return 'pending-approvals'
  return 'ready'
}
