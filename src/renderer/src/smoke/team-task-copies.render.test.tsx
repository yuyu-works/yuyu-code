import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MembershipScope, TeamDetailSnapshot, TeamTaskRun } from '@shared/teams'
import { TaskBoard } from '@renderer/features/team/tasks/board'
import { applyLanguage } from '@renderer/lib/i18n'
import { seedStores, settle } from './fixtures'

vi.mock(import('@renderer/lib/platform'), async (original) => ({
  ...(await original()),
  platform: 'linux' as const,
  isMac: false,
}))

vi.mock(import('@shared/yuyu/features'), async (original) => ({
  ...(await original()),
  TEAM_TASKS: true,
}))

const scope: MembershipScope = {
  instanceId: 'company',
  myAccountId: 'me',
  teamId: 'team',
  projectId: null,
}
const run = (runId: string, projectId: string): TeamTaskRun =>
  ({ teamId: 'team', projectId, taskId: runId, attemptId: runId, runId, endedAt: 1 }) as TeamTaskRun

function board(myAccountId: string, hasProject: boolean) {
  const team = {
    summary: {
      ...scope,
      myAccountId,
      myDeviceStatus: 'approved',
      connection: 'online',
      lockState: { level: 'none' },
    },
    members: [],
    projects: hasProject
      ? [
          {
            teamId: scope.teamId,
            projectId: 'current',
            code: 'APP',
            myRole: 'member',
            members: [],
            repo: null,
            lockState: { level: 'none' },
          },
          { teamId: scope.teamId, projectId: 'former', myRole: null },
        ]
      : [],
  } as unknown as TeamDetailSnapshot
  return <TaskBoard team={team} projectId={undefined} />
}

const { kettu } = window
const digest = 'a'.repeat(64)

function install(read: (scope: MembershipScope) => Promise<TeamTaskRun[]>) {
  const runsForLeave = vi.fn(async (input: MembershipScope) => ({
    ok: true,
    data: await read(input),
  }))
  const removeWorktree = vi.fn(async () => ({ ok: true }))
  const preview = { contentDigest: digest, ignoredFiles: 0, stashCount: 0, otherCommits: 0 }
  const teamTasks = {
    runsForLeave,
    removeWorktree,
    inspectWorktree: async ({ runId }: { runId: string }) => ({
      ok: true,
      data: {
        runId,
        exists: runId !== 'gone',
        branch: `work/${runId}`,
        baseCommit: 'base',
        headCommit: 'base',
        dirtyFiles: [],
        aheadCommits: 0,
        ...preview,
      },
    }),
  }
  Object.assign(kettu, {
    teamTasks: new Proxy(teamTasks, {
      get: (target, key) => Reflect.get(target, key) ?? Reflect.get(kettuTasks, key),
    }),
  })
  return { runsForLeave, removeWorktree, preview }
}

const kettuTasks = kettu.teamTasks!

beforeEach(() => {
  applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
  Object.assign(kettu, { teamTasks: kettuTasks })
})

it('offers only local copies outside the projects the member can still open', async () => {
  const { runsForLeave, removeWorktree } = install(async () => [
    run('kept', 'former'),
    run('active', 'current'),
    run('gone', 'former'),
    { ...run('running', 'former'), endedAt: null },
    { ...run('other', 'former'), teamId: 'another' },
  ])
  render(board('me', true))
  await settle()
  expect(runsForLeave).toHaveBeenCalledWith(scope)
  expect(screen.getAllByText(/^work\//).map((node) => node.textContent)).toEqual(['work/kept'])
  fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
  await settle()
  expect(removeWorktree).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await settle()
  expect(removeWorktree).toHaveBeenCalledWith({ runId: 'kept', expectedDigest: digest })
  expect(screen.queryByText('work/kept')).toBeNull()
})

it('offers a fresh try after a failed move to the trash', async () => {
  const { removeWorktree } = install(async () => [run('kept', 'former')])
  const failed = { ok: false, code: 'trash_failed' }
  removeWorktree.mockResolvedValueOnce(failed)
  render(board('me', false))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await settle()
  expect(screen.getByRole('alert').textContent).toContain('Trash')
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await settle()
  expect(removeWorktree).toHaveBeenCalledTimes(2)
  expect(screen.queryByText('work/kept')).toBeNull()
})

it('finds copies with no projects left and ignores late data from the old account', async () => {
  const old = Promise.withResolvers<TeamTaskRun[]>()
  const { runsForLeave } = install(async ({ myAccountId }) =>
    myAccountId === 'me' ? old.promise : [run('new', 'former')],
  )
  const page = render(board('me', false))
  expect(runsForLeave).toHaveBeenCalledWith(scope)
  page.rerender(board('next', false))
  await settle()
  expect(runsForLeave).toHaveBeenCalledWith({ ...scope, myAccountId: 'next' })
  await act(async () => old.resolve([run('old', 'former')]))
  expect(screen.queryByText('work/old')).toBeNull()
  expect(screen.getByText('work/new')).toBeTruthy()
})

it('keeps a copy if its contents change after the deletion dialog opens', async () => {
  const { removeWorktree, preview } = install(async () => [run('kept', 'former')])
  render(board('me', false))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
  await settle()
  preview.contentDigest = 'b'.repeat(64)
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await settle()
  expect(removeWorktree).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it.each([
  ['ignoredFiles', '2 ignored files or folders'],
  ['stashCount', '2 Git stashes'],
  ['otherCommits', '2 unpushed commits on other branches'],
] as const)('confirms %s alone and rechecks the count', async (field, text) => {
  const { removeWorktree, preview } = install(async () => [run('kept', 'former')])
  preview[field] = 2
  render(board('me', false))
  await settle()
  expect(screen.getByText(text)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
  await settle()
  const dialog = screen.getByRole('dialog')
  expect(dialog.textContent).toContain(`${text} will be deleted.`)
  expect(dialog.textContent).not.toContain('There are no changes')
  const confirm = screen.getByRole('button', { name: 'Delete' })
  expect(confirm.hasAttribute('disabled')).toBe(true)
  const checkbox = dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!
  act(() => checkbox.click())
  await settle()
  expect(checkbox.checked).toBe(true)
  expect(confirm.hasAttribute('disabled')).toBe(false)
  preview[field]++
  fireEvent.click(confirm)
  await settle()
  expect(removeWorktree).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('cancels deletion if the account changes during the last lookup', async () => {
  const copy = run('kept', 'former')
  const last = Promise.withResolvers<TeamTaskRun[]>()
  let confirming = false
  const { runsForLeave, removeWorktree } = install(async ({ myAccountId }) => {
    if (myAccountId !== 'me') return []
    return confirming ? last.promise : [copy]
  })
  const page = render(board('me', false))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
  await settle()
  confirming = true
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(runsForLeave).toHaveBeenLastCalledWith(scope)
  page.rerender(board('next', false))
  await act(async () => last.resolve([copy]))
  await settle()
  expect(removeWorktree).not.toHaveBeenCalled()
  expect(screen.queryByText('work/kept')).toBeNull()
})
