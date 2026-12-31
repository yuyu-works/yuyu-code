import type { Verified } from '@shared/team-crypto/local'
import { bytesToUuid, type TeamDetailSnapshot, type TeamPostRemovalChecklist } from '@shared/teams'
import type { TeamTransportContext } from './manager'

export function removalChecklist(
  ctx: TeamTransportContext,
  detail: TeamDetailSnapshot | undefined,
  accountId: string,
  revokedCount: number,
  now: number,
) {
  const memberName = detail?.members.find((m) => m.accountId === accountId)?.displayName ?? null
  const checklist: TeamPostRemovalChecklist = {
    memberAccountId: accountId,
    memberName,
    removedAt: now,
    revokedDeviceCount: revokedCount,
    rotatedProjects: (detail?.projects ?? [])
      .filter((p) => p.members.some((m) => m.accountId === accountId))
      .map((p) => ({
        projectId: p.projectId,
        projectName: p.name ?? p.code,
        status: p.memberCount <= 1 ? 'empty-needs-recovery' : 'pending',
        recipientCount: Math.max(0, p.memberCount - 1),
      })),
    externalItems: [
      ...(ctx.allowedGitHosts ?? []).map((host, i) => ({
        id: `git-${i}`,
        kind: 'git' as const,
        host,
        markedDone: false,
      })),
      ...(ctx.allowedModelEndpoints ?? []).map((host, i) => ({
        id: `model-${i}`,
        kind: 'model' as const,
        host,
        markedDone: false,
      })),
    ],
  }
  return checklist
}

// A team removal hides the member immediately, even before the project has rotated.
// Only the verified project change after that removal can finish the checklist item.
export function noteRotations(
  checklists: TeamPostRemovalChecklist[],
  projectId: string,
  team: Verified[],
  project: Verified[],
) {
  for (const { memberAccountId, rotatedProjects } of checklists) {
    const item = rotatedProjects.find((p) => p.projectId === projectId)
    if (item?.status !== 'pending') continue
    const removal = team.findLast(({ commit }) =>
      commit.ops.some((op) => op.code === 3 && bytesToUuid(op.target) === memberAccountId),
    )
    if (!removal) continue
    const rotated = project.some(
      ({ commit }) =>
        commit.teamHead &&
        commit.teamHead[0] >= removal.commit.seq &&
        commit.ops.some((op) => op.code === 23 && bytesToUuid(op.target) === memberAccountId) &&
        commit.ops.some((op) => op.code === 27),
    )
    if (rotated) item.status = 'rotated'
  }
}
