import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TeamTaskDetail } from '@shared/teams'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { RecoveryCard } from '@renderer/features/team/tasks/recovery-card'
import { useTaskStore } from '@renderer/features/team/tasks/store'
import { useViewStore } from '@renderer/stores/view'
import { applyLanguage } from '@renderer/lib/i18n'
import { seedStores } from './fixtures'

vi.mock(import('@shared/yuyu/features'), async (original) => ({
  ...(await original()),
  TEAM_INSTANCES: true,
  TEAM_TASKS: true,
}))
const previous = window.kettu.teamTasks
const before = useTaskStore.getState()
afterEach(() => {
  cleanup()
  Object.assign(window.kettu, { teamTasks: previous })
  useTaskStore.setState(before)
})
const repositories = [{ repoId: 'r', branch: 'release', baseCommit: 'a'.repeat(40) }]
async function show(here = true, failed = false) {
  await applyLanguage('en')
  seedStores()
  const task = {
    teamId: 't',
    taskId: 'task',
    projectId: 'p',
    lock: { reason: 'rollback', seq: 3, detectedAt: 1 },
    priority: 2,
  }
  const content = {
    title: 'Print invoices',
    description: 'Add a print button',
    acceptance: 'Works offline',
    repositories,
    permission: 'edit',
  }
  const detail = { task, content, attempts: [], connection: 'online' } as unknown as TeamTaskDetail
  const copy = { path: '/var/example/receipt', attemptId: 'local', attemptNo: 2 }
  const row = {
    taskId: 'task',
    recordPath: '/never/show',
    missingSteps: 3,
    detectedAt: 1,
    copies: here ? [copy] : [],
  }
  const localResult = vi.fn(async () =>
    failed
      ? { ok: false, code: 'service' }
      : {
          ok: true,
          data: { changedFiles: ['Invoice.ts'], reply: 'Ready to print' },
        },
  )
  const api = {
    recoveryCopies: async () => ({ ok: true, data: { rows: [row], unreadable: 0 } }),
    inspectWorktree: async () => ({
      ok: true,
      data: { exists: true, dirtyFiles: ['Invoice.ts'], aheadCommits: 0 },
    }),
    localResult,
    create: vi.fn(),
  }
  Object.assign(window.kettu, { teamTasks: api })
  useTaskStore.setState({
    resultDrafts: {
      local: {
        summary: 'Reviewed the layout',
        files: '',
        tests: '',
        unfinished: '',
        pullRequest: '',
        on: {},
        typed: {},
        branch: '',
        commit: '',
      },
    },
  })
  render(
    <TooltipProvider>
      <RecoveryCard detail={detail} account="me" recheck={<button>Recheck</button>} />
    </TooltipProvider>,
  )
  return api
}
it('recovers by local attempt even when the server forgot it, creating only a draft', async () => {
  const api = await show()
  expect(await screen.findByText(/Ready to print/)).toBeTruthy()
  expect(screen.getByText(/Reviewed the layout/)).toBeTruthy()
  expect(screen.getByText(/Invoice.ts/)).toBeTruthy()
  expect(screen.queryByText('/never/show')).toBeNull()
  fireEvent.click(screen.getByText('Start a new task from this one'))
  expect(api.create).not.toHaveBeenCalled()
  expect(useTaskStore.getState().taskDrafts['recovery:task']).toMatchObject({
    title: 'Print invoices',
    acceptance: 'Works offline',
    repositories,
    assigneeId: null,
  })
  expect(useViewStore.getState().main).toMatchObject({
    kind: 'team-tasks',
    page: 'new',
    recoverFrom: 'task',
  })
})
it('keeps the folder, changes and separate draft when the saved reply cannot be read', async () => {
  await show(true, true)
  expect(await screen.findByText(/Couldn’t read the local records/)).toBeTruthy()
  expect(screen.getByText('/var/example/receipt')).toBeTruthy()
  expect(screen.getByText('View changes')).toBeTruthy()
  expect(screen.getByText(/Reviewed the layout/)).toBeTruthy()
  expect(screen.queryByText(/Ready to print/)).toBeNull()
})
it('does not reveal a path, draft or reply for an attempt not on this computer', async () => {
  const api = await show(false)
  expect(await screen.findByText(/original computer/)).toBeTruthy()
  expect(api.localResult).not.toHaveBeenCalled()
  expect(screen.queryByText(/Reviewed the layout|\/var\/example|Start a new task/)).toBeNull()
  expect(screen.getByText('Recheck')).toBeTruthy()
})
