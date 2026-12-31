import { bytesToHex } from '@noble/hashes/utils.js'
import type { State } from '@shared/team-crypto/chain'
import type { Verified } from '@shared/team-crypto/local'
import type {
  TeamDeviceKind,
  TeamDetailSnapshot,
  TeamProjectSummary,
  TeamSummary,
} from '@shared/teams'
import type { TeamAccountContext } from './manager'

export function sameMembership(summary: TeamSummary, account: TeamAccountContext): boolean {
  return (
    summary.myAccountId === account.accountId &&
    summary.instanceId === account.instanceId &&
    summary.instanceOrigin === account.origin
  )
}

/** Keep the last known roles until the next list confirms the server's changes. */
export function pendingRestoration(
  detail: TeamDetailSnapshot,
  accountId: string,
): TeamDetailSnapshot {
  const { summary, members } = detail
  return {
    ...detail,
    summary: summary.connection === 'online' ? { ...summary, connection: 'partial' } : summary,
    members: members.map((m) =>
      m.accountId === accountId && m.status === 'suspended' ? { ...m, restorePending: true } : m,
    ),
  }
}

/** What may be saved: invite links and safety codes are only for the run that made them. */
export function withoutCodes(detail: TeamDetailSnapshot): TeamDetailSnapshot {
  return {
    ...detail,
    // The next live member list will settle any outstanding restoration.
    members: detail.members.map((member) => {
      if (!member.restorePending) return member
      const copy = { ...member }
      delete copy.restorePending
      return copy
    }),
    invites: detail.invites.map((invite) => ({
      ...invite,
      webLink: '',
      nativeLink: null,
      fourPartCode: null,
    })),
    myPendingEnrollment: null,
  }
}

/** A listed project of which nothing has been read yet. */
export function unreadProject(teamId: string, projectId: string): TeamProjectSummary {
  return {
    projectId,
    teamId,
    code: '',
    name: null,
    description: null,
    myRole: null,
    leadCount: 0,
    memberCount: 0,
    leaderless: false,
    empty: false,
    members: [],
    hasProjectRecovery: false,
    projectRecoveryCustodianId: null,
    projectRecoveryCustodianName: null,
    chainSeq: 0,
    keyEpoch: 0,
    rekeyPending: false,
    recovering: false,
    writesPaused: true,
    markedPublicationsCount: 0,
    repo: null,
    localBinding: null,
    activeResourcesCount: 0,
    lockState: { level: 'none' },
  }
}

export function deviceKindLabel(kind: number): TeamDeviceKind {
  switch (kind) {
    case 1:
      return 'computer'
    case 2:
      return 'phone'
    case 3:
      return 'team-recovery'
    case 4:
      return 'project-recovery'
    default:
      return 'company-recovery'
  }
}

export type Removal = 'member' | 'self' | 'other'

export function removalOf(
  state: State,
  verified: Verified[],
  device: string,
  account: string,
): Removal {
  if (!state.members.has(account)) return 'member'
  const signer = verified.find(({ commit }) =>
    commit.ops.some((op) => op.code === 7 && bytesToHex(op.target) === device),
  )?.account
  return signer && bytesToHex(signer) === account ? 'self' : 'other'
}

export function removalNotice(
  reason: Removal | false,
  at: number,
): NonNullable<TeamSummary['removedInfo']> | null {
  if (!reason) return null
  return {
    byName: null,
    at,
    keysCleared: true,
    deviceRevoked: reason === 'member' ? undefined : reason,
  }
}
