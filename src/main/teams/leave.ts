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
import type { TeamAccountContext, TeamManagerOptions } from './manager'
import {
  emptyTeamState,
  readTeamSecrets,
  readTeamState,
  teamDirPath,
  wipeTeamSecretsAndCache,
  writeTeamSecrets,
  writeTeamState,
  type StoredTeamSecrets,
  type StoredTeamState,
} from './storage'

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

  const checked = await checkProjects(http, input)
  if (!checked.ok || confirmedEmptyProjects === null) return checked
  if (projectId === null) {
    // Earlier projects can lose their other lead while later ones are being read. Recheck
    // in reverse order. Only the server can cover a change after the last read.
    const latest = await checkProjects(http, input, true)
    if (!latest.ok) return latest
  }

  const left = await http.leave(teamId, projectId)
  if (!left.ok) return mapHttpError(left)
  if (
    left.data.accountId !== myAccountId ||
    (projectId === null && left.data.status !== 'removed')
  ) {
    return { ok: false, code: 'service' }
  }
  return checked
}

async function checkProjects(
  http: TeamHttpClient,
  input: LeaveMembershipInput,
  reverse = false,
): Promise<TeamActionResult<EmptyProjects>> {
  const { teamId, myAccountId, projectId, confirmedEmptyProjects } = input
  const listed = await http.listProjects(teamId)
  if (!listed.ok) return mapHttpError(listed)
  const projects = listed.data.projects.filter((p) => projectId === null || p.id === projectId)
  if (projectId !== null && !projects.length) return { ok: false, code: 'not_found' }
  if (reverse) projects.reverse()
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

  return { ok: true, data: empty }
}

interface PendingCleanup {
  teamId: string
  projectId: string | null
  writing?: Promise<StoredTeamState>
}

// The server has already accepted the leave. Only local work can be retried, never the
// request or a choice to delete worktrees. Keep the scope in memory even if the first write fails.
export class DepartureCleanup {
  private readonly pending = new Map<string, PendingCleanup>()

  constructor(private readonly options: TeamManagerOptions) {}

  pendingFor(account: TeamAccountContext): string[] {
    const { userDataPath } = this.options
    return [...this.pending].flatMap(([dir, { teamId }]) =>
      dir === teamDirPath(userDataPath, account.storageKey, account.accountId, teamId)
        ? [teamId]
        : [],
    )
  }

  async confirmed(
    account: TeamAccountContext,
    teamId: string,
    projectId: string | null,
  ): Promise<boolean> {
    const { userDataPath, log } = this.options
    const dir = teamDirPath(userDataPath, account.storageKey, account.accountId, teamId)
    this.pending.set(dir, { teamId, projectId })
    try {
      await this.readState(account, teamId)
      return true
    } catch {
      log.warn('Membership ended but local cleanup is pending', { teamId, projectId })
      return false
    }
  }

  // Task reads can run outside the team queue. They must wait for the same cleanup before
  // opening any keys or showing a cached project, including on an offline restart.
  async readState(account: TeamAccountContext, teamId: string): Promise<StoredTeamState> {
    const path = [this.options.userDataPath, account.storageKey, account.accountId, teamId] as const
    const dir = teamDirPath(...path)
    let pending = this.pending.get(dir)
    if (!pending) {
      const state = await readTeamState(...path)
      pending = this.pending.get(dir)
      if (!pending) {
        if (state.clearingProject === undefined) return state
        pending = { teamId, projectId: parseUuidField(state.clearingProject, 'projectId') }
        this.pending.set(dir, pending)
      }
    }
    const work = pending
    work.writing ??= this.finish(path, dir, work).finally(() => {
      delete work.writing
    })
    return work.writing
  }

  private async finish(
    path: readonly [string, string, string, string],
    dir: string,
    { teamId, projectId }: PendingCleanup,
  ): Promise<StoredTeamState> {
    const { cipher, wiped, leftProject } = this.options
    try {
      if (projectId === null) {
        const cleared = await wipeTeamSecretsAndCache(...path, null, {
          ...emptyTeamState(),
          leftVoluntarily: true,
        })
        this.pending.delete(dir)
        return cleared
      }
      const state = await readTeamState(...path)
      if (!state.clearingProject)
        await writeTeamState(...path, { ...state, clearingProject: projectId })
      const secrets = await readTeamSecrets(...path, cipher)
      if (secrets) {
        dropProjectAccess(secrets, projectId)
        await writeTeamSecrets(...path, cipher, secrets)
      }
      delete state.clearingProject
      await writeTeamState(...path, state)
      this.pending.delete(dir)
      return state
    } finally {
      if (projectId === null) wiped?.(teamId, dir)
      else leftProject?.(teamId, projectId, dir)
    }
  }
}

function dropProjectAccess(secrets: StoredTeamSecrets, projectId: string): void {
  delete secrets.projectKeys[projectId]
  for (const [id, invite] of Object.entries(secrets.inviteSecrets)) {
    if (invite.projectId === projectId) delete secrets.inviteSecrets[id]
  }
  const cache = secrets.offlineCache
  if (!cache) return
  // Old caches stored projects and resources at the top level, without a usable snapshot.
  if (!cache.detail) {
    delete secrets.offlineCache
    return
  }
  cache.activations ??= {}
  cache.withdrawals ??= {}
  delete cache.activations[projectId]
  delete cache.withdrawals[projectId]
  cache.detail = withoutProject(cache.detail, projectId)
}

/** Drop the local view immediately, even if the next sync cannot reach the server. */
export function withoutProject(detail: TeamDetailSnapshot, id: string): TeamDetailSnapshot {
  const projects = (detail.projects ?? []).filter((p) => p.projectId !== id)
  const keep = (projectId: string) => projectId !== id
  return {
    ...detail,
    projects,
    summary: { ...detail.summary, projectCount: projects.length },
    members: (detail.members ?? []).map((m) => ({
      ...m,
      projectIds: (m.projectIds ?? []).filter(keep),
    })),
    invites: (detail.invites ?? []).filter((invite) => invite.projectId !== id),
    rekeyTasks: (detail.rekeyTasks ?? []).filter((task) => task.projectId !== id),
    resources: (detail.resources ?? [])
      .filter((r) => r.projectId !== id)
      .map((r) => {
        const activeProjectIds = r.activeProjectIds?.filter(keep)
        return activeProjectIds
          ? { ...r, activeProjectIds, active: activeProjectIds.length > 0 }
          : r
      }),
  }
}
