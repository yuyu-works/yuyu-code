// The signed record can still show a member whose grant has ended. Ask for the active grants
// before showing what a departure would do, and again before sending the confirmed request.
import type {
  EmptyProjects,
  LeaveMembershipInput,
  MembershipScope,
  TeamActionResult,
  TeamDetailSnapshot,
} from '@shared/teams'
import { mapHttpError } from './failures'
import type { TeamHttpClient } from './http'
import { parseUuidField } from './ipc-validate'
import type { StoredTeamSecrets } from './storage'

export function matchesMembership(
  scope: MembershipScope,
  teamId: string,
  account: { instanceId: string; accountId: string },
): boolean {
  return (
    scope.teamId === teamId &&
    scope.instanceId === account.instanceId &&
    scope.myAccountId === account.accountId
  )
}

export async function requestLeave(
  http: TeamHttpClient,
  input: LeaveMembershipInput,
): Promise<TeamActionResult<EmptyProjects>> {
  const { teamId, myAccountId, projectId, confirmedEmptyProjects } = input
  const teams = await http.listTeams()
  if (!teams.ok) return mapHttpError(teams)
  const team = teams.data.teams.find((item) => item.id === teamId)
  if (!team) return { ok: false, code: 'not_found' }
  if (team.restoreReplayMode) return { ok: false, code: 'restore_replay_mode' }
  if (projectId === null && team.role === 'owner') return { ok: false, code: 'team_owner' }

  const listed = await http.listProjects(teamId)
  if (!listed.ok) return mapHttpError(listed)
  const projects = listed.data.projects.filter((p) => projectId === null || p.id === projectId)
  if (projectId !== null && !projects.length) return { ok: false, code: 'not_found' }
  const empty: EmptyProjects = []
  const needsLead: string[] = []
  for (const { id, code } of projects) {
    const result = await http.listProjectMembers(teamId, parseUuidField(id, 'projectId'))
    if (!result.ok) return mapHttpError(result)
    const { members } = result.data
    const me = members.find((m) => m.accountId === myAccountId)
    if (!me) return { ok: false, code: 'project_changed' }
    if (members.length === 1) {
      if (projectId !== null) return { ok: false, code: 'last_member' }
      empty.push({ id, code })
    } else if (me.role === 'lead' && !members.some((m) => m !== me && m.role === 'lead')) {
      needsLead.push(id)
    }
  }
  if (needsLead.length) return { ok: false, code: 'last_lead', projectIds: needsLead }
  if (confirmedEmptyProjects === null) return { ok: true, data: empty }
  if (
    confirmedEmptyProjects.length !== empty.length ||
    empty.some(({ id }) => !confirmedEmptyProjects.includes(id))
  ) {
    return { ok: false, code: 'project_changed' }
  }

  const left = await http.leave(teamId, projectId)
  if (!left.ok) return mapHttpError(left)
  if (
    left.data.accountId !== myAccountId ||
    (projectId === null && left.data.status !== 'removed')
  ) {
    return { ok: false, code: 'service' }
  }
  return { ok: true, data: empty }
}

export function dropProjectAccess(secrets: StoredTeamSecrets, projectId: string): void {
  delete secrets.projectKeys[projectId]
  const cache = secrets.offlineCache
  if (!cache) return
  delete cache.activations[projectId]
  delete cache.withdrawals[projectId]
  cache.detail = withoutProject(cache.detail, projectId)
}

/** Drop the local view immediately, even if the next sync cannot reach the server. */
export function withoutProject(detail: TeamDetailSnapshot, id: string): TeamDetailSnapshot {
  const projects = detail.projects.filter((p) => p.projectId !== id)
  const keep = (projectId: string) => projectId !== id
  return {
    ...detail,
    projects,
    summary: { ...detail.summary, projectCount: projects.length },
    members: detail.members.map((m) => ({ ...m, projectIds: m.projectIds.filter(keep) })),
    invites: detail.invites.filter((invite) => invite.projectId !== id),
    rekeyTasks: detail.rekeyTasks.filter((task) => task.projectId !== id),
    resources: detail.resources
      .filter((r) => r.projectId !== id)
      .map((r) => {
        const activeProjectIds = r.activeProjectIds?.filter(keep)
        return activeProjectIds
          ? { ...r, activeProjectIds, active: activeProjectIds.length > 0 }
          : r
      }),
  }
}
