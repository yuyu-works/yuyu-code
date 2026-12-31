// The signed record can still show a member whose grant has ended. Ask for the active grants
// before showing what a departure would do, and again before sending the confirmed request.
import { sep } from 'node:path'
import type {
  EmptyProjects,
  LeaveMembershipInput,
  MembershipScope,
  TeamActionResult,
  TeamDetailSnapshot,
} from '@shared/teams'
import { instanceDataDir } from '../instances/storage'
import { currentSync } from './sync-scope'
import { isServerRefusal, mapHttpError, type TeamFailure } from './failures'
import { TeamHttpClient } from './http'
import { restoreProbe } from './update-required'
import { parseUuidField } from './ipc-validate'
import type { LocalTeam, TeamAccountContext, TeamManagerOptions } from './manager'
import {
  clearProjectDrafts,
  emptyTeamState,
  KeyringUnavailableError,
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

async function checkLeave(
  http: TeamHttpClient,
  input: LeaveMembershipInput,
): Promise<TeamActionResult<EmptyProjects>> {
  const { teamId, projectId, confirmedEmptyProjects } = input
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

/** With no team left to report restore mode, an empty create request probes it without creating. */
export async function isRestoring(http: TeamHttpClient, teamId: string): Promise<boolean | null> {
  const res = await restoreProbe.run(teamId, () => http.tryToWrite())
  if (res.ok || !res.fromServer) return null
  if (res.errorCode === 'restore_replay_mode') return true
  return res.status === 400 ? false : null
}

// A list started before the leave could still include this account. Read it again in the team's
// turn. A refusal alone (including a frozen team's 404) or a restore cannot settle the request.
async function membership(
  http: TeamHttpClient,
  teamId: string,
  projectId: string | null,
): Promise<'present' | 'absent' | 'unknown'> {
  const result = await http.listTeams()
  if (!result.ok) return 'unknown'
  const { teams } = result.data
  const team = teams.find((t) => t.id === teamId)
  if (team?.restoreReplayMode) return 'unknown'
  if (!team) {
    if (projectId !== null) return 'unknown'
    const chain = await http.getTeamChain(teamId, 0)
    if (chain.ok || !isServerRefusal(chain) || (await isRestoring(http, teamId)) !== false)
      return 'unknown'
    return 'absent'
  }
  if (projectId === null) return 'present'
  const projects = await http.listProjects(teamId)
  if (!projects.ok) return 'unknown'
  return projects.data.projects.some((p) => p.id === projectId) ? 'present' : 'absent'
}

interface PendingCleanup {
  teamId: string
  projectId: string | null
  writing?: Promise<StoredTeamState>
}

// Only local cleanup can be retried, never a leave or a choice to delete worktrees.
export class DepartureCleanup {
  private readonly pending = new Map<string, PendingCleanup>()

  constructor(private readonly options: TeamManagerOptions) {}

  async request(
    account: TeamAccountContext,
    http: TeamHttpClient,
    input: LeaveMembershipInput,
    beforeLeave: () => Promise<TeamFailure | undefined>,
  ): Promise<TeamActionResult<EmptyProjects>> {
    const checked = await checkLeave(http, input)
    if (!checked.ok || input.confirmedEmptyProjects === null) return checked
    const blocked = await beforeLeave()
    if (blocked) return blocked
    const { teamId, projectId, myAccountId } = input
    const path = [this.options.userDataPath, account.storageKey, account.accountId, teamId] as const
    const state = await this.readState(account, teamId)
    if (state.pendingLeave !== undefined) return { ok: false, code: 'service' }
    try {
      await writeTeamState(...path, { ...state, pendingLeave: projectId })
    } catch {
      return { ok: false, code: 'service' }
    }

    const left = await http.leave(teamId, projectId)
    if (
      left.ok &&
      left.data.accountId === myAccountId &&
      (projectId !== null || left.data.status === 'removed')
    )
      return checked

    // The pre-dispatch marker alone must protect the project even if we lose the next
    // read or write. Only a refusal or a verified membership can cancel it here.
    const refused = !left.ok && left.fromServer && left.status < 500
    if (refused || (await membership(http, teamId, projectId)) === 'present') {
      await writeTeamState(...path, state)
    }
    return left.ok ? { ok: false, code: 'service' } : mapHttpError(left)
  }

  forgetInstance(storageKey: string): void {
    const prefix = instanceDataDir(this.options.userDataPath, storageKey) + sep
    for (const dir of this.pending.keys()) {
      if (dir.startsWith(prefix)) this.pending.delete(dir)
    }
  }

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

  // Never save a filtered copy over the original. Only a sync in the team queue may resolve
  // an outstanding request. A task or the startup view can still read unrelated projects.
  async readLocal(
    account: TeamAccountContext,
    teamId: string,
    mode: 'use' | 'saved' | 'sync' = 'use',
  ): Promise<LocalTeam> {
    const { userDataPath, cipher } = this.options
    const { storageKey, accountId } = account
    let localState = await this.readState(account, teamId)
    if (localState.pendingLeave !== undefined && mode === 'sync') {
      localState = await this.reconcile(account, teamId, localState)
    }
    const { pendingLeave } = localState
    if (pendingLeave !== undefined && mode === 'use') throw new Error('Membership not verified')
    if (pendingLeave === null) {
      return {
        secrets: null,
        keysUnread: false,
        localState: { ...localState, leftVoluntarily: true },
      }
    }
    try {
      const secrets = await readTeamSecrets(userDataPath, storageKey, accountId, teamId, cipher)
      if (secrets && pendingLeave) dropProjectAccess(secrets, pendingLeave)
      return { secrets, keysUnread: false, localState }
    } catch (err) {
      if (!(err instanceof KeyringUnavailableError)) throw err
      return { secrets: null, keysUnread: true, localState }
    }
  }

  private async reconcile(
    account: TeamAccountContext,
    teamId: string,
    state: StoredTeamState,
  ): Promise<StoredTeamState> {
    const { storageKey, accountId, instanceId } = account
    const ctx = await this.options.resolveTransport(instanceId)
    if (
      !ctx ||
      ctx.accountId !== accountId ||
      ctx.storageKey !== storageKey ||
      ctx.instanceId !== instanceId
    )
      return state
    const projectId = state.pendingLeave
    if (projectId === undefined) return state
    const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)
    const status = await membership(http, teamId, projectId)
    if (status === 'unknown' || !currentSync()) return state
    const path = [this.options.userDataPath, storageKey, accountId, teamId] as const
    const held = state.unconfirmedProjectLeaves
    if (status === 'absent') {
      if (projectId === null) {
        this.pending.set(teamDirPath(...path), { teamId, projectId })
        return this.readState(account, teamId)
      }
      // A missing project cannot supply the lost receipt. Keep the original data
      // isolated even for older intents that carry only pendingLeave.
      if (!held?.includes(projectId)) state.unconfirmedProjectLeaves = [...(held ?? []), projectId]
      const { cipher } = this.options
      const secrets = await readTeamSecrets(...path, cipher)
      if (secrets?.offlineCache) {
        hideCachedProject(secrets, projectId)
        await writeTeamSecrets(...path, cipher, secrets)
      }
    } else if (held) {
      state.unconfirmedProjectLeaves = held.filter((id) => id !== projectId)
    }
    delete state.pendingLeave
    await writeTeamState(...path, state)
    return state
  }

  // Task reads can run outside the team queue. They must wait for the same cleanup before
  // opening any keys or showing a cached project, including on an offline restart.
  async readState(account: TeamAccountContext, teamId: string): Promise<StoredTeamState> {
    const path = [this.options.userDataPath, account.storageKey, account.accountId, teamId] as const
    const dir = teamDirPath(...path)
    let pending = this.pending.get(dir)
    if (!pending) {
      const state = await readTeamState(...path)
      if (!currentSync()) throw new Error('The team account changed during sync')
      pending = this.pending.get(dir)
      if (!pending) {
        if (state.clearingProject === undefined) {
          if (state.pendingLeave != null)
            state.pendingLeave = parseUuidField(state.pendingLeave, 'projectId')
          return state
        }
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
      delete state.pendingLeave
      if (!state.clearingProject) {
        state.clearingProject = projectId
        try {
          await writeTeamState(...path, state)
        } catch (error) {
          // Defer destructive work after a storage failure. Give the receipt one
          // more chance to survive a restart, which cannot infer it from absence.
          await writeTeamState(...path, state)
          throw error
        }
      }
      const secrets = await readTeamSecrets(...path, cipher)
      if (secrets) {
        dropProjectAccess(secrets, projectId)
        await writeTeamSecrets(...path, cipher, secrets)
      }
      await clearProjectDrafts(...path, projectId)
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
  delete secrets.projectBackfills?.[projectId]
  for (const [id, invite] of Object.entries(secrets.inviteSecrets)) {
    if (invite.projectId === projectId) delete secrets.inviteSecrets[id]
  }
  hideCachedProject(secrets, projectId)
  const cache = secrets.offlineCache
  if (!cache) return
  cache.activations ??= {}
  cache.withdrawals ??= {}
  delete cache.activations[projectId]
  delete cache.withdrawals[projectId]
}

function hideCachedProject(secrets: StoredTeamSecrets, projectId: string): void {
  const cache = secrets.offlineCache
  if (!cache) return
  // Old caches stored projects and resources at the top level, without a usable snapshot.
  if (cache.detail) cache.detail = withoutProject(cache.detail, projectId)
  else delete secrets.offlineCache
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
