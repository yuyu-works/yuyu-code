// The page a team opens on, for the main area, the sidebar and every way into a team or out of it.

import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import type { TeamDetailSnapshot, TeamSummary } from '@shared/teams'
import { toast } from '@renderer/components/ui/toast'
import { switchActiveInstance, useInstancesStore } from '@renderer/stores/instances'
import { isTeamRead, readChosenTeam, selectActiveTeam, useTeamsStore } from '@renderer/stores/teams'
import {
  guardViewChange,
  openNewSession,
  openTeamDevices,
  openTeamMembers,
  openTeamProject,
  useViewStore,
  type MainView,
} from '@renderer/stores/view'
import { teamWorkspaceText } from './team-i18n'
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
  // The deferred main view can still point at the previous team after the selection changes.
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

/** Says that a team could not be shown, for when the window stays where it is. */
export function teamNotOpened(name: string | undefined): void {
  const team = name ?? teamWorkspaceText('teamWorkspace.common.team')
  toast(teamWorkspaceText('teamWorkspace.common.teamNotOpened', { team }), undefined, {
    tone: 'warning',
  })
}

let opens = 0

/**
 * Makes a team the active one and shows it, or how reading it goes when nothing of it was read yet.
 * `joined`: a team just joined, which may not be listed yet and opens on its devices.
 */
export async function openTeam(
  teamId: string,
  joined?: Pick<TeamSummary, 'instanceId' | 'name'>,
): Promise<void> {
  const turn = ++opens
  const page = useViewStore.getState().main
  const listed = useTeamsStore.getState().snapshot?.teams.find((team) => team.teamId === teamId)
  const snapshot = await selectActiveTeam(teamId)
  // Another choice made meanwhile counts.
  if (turn !== opens || page !== useViewStore.getState().main) return
  const team = snapshot?.byTeamId[teamId]
  const known = joined ?? team?.summary ?? listed
  if (!snapshot || !known) return teamNotOpened(known?.name)
  if (snapshot.activeTeamId !== teamId || !isTeamRead(team)) {
    const { instanceId, name } = known
    let reading: Promise<void> | undefined
    // Unsaved edits may keep the page, and then there is nothing to read for.
    guardViewChange(() => {
      openTeamDevices(teamId)
      reading = readChosenTeam({ teamId, instanceId, name })
    })
    return reading
  }
  const view = joined ? { kind: 'team-devices' as const } : teamLanding(team)
  if (view.kind === 'team-devices') openTeamDevices(teamId)
  else if (view.kind === 'team-members') openTeamMembers(teamId)
  else openTeamProject(teamId, view.projectId)
}

/**
 * Leaves the open team and shows New session on a server, or on this computer. Everything stays as
 * it was when the switch fails.
 */
export async function openServer(instanceId: string): Promise<boolean> {
  const active = useInstancesStore.getState().snapshot?.activeInstanceId ?? OFFICIAL_INSTANCE_ID
  if (instanceId !== active && !(await switchActiveInstance(instanceId))) return false
  opens++
  await selectActiveTeam(null)
  openNewSession(null, null)
  return true
}
