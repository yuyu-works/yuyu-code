// Sidebar and Inbox entries for the active team's tasks share the same feature switches.

import { Task01Icon } from '@hugeicons/core-free-icons'
import { useShallow } from 'zustand/react/shallow'
import type { TeamDetailSnapshot, TeamTaskInboxItem } from '@shared/teams'
import { TEAM_INSTANCES, TEAM_TASKS } from '@shared/yuyu/features'
import type { ShellNavItem } from '@renderer/components/affect/app-shell'
import { OverviewBadge } from '@renderer/features/sidebar/nav-ends'
import { selectActiveTeamDetail, useActiveTeamDetail, useTeamsStore } from '@renderer/stores/teams'
import { openTeamTasks } from '@renderer/stores/view'
import { taskProjects } from './model'
import { useTaskStore, useWaiting, waitingTeamTasks } from './store'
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

function canShowTasks(team: TeamDetailSnapshot | null): team is TeamDetailSnapshot {
  if (!team || !tasksTeam(team)) return false
  const summary = team.summary
  return (
    summary.myDeviceStatus === 'approved' &&
    !summary.deviceNotAllowed &&
    !summary.missingInRestore &&
    summary.lockState.level === 'none'
  )
}

export function useWaitingTeamTasks(): TeamTaskInboxItem[] {
  const active = useActiveTeamDetail()
  const team = canShowTasks(active) ? active : null
  // Share the sidebar's subscription. Only the sidebar needs the per-project counts.
  useWaiting(team?.summary.teamId ?? null, [])
  return useTaskStore(useShallow((s) => (team ? waitingTeamTasks(s, team) : [])))
}

export function openWaitingTeamTask(item: TeamTaskInboxItem): void {
  const team = selectActiveTeamDetail(useTeamsStore.getState().snapshot)
  if (!canShowTasks(team)) return
  const current = waitingTeamTasks(useTaskStore.getState(), team)
  const { teamId, projectId, taskId, instanceId } = item
  const visible = current.some(
    (row) =>
      row.teamId === teamId &&
      row.instanceId === instanceId &&
      row.projectId === projectId &&
      row.taskId === taskId,
  )
  if (!visible) return
  openTeamTasks(teamId, { projectId, taskId })
}
