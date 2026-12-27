// Team tasks as the rest of the main process has them: the tasks, the runs on this computer, and
// what the two tell each other and the windows.

import type { HostEvent } from '@shared/agent-host'
import type { TeamTaskEventContract, TeamTaskMethod } from '@shared/teams'
import { HostPort, type MainPort } from '../host-port'
import type { Logger } from '../log'
import { taskLog } from './failures'
import { callTeamTasks, teamTaskCalls } from './ipc'
import { RUN_HOST_METHODS } from './run'
import { TeamTaskRunner, type TeamTaskRunnerOptions } from './runner'
import { TeamTasks, type TeamTasksOptions } from './service'

const RUN_HOST_EVENTS = [
  'teamIsolation.changed',
  'teamIsolation.confirmationAsked',
  'teamIsolation.confirmationSettled',
] as const satisfies ReadonlyArray<HostEvent['type']>

export interface TeamTaskDeskOptions extends Pick<
  TeamTasksOptions,
  'enabled' | 'listAccounts' | 'resolveTransport'
> {
  teams: TeamTasksOptions['teams'] & TeamTaskRunnerOptions['teams']
  /** A port to this computer's agent host that brings these events; null while it does not run. */
  connectHost(events: readonly string[]): MainPort | null
  /** Tells every window of this computer. */
  tell<C extends keyof TeamTaskEventContract>(channel: C, payload: TeamTaskEventContract[C]): void
  log: Pick<Logger, 'warn' | 'error'>
}

export class TeamTaskDesk {
  private readonly tasks: TeamTasks
  private readonly runner: TeamTaskRunner

  constructor({ connectHost, tell, ...given }: TeamTaskDeskOptions) {
    const options = { ...given, log: taskLog(given.log) }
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
  }

  /** Does what a window asks for. Its input is checked here. */
  call<M extends TeamTaskMethod>(method: M, input: unknown) {
    return callTeamTasks(teamTaskCalls(this.tasks, this.runner), method, input)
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
    await this.runner.quit()
    this.tasks.stop()
  }
}
