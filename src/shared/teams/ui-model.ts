// Pure UI model helpers for Team Edition Y3 screens (zero DOM/window dependencies).

import type {
  DecryptedResourceVersion,
  PreparedRecoveryCode,
  TeamDetailSnapshot,
  TeamFormFields,
  TeamMemberRecord,
  TeamRolledBackItem,
  TeamSummary,
} from './types'

export function needsResourceDraftReview(
  draft: TeamFormFields,
  resource: DecryptedResourceVersion,
) {
  return draft.base
    ? draft.base.version !== resource.version || draft.base.digestHex !== resource.digestHex
    : draft.body !== resource.body
}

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

/** Restoring grants access, so it requires an approved device and the right to manage the target. */
export function showRestoreMember(team: TeamSummary, member: TeamMemberRecord): boolean {
  return (
    member.status === 'suspended' &&
    !member.restorePending &&
    team.membersCurrent === true &&
    member.accountId !== team.myAccountId &&
    member.role !== 'owner' &&
    team.myDeviceStatus === 'approved' &&
    (team.myRole === 'owner' || (team.myRole === 'admin' && member.role === 'member'))
  )
}

// A team administrator cannot lift a company suspension. Older servers omit this field.
export function canRestoreMember(team: TeamSummary, member: TeamMemberRecord): boolean {
  return showRestoreMember(team, member) && member.accountStatus !== 'disabled'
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

/**
 * What there is to do on this computer while the server is being restored from a backup: compare
 * its records with the server's, or wait until the server knows this account in the team again.
 */
export function restoreStep(
  summary: Pick<TeamSummary, 'restoreReplayMode' | 'missingInRestore' | 'myDeviceStatus'>,
): 'compare' | 'wait' | null {
  if (!summary.restoreReplayMode) return null
  if (summary.missingInRestore) return 'wait'
  // The records are there to read without the keyring as well.
  const { myDeviceStatus } = summary
  return myDeviceStatus === 'approved' || myDeviceStatus === 'keyring-unavailable'
    ? 'compare'
    : null
}

/**
 * Whose computers have to compare the records before the server ends a restore, by the newest
 * record known here. For the team and any project that they are in, those are the owner's. For
 * another project, those of all its leads.
 */
export function restoreWaitsFor({
  members,
  projects,
}: Pick<TeamDetailSnapshot, 'members' | 'projects'>): {
  ownerId: string | null
  others: Array<{ projectId: string; leadIds: string[] }>
} {
  const ownerId = members.find((m) => m.role === 'owner')?.accountId ?? null
  const others = projects
    .filter((p) => p.members.length > 0 && !p.members.some((m) => m.accountId === ownerId))
    .map(({ projectId, members: people }) => ({
      projectId,
      leadIds: people.filter((m) => m.role === 'lead').map((m) => m.accountId),
    }))
  return { ownerId, others }
}

/** All that went back in a team and its projects, which the user goes on with at once. */
export function rolledBackItems({
  summary,
  projects,
}: Pick<TeamDetailSnapshot, 'summary' | 'projects'>): TeamRolledBackItem[] {
  const locks = [summary.lockState, ...projects.map((p) => p.lockState)]
  return locks.flatMap((lock) => lock.rolledBack ?? [])
}

/** Counts pending attention items shown as badges in the team sidebar navigation. */
export function teamDevicesAttentionCount(detail: TeamDetailSnapshot | null): number {
  if (!detail) return 0
  const { summary } = detail
  // A team to confirm is one of the reasons this computer is not in yet, so it counts once.
  const ownDevice = needsTeamDevice(summary) || summary.method4Confirmation !== null
  const restoring = restoreStep(summary) !== null
  return Number(ownDevice) + Number(summary.lockState.level !== 'none') + Number(restoring)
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
  if (summary.updateRequired && summary.lockState.level !== 'none') return 'locked'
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
