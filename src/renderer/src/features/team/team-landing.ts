// The page a team opens on, for the main area, the sidebar and every way into a team or out of it.

import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import type { TeamDetailSnapshot } from '@shared/teams'
import { switchActiveInstance, useInstancesStore } from '@renderer/stores/instances'
import { selectActiveTeam, useTeamsStore } from '@renderer/stores/teams'
import {
  guardViewChange,
  openNewSession,
  openTeamDevices,
  openTeamMembers,
  openTeamProject,
  type MainView,
} from '@renderer/stores/view'
import { needsTeamDevice } from './team-ui-model'

type TeamView = Extract<MainView, { kind: 'team-devices' | 'team-members' | 'team-project' }>

/** What this computer has to settle comes first, then the first project. */
function teamLanding({ summary, projects }: TeamDetailSnapshot): TeamView {
  const { teamId } = summary
  if (
    needsTeamDevice(summary) ||
    summary.removedInfo ||
    summary.lockState.level !== 'none' ||
    summary.method4Confirmation !== null
  ) {
    return { kind: 'team-devices', teamId }
  }
  // A browser reads nothing of a project, only who is in it.
  return projects[0] && summary.myDeviceStatus !== 'browser'
    ? { kind: 'team-project', teamId, projectId: projects[0].projectId }
    : { kind: 'team-members', teamId }
}

/** What the main area shows: a team that is open without a page of its own shows its first one. */
export function shownMain(main: MainView, team: TeamDetailSnapshot | null): MainView {
  // The deferred main view can still point at the previous team after a selection or a push.
  if (team && 'teamId' in main && main.teamId !== team.summary.teamId) return teamLanding(team)
  // A sync can remove access while a project or its resources are still open.
  if (
    (main.kind === 'team-project' || main.kind === 'team-resources') &&
    team?.summary.teamId === main.teamId &&
    (team.summary.myDeviceStatus === 'removed' || team.summary.removedInfo)
  ) {
    return { kind: 'team-devices', teamId: main.teamId }
  }
  return team && (main.kind === 'launch' || main.kind === 'new') ? teamLanding(team) : main
}

/** Makes a team the active one and shows it. */
export async function openTeam(teamId: string): Promise<void> {
  let pending: ReturnType<typeof selectActiveTeam> | undefined
  guardViewChange(() => {
    // Navigate at selection time. A late reply must never navigate over a later choice.
    const team = useTeamsStore.getState().snapshot?.byTeamId[teamId]
    const view = team && teamLanding(team)
    if (view?.kind === 'team-devices') openTeamDevices(teamId)
    else if (view?.kind === 'team-project') openTeamProject(teamId, view.projectId)
    else openTeamMembers(teamId)
    pending = selectActiveTeam(teamId, true)
  })
  await pending
}

/**
 * Leaves the open team and shows New session on a server, or on this computer. Everything stays as
 * it was when the switch fails.
 */
export async function openServer(instanceId: string): Promise<boolean> {
  const active = useInstancesStore.getState().snapshot?.activeInstanceId ?? OFFICIAL_INSTANCE_ID
  if (instanceId !== active && !(await switchActiveInstance(instanceId))) return false
  await selectActiveTeam(null)
  openNewSession(null, null)
  return true
}
