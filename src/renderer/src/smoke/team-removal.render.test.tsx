import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TeamDeletionReport, TeamDetailSnapshot } from '@shared/teams'
import * as notices from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import ServerInfoPage from '@renderer/features/team/server-info-page'
import { showRemovalResults } from '@renderer/features/team/tasks/removal-results'
import { shownMain } from '@renderer/features/team/team-landing'
import { applyLanguage } from '@renderer/lib/i18n'
import { useInstancesStore } from '@renderer/stores/instances'
import * as view from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  TEAM_INSTANCES: true,
  TEAM_TASKS: true,
}))
vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  isWeb: false,
  platform: 'linux',
}))
vi.mock('@renderer/lib/use-app-info', () => ({ useAppInfo: () => null }))

const { kettu } = window
const initial = useInstancesStore.getState()

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useInstancesStore.setState(initial)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

it.each(['expired', 'changed', 'refused', 'removed'])(
  'submits a signed-out server removal once through the preview (%s)',
  async (outcome) => {
    await applyLanguage('en')
    seedStores()
    vi.spyOn(notices, 'toast').mockImplementation(() => {})
    const navigate = vi.spyOn(view, 'openNewSession').mockImplementation(() => {})
    const removeInstance = vi.fn()
    const previewRemoval = vi.fn(async () => ({
      ok: true,
      data: { previewId: 'preview', copies: [] },
    }))
    const receipt = Promise.withResolvers<unknown>()
    const finishRemoval = vi.fn(() => receipt.promise)
    const ackRemoval = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: {
        ...kettu,
        instances: { removeInstance },
        teamTasks: { previewRemoval, finishRemoval, ackRemoval },
      },
    })
    useInstancesStore.setState({
      snapshot: {
        accounts: {},
        instances: [{ id: 'server', name: 'Example', identityProviders: [] }],
      } as never,
    })
    const { getByText, queryByText } = render(
      <TooltipProvider>
        <ServerInfoPage instanceId="server" />
      </TooltipProvider>,
    )
    fireEvent.click(getByText('Remove this server…'))
    await settle()
    expect(previewRemoval).toHaveBeenCalledWith({
      of: 'server',
      instanceId: 'server',
      myAccountId: null,
    })
    expect(queryByText('Remove the worktrees too')).toBeNull()
    const confirm = getByText('Remove only the server, keep the files')
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(finishRemoval).toHaveBeenCalledExactlyOnceWith({
      previewId: 'preview',
      deletes: false,
      acceptsLoss: false,
    })
    expect(ackRemoval).not.toHaveBeenCalled()
    const answer = outcome === 'removed' ? { ok: true, data: [] } : { ok: false, code: 'service' }
    receipt.resolve(
      outcome === 'expired'
        ? { ok: false, code: 'preview_outdated' }
        : { ok: true, data: outcome === 'changed' ? { failure: 'changed' } : { answer } },
    )
    await settle()
    expect(finishRemoval).toHaveBeenCalledTimes(1)
    expect(removeInstance).not.toHaveBeenCalled()
    if (outcome === 'expired') expect(ackRemoval).not.toHaveBeenCalled()
    else expect(ackRemoval).toHaveBeenCalledExactlyOnceWith({ previewId: 'preview' })
    expect(navigate).toHaveBeenCalledTimes(outcome === 'removed' ? 1 : 0)
    if (outcome === 'changed' || outcome === 'expired') {
      expect(previewRemoval).toHaveBeenCalledTimes(2)
      expect(getByText(/The account, tasks or worktrees changed/)).toBeTruthy()
    }
  },
)

it('stays silent when removal results are unsupported at startup', async () => {
  const toast = vi.spyOn(notices, 'toast').mockImplementation(() => {})
  const logs = (['log', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level))
  const removalResults = vi.fn(async () => ({ ok: false, code: 'unsupported' }))
  const ackRemoval = vi.fn()
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: { ...kettu, teamTasks: { removalResults, ackRemoval } },
  })
  await showRemovalResults()
  expect(removalResults).toHaveBeenCalledExactlyOnceWith()
  expect(ackRemoval).not.toHaveBeenCalled()
  expect(toast).not.toHaveBeenCalled()
  for (const log of logs) expect(log).not.toHaveBeenCalled()
})

it('shows the saved result in a new window without submitting the removal again', async () => {
  await applyLanguage('en')
  const toast = vi.spyOn(notices, 'toast').mockImplementation(() => {})
  const report: TeamDeletionReport = { deleted: 1, kept: 1, unknown: 1, records: 0 }
  const removalResults = vi.fn(async () => ({
    ok: true,
    data: [{ of: 'server', status: 'done', previewId: 'id', report }],
  }))
  const ackRemoval = vi.fn(async () => ({ ok: true }))
  const finishRemoval = vi.fn()
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: { ...kettu, teamTasks: { removalResults, ackRemoval, finishRemoval } },
  })
  await showRemovalResults()
  expect(toast).toHaveBeenCalledExactlyOnceWith(
    'The server was removed from the list.',
    undefined,
    {
      tone: 'warning',
      description:
        'Worktrees deleted 1, skipped 1, deletion unconfirmed 1. Run records still to clear 0.',
    },
  )
  expect(ackRemoval).toHaveBeenCalledExactlyOnceWith({ previewId: 'id' })
  expect(toast).toHaveBeenCalledBefore(ackRemoval)
  expect(finishRemoval).not.toHaveBeenCalled()
  removalResults.mockResolvedValueOnce({
    ok: true,
    data: [
      { of: 'team', status: 'done', previewId: 'other', report: { ...report, trashFailed: 2 } },
    ],
  })
  await showRemovalResults()
  expect(toast).toHaveBeenLastCalledWith(
    expect.any(String),
    undefined,
    expect.objectContaining({ description: expect.stringContaining('2 worktrees to the Trash') }),
  )
  expect(finishRemoval).not.toHaveBeenCalled()
})

it('shows the removal notice when access ends on an open project', () => {
  const main = { kind: 'team-project', teamId: 'team', projectId: 'project' } as const
  const team = {
    summary: { teamId: 'team', myDeviceStatus: 'removed' },
    projects: [],
  } as unknown as TeamDetailSnapshot
  expect(shownMain(main, team)).toEqual({ kind: 'team-devices', teamId: 'team' })
  expect(shownMain({ ...main, kind: 'team-resources' }, team)).toEqual({
    kind: 'team-devices',
    teamId: 'team',
  })
  const other = { ...main, teamId: 'other' }
  expect(shownMain(other, team)).toEqual({ kind: 'team-devices', teamId: 'team' })
  expect(shownMain(main, null)).toBe(main)
  const pending = {
    ...team,
    summary: { ...team.summary, myDeviceStatus: 'pending-enroll' as const },
  }
  expect(shownMain(main, pending)).toBe(main)
})
