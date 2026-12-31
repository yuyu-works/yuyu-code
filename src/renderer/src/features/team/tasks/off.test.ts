// Team tasks ship off. Until both switches are on, no entry leads to them and nothing opens them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamDetailSnapshot, TeamTaskInboxItem, TeamsSnapshot } from '@shared/teams'

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isLinux: false,
  isMod: () => false,
  isWeb: false,
  platform: 'darwin',
  hasCaptionButtons: false,
  TITLE_ROW: 44,
  menuCollisionPadding: undefined,
  formatShortcut: (shortcut: string) => shortcut,
}))

const flags = vi.hoisted(() => ({ teams: false, tasks: false }))
vi.mock(import('@shared/yuyu/features'), async (original) => ({
  ...(await original()),
  get TEAM_INSTANCES() {
    return flags.teams
  },
  get TEAM_TASKS() {
    return flags.tasks
  },
}))

import { useTeamsStore } from '@renderer/stores/teams'
import { openTeamModels, openTeamTasks, useViewStore } from '@renderer/stores/view'
import { useTaskStore, waitingTeamTasks } from './store'
import { openWaitingTeamTask, tasksTeam } from './tasks-nav'

const team = {
  summary: {
    teamId: 't1',
    instanceId: 'one',
    myDeviceStatus: 'approved',
    lockState: { level: 'none' },
  },
  projects: [
    { teamId: 't1', projectId: 'p1', myRole: 'member', lockState: { level: 'none' } },
    { teamId: 't1', projectId: 'p2', myRole: null, lockState: { level: 'none' } },
  ],
} as unknown as TeamDetailSnapshot

const item: TeamTaskInboxItem = {
  teamId: 't1',
  instanceId: 'one',
  teamName: 'Studio',
  projectId: 'p1',
  projectName: 'Website',
  projectCode: 'WEB',
  shortNo: 12,
  taskId: 'k1',
  status: 'assigned',
  priority: 2,
  title: 'Review the release',
  kind: 'assigned_to_me',
  updatedAt: 123,
}

function setTeam(detail: TeamDetailSnapshot) {
  const snapshot = { activeTeamId: 't1', byTeamId: { t1: detail } } as unknown as TeamsSnapshot
  useTeamsStore.setState({ snapshot })
}

describe('team tasks behind their switch', () => {
  const start = useViewStore.getState().main
  beforeEach(() => {
    useViewStore.setState({ main: start })
    Object.assign(flags, { teams: true, tasks: true })
    setTeam(team)
    useTaskStore.setState({ inbox: [item] })
  })

  afterEach(() => {
    useTaskStore.setState(useTaskStore.getInitialState())
    useTeamsStore.setState(useTeamsStore.getInitialState())
    useViewStore.setState({ main: start })
  })

  it('is built with the switch off', async () => {
    const built =
      await vi.importActual<typeof import('@shared/yuyu/features')>('@shared/yuyu/features')
    expect(built.TEAM_TASKS).toBe(false)
  })

  it.each([
    { teams: false, tasks: false },
    { teams: true, tasks: false },
    { teams: false, tasks: true },
  ])('has no entry and opens nothing with $teams for teams and $tasks for tasks', (off) => {
    Object.assign(flags, off)
    expect(tasksTeam(team)).toBeNull()
    openTeamModels('t1')
    expect(useViewStore.getState().main).toBe(start)
    openWaitingTeamTask(item)
    expect(useViewStore.getState().main).toBe(start)
    openTeamTasks('t1')
    expect(useViewStore.getState().main).toBe(start)
    openTeamTasks('t1', { projectId: 'p1', taskId: 'k1' })
    expect(useViewStore.getState().main).toBe(start)
  })

  it('has its entry and opens with both on', () => {
    Object.assign(flags, { teams: true, tasks: true })
    expect(tasksTeam(team)).toBe('t1')
    openTeamTasks('t1', { projectId: 'p1', taskId: 'k1' })
    expect(useViewStore.getState().main).toEqual({
      kind: 'team-tasks',
      teamId: 't1',
      projectId: 'p1',
      taskId: 'k1',
    })
  })

  it('shows only waiting tasks in visible projects of this team, once per task', () => {
    useTaskStore.setState({
      inbox: [
        { ...item, teamId: 'other' },
        { ...item, projectId: 'p2', taskId: 'hidden' },
        { ...item, instanceId: 'other', taskId: 'other' },
        { ...item, kind: 'unclaimed_lead_alert', taskId: 'unclaimed' },
        item,
        { ...item },
      ],
    })
    expect(waitingTeamTasks(useTaskStore.getState(), team)).toEqual([item])
  })

  it('does not reopen an old inbox item when the project no longer lists it', () => {
    useTaskStore.setState({
      open: {
        p1: {
          error: null,
          data: {
            teamId: 't1',
            projectId: 'p1',
            access: 'ready',
            connection: 'online',
            syncedAt: 123,
            tasks: [],
            nextCursor: null,
            creating: [],
          },
        },
      },
    })
    expect(waitingTeamTasks(useTaskStore.getState(), team)).toEqual([])
    openWaitingTeamTask(item)
    expect(useViewStore.getState().main).toBe(start)
  })

  it('rechecks device approval and project membership at click time', () => {
    setTeam({ ...team, summary: { ...team.summary, myDeviceStatus: 'revoked' } })
    openWaitingTeamTask(item)
    expect(useViewStore.getState().main).toBe(start)
    setTeam({ ...team, projects: [] })
    openWaitingTeamTask(item)
    expect(useViewStore.getState().main).toBe(start)
    setTeam(team)
    openWaitingTeamTask(item)
    expect(useViewStore.getState().main).toEqual({
      kind: 'team-tasks',
      teamId: 't1',
      projectId: 'p1',
      taskId: 'k1',
    })
  })
})
