// Team tasks ship off. Until both switches are on, no entry leads to them and nothing opens them.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamDetailSnapshot } from '@shared/teams'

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

import { openTeamModels, openTeamTasks, useViewStore } from '@renderer/stores/view'
import { tasksTeam } from './tasks-nav'

const team = {
  summary: { teamId: 't1', myDeviceStatus: 'approved' },
} as unknown as TeamDetailSnapshot

describe('team tasks behind their switch', () => {
  const start = useViewStore.getState().main
  beforeEach(() => useViewStore.setState({ main: start }))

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
    openTeamTasks('t1')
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
})
