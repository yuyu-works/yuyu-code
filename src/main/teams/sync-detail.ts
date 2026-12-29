import type { TeamDetailSnapshot, TeamProjectSummary } from '@shared/teams'

/** What may be saved: invite links and safety codes are only for the run that made them. */
export function withoutCodes(detail: TeamDetailSnapshot): TeamDetailSnapshot {
  return {
    ...detail,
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
