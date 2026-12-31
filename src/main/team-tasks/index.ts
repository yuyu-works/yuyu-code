// Team tasks as the rest of the main process has them: the tasks, the runs on this computer, and
// what the two tell each other and the windows.

import type { HostEvent } from '@shared/agent-host'
import type { EmptyProjects, TeamTaskEventContract, TeamTaskMethod } from '@shared/teams'
import { HostPort, type MainPort } from '../host-port'
import type { InstanceManager } from '../instances'
import type { Logger } from '../log'
import type { TeamManager } from '../teams/manager'
import { taskLog } from './failures'
import { callTeamTasks, teamTaskCalls } from './ipc'
import { TeamRemovals } from './removals'
import { RUN_HOST_METHODS } from './run'
import { TeamTaskRunner, type TeamTaskRunnerOptions } from './runner'
import { TeamTasks, type TeamTasksOptions } from './service'

const RUN_HOST_EVENTS = [
  'teamIsolation.changed',
  'teamIsolation.confirmationAsked',
  'teamIsolation.confirmationSettled',
] as const satisfies ReadonlyArray<HostEvent['type']>

/** Both team membership and task cleanup use the same current accounts and transport. */
export function teamConnections(instances: InstanceManager) {
  return {
    listAccounts: () => instances.teamAccounts(),
    resolveTransport: (id: string) => instances.resolveTeamTransport(id),
  }
}

export interface TeamTaskDeskOptions extends Pick<
  TeamTasksOptions,
  'enabled' | 'listAccounts' | 'resolveTransport'
> {
  teams: TeamTasksOptions['teams'] &
    TeamTaskRunnerOptions['teams'] &
    Partial<Pick<TeamManager, 'leave' | 'dismissRemovedTeam' | 'updates'>>
  removeServer?(
    id: string,
    myAccountId: string | null,
  ): Promise<{ ok: boolean; code?: 'account-changed' }>
  userDataPath?: string
  /** A port to this computer's agent host that brings these events; null while it does not run. */
  connectHost(events: readonly string[]): MainPort | null
  /** Tells every window of this computer. */
  tell<C extends keyof TeamTaskEventContract>(channel: C, payload: TeamTaskEventContract[C]): void
  log: Pick<Logger, 'warn' | 'error'>
}

export class TeamTaskDesk {
  private readonly tasks: TeamTasks
  private readonly runner: TeamTaskRunner
  private readonly removals: TeamRemovals

  constructor({ connectHost, tell, ...given }: TeamTaskDeskOptions) {
    const updates = given.enabled ? given.teams.updates : undefined
    const options = {
      ...given,
      resolveTransport: updates?.wrap(given.resolveTransport) ?? given.resolveTransport,
      log: taskLog(given.log),
    }
    this.tasks = new TeamTasks({
      ...options,
      changed: (change) => {
        tell('team-tasks:changed', change)
        this.runner.taskChanged(change)
      },
      left: (teamDir, projectId) => void this.runner.left(teamDir, projectId),
      standing: (account) => this.runner.standing(account),
    })
    this.runner = new TeamTaskRunner({
      ...options,
      tasks: this.tasks,
      connect: (onEvent, onClose) => {
        const port = connectHost(RUN_HOST_EVENTS)
        return port && new HostPort(port, RUN_HOST_METHODS, onEvent, onClose)
      },
      changed: (run) => tell('team-tasks:run-changed', run),
    })
    const { teams, listAccounts, removeServer } = given
    const account = (id: string) =>
      listAccounts().find(({ instanceId }) => instanceId === id)?.accountId ?? null
    this.removals = new TeamRemovals({
      enabled: given.enabled,
      userDataPath: given.userDataPath,
      linux: process.platform === 'linux',
      copies: {
        runsForLeave: (scope) => this.runner.runs(scope),
        stop: (input) => this.runner.stop(input),
        inspectWorktree: (input) => this.runner.inspectWorktree(input),
        removeWorktree: (input) => this.runner.removeWorktree(input),
      },
      confirmedCopies: (copies) => this.runner.confirmedCopies(copies),
      teams: () => teams.snapshot().teams,
      account,
      remove: async (target) => {
        if (target.of === 'server') {
          const result = await removeServer?.(target.instanceId, target.myAccountId)
          if (result?.code === 'account-changed') return null
          return result?.ok ? { ok: true, data: [] } : { ok: false, code: 'service' }
        }
        // Stop outside the team queue. Check the account again once it is our turn.
        return teams.act<EmptyProjects>(target.teamId, async () => {
          if (
            account(target.instanceId) !== target.myAccountId ||
            !teams.teamDirs({ ...target, projectId: null }).length
          )
            return { ok: false, code: 'unauthorized' }
          if (target.of === 'membership' && teams.leave) return teams.leave(target)
          if (target.of !== 'team' || !teams.dismissRemovedTeam)
            return { ok: false, code: 'service' }
          const result = await teams.dismissRemovedTeam(target.teamId)
          return result.ok ? { ok: true, data: [] } : result
        })
      },
    })
  }

  /** Does what a window asks for. Its input is checked here. */
  call<M extends TeamTaskMethod>(method: M, input: unknown) {
    return callTeamTasks(teamTaskCalls(this.tasks, this.runner, this.removals), method, input)
  }

  /** The team manager has deleted the team's keys and what was saved of it. */
  leftTeam(teamId: string, teamDir: string): void {
    this.tasks.leftTeam(teamId, teamDir)
    void this.runner.left(teamDir)
  }

  /** The server no longer lists the project as one of the member's. */
  leftProject(teamId: string, projectId: string, teamDir: string): void {
    this.tasks.leftProject(teamId, projectId, teamDir)
    this.holdProject(teamDir, projectId)
  }

  /** A missing project stops its runs even when the outbox must be kept. */
  holdProject(teamDir: string, projectId: string): void {
    void this.runner.left(teamDir, projectId)
  }

  /** The team manager has read a team again. */
  teamsChanged(): void {
    this.tasks.teamsChanged()
  }

  /** The computer woke up, so a lease may have run out in the meantime. */
  resumed(): void {
    this.runner.resumed()
  }

  /** Ends the runs of this computer first, while the server and the agent host can still be asked. */
  async quit(): Promise<void> {
    await this.removals.quit()
    await this.runner.quit()
    this.tasks.stop()
  }
}
