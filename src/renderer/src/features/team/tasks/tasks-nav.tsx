// The way into a team's tasks from the sidebar. It is the only one, and it is not there while team
// tasks are off.

import { Task01Icon } from '@hugeicons/core-free-icons'
import type { TeamDetailSnapshot } from '@shared/teams'
import { TEAM_INSTANCES, TEAM_TASKS } from '@shared/yuyu/features'
import type { ShellNavItem } from '@renderer/components/affect/app-shell'
import { OverviewBadge } from '@renderer/features/sidebar/nav-ends'
import { taskProjects } from './model'
import { useWaiting } from './store'
import { useTaskText } from './text'

/** The team whose tasks the sidebar offers. */
export function tasksTeam(team: TeamDetailSnapshot | null): string | null {
  if (!TEAM_INSTANCES || !TEAM_TASKS || !team) return null
  return team.summary.myDeviceStatus === 'removed' ? null : team.summary.teamId
}

export function useTasksNav(team: TeamDetailSnapshot | null): ShellNavItem | null {
  const t = useTaskText()
  const teamId = tasksTeam(team)
  const waiting = useWaiting(teamId, taskProjects(team?.projects ?? [])).reduce((a, b) => a + b, 0)
  if (!teamId) return null
  return {
    label: t('board.title'),
    icon: Task01Icon,
    end: waiting > 0 ? <OverviewBadge waiting={waiting} /> : undefined,
  }
}
